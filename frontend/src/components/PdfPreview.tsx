import { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo, type ReactNode } from 'react';
import { Document, Page, pdfjs } from 'react-pdf';

import { fileRawUrl } from '../api/client';
import { PDF_ZOOM_OPTIONS, readPdfZoomPref, writePdfZoomPref, type PdfZoomMode } from '../state/preview/pdfZoom';
import { useReading } from '../state/preview/reading';
import { c, radius, shadow, font } from '../theme';
import { FileDownloadLink } from './FileDownloadLink';
import { PREVIEW_SIZE_THRESHOLDS } from '../state/preview/resources';
import { useFileGate, useFetchBytes } from './useViewerResource';
import { previewLoadingMessage } from './previewPresentation';
import { LoadingOverlay, LargeFileWarning, FileGateError } from './previewShared';

// Vite bundles the worker with the app via new URL(...). Avoids CDN dep
// and keeps the install offline-capable.
pdfjs.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url,
).toString();

interface Props {
  agentId: string;
  root: string;
  path: string;
  /** Optional cache-busted raw URL (manual refresh). Defaults to fileRawUrl. */
  url?: string;
  downloadPath?: string;
  onRetry?: (options?: { forceReconvert?: boolean }) => void;
}

// Browser-native PDF viewers (via <iframe>) don't exist on iOS Safari and
// are flaky on some Android browsers — the iframe comes up blank. PDF.js
// renders to <canvas> so it works on every browser, at the cost of pulling
// in pdfjs-dist (~500KB) which we lazy-load via React.lazy at the call site.
//
// Virtualization: only pages within viewport + a 300%-screen buffer get a
// real <Page> mounted. Everything else stays as a placeholder <div> with an
// estimated or cached height. Without this, a 500-page PDF materializes
// 500 canvases at once and OOMs the tab.

const ESTIMATED_ASPECT = 1.414; // A4 portrait, common default before we know real height
/** Typical PDF page width in points — used for placeholders in scale mode. */
const NOMINAL_PAGE_WIDTH_PT = 612;

function isPdfContentFailure(message: string): boolean {
  const value = message.toLowerCase();
  return (
    value.includes('invalid pdf')
    || value.includes('invalidpdfexception')
    || value.includes('missing pdf')
    || value.includes('empty pdf')
    || value.includes('format error')
    || value.includes('formaterror')
    || value.includes('xref')
    || value.includes('bad fcheck')
  );
}

function isPdfTransportFailure(message: string): boolean {
  const value = message.toLowerCase();
  return (
    value.includes('unexpected server response')
    || value.includes('network')
    || value.includes('failed to fetch')
    || value.includes('timeout')
    || value.includes('temporarily unavailable')
  );
}

export function PdfPreview({
  agentId,
  root,
  path,
  url,
  downloadPath = path,
  onRetry,
}: Props) {
  // Same large-file gate every other preview uses: ask the agent for the file
  // size up-front via fsStat, and if it exceeds the threshold render a
  // "Load anyway?" warning instead of handing the URL straight to react-pdf.
  // Without this a multi-hundred-MB PDF parses into memory and freezes the
  // tab with no recourse (the viewer has its own slow-load overlay, but that
  // can't undo the parse once started).
  const gate = useFileGate({
    agentId,
    root,
    path,
    threshold: PREVIEW_SIZE_THRESHOLDS.pdf,
  });
  const mayLoad = !gate.sizeUnknown && !gate.error && !(gate.isLarge && !gate.bypassed);
  const rawUrl = url ?? fileRawUrl(agentId, root, path);
  const { data, error, received, total, retrying, retry, cancel, slow, version } =
    useFetchBytes(rawUrl, mayLoad, agentId);

  if (gate.sizeUnknown) return <LoadingOverlay message="Checking PDF size..." onCancel={gate.cancel} />;
  if (gate.error) return <FileGateError message={gate.error} onRetry={onRetry || gate.retry} />;
  if (gate.isLarge && !gate.bypassed) {
    return <LargeFileWarning size={gate.size!} flavor="PDF" onForceLoad={gate.forceLoad}
      agentId={agentId} root={root} path={downloadPath} />;
  }
  if (error) return <FileGateError message={error} onRetry={onRetry || retry} />;
  if (!data) {
    const title = gate.size
      ? `Loading PDF (${(gate.size / (1024 * 1024)).toFixed(1)} MB)`
      : 'Loading PDF...';
    return <LoadingOverlay message={previewLoadingMessage(retrying, title, { received, total: total ?? gate.size }, slow)}
      onCancel={cancel} />;
  }

  // Swap only after a complete new version is published. Keep the previous
  // document readable during a refresh, even on transient network errors.
  return (
    <PdfDocumentViewer key={version} data={data} retry={retry}
      agentId={agentId} root={root} path={downloadPath} onRetry={onRetry} />
  );
}

function PdfDocumentViewer({
  agentId, root, path: downloadPath, onRetry, data, retry,
}: Props & { data: ArrayBuffer; retry: () => void }) {
  const reading = useReading('pdf');
  const [initial] = useState(reading.read);
  const [numPages, setNumPages] = useState<number>(0);
  const [error, setError] = useState<string | null>(null);
  const [forceReconvertOnRetry, setForceReconvertOnRetry] = useState(false);
  const [containerWidth, setContainerWidth] = useState<number>(0);
  const [slowLoad, setSlowLoad] = useState(false);
  const [visiblePages, setVisiblePages] = useState<Set<number>>(new Set());
  // Store per-page aspect ratio (height / width) instead of absolute height
  // so placeholders stay correct when the container resizes (pageWidth
  // changes) — no need to invalidate the cache on resize.
  const [pageAspects, setPageAspects] = useState<Record<number, number>>({});
  // Intrinsic page widths (PDF user units) for accurate scale-mode placeholders.
  const [pageBaseWidths, setPageBaseWidths] = useState<Record<number, number>>({});
  const [zoomMode, setZoomMode] = useState<PdfZoomMode>(() => initial?.zoom ?? readPdfZoomPref());
  const numPagesRef = useRef(0);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const placeholderRefs = useRef<Map<number, HTMLDivElement>>(new Map());

  const setZoom = useCallback((mode: PdfZoomMode) => {
    const saved = reading.read();
    if (saved) reading.save({ ...saved, zoom: mode });
    setZoomMode(mode);
    writePdfZoomPref(mode);
    // Multi-page: while placeholders resize, IntersectionObserver can briefly
    // mark dozens of pages visible. Keep only a small window around the
    // current anchor so zoom does not mount every canvas at once.
    setVisiblePages((prev) => {
      const n = numPagesRef.current;
      const anchor = saved?.page ?? (prev.size > 0 ? Math.min(...prev) : 1);
      const next = new Set<number>();
      for (let p = anchor; p <= Math.min(n || anchor + 1, anchor + 2); p++) {
        if (p >= 1) next.add(p);
      }
      return next.size > 0 ? next : new Set([1]);
    });
  }, [reading]);

  // Responsive page width: measure the *scroll* pane (not the zoom dock).
  // Coalesce to one update per frame and ignore sub-pixel noise so a parent
  // width change (sidebar toggle, splitter) can't storm page reflows.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    let raf = 0;
    const obs = new ResizeObserver(([entry]) => {
      const w = entry.contentRect.width;
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        setContainerWidth((prev) => (Math.abs(prev - w) < 1 ? prev : w));
      });
    });
    obs.observe(el);
    return () => {
      cancelAnimationFrame(raf);
      obs.disconnect();
    };
  }, []);

  useEffect(() => {
    if (numPages || error) return;
    const t = setTimeout(() => setSlowLoad(true), 8000);
    return () => clearTimeout(t);
  }, [numPages, error]);

  // Fit-width (Adaptive): leave a little padding. Scale modes use pdf.js
  // `scale` (1 = 100%) so 100% is true document size, not "100% of pane".
  const fitWidth = containerWidth > 0 ? Math.max(200, containerWidth - 24) : undefined;
  const layoutReady = zoomMode === 'fit' ? fitWidth != null : true;
  const layoutKey = zoomMode === 'fit' ? `fit:${fitWidth ?? 0}` : `scale:${zoomMode}`;

  // The top of the viewport is a document position, independent of zoom,
  // pane width and the estimated heights of pages rendered much later.
  const pagesRef = useRef<HTMLDivElement | null>(null);
  const applied = useRef<{ top: number; left: number } | null>(null);
  useLayoutEffect(() => {
    const scroll = scrollRef.current;
    if (!scroll || !numPages || !layoutReady) return;
    const capture = () => {
      if (!scroll.clientHeight || !placeholderRefs.current.size) return;
      if (applied.current?.top === scroll.scrollTop && applied.current?.left === scroll.scrollLeft) return;
      const top = scroll.getBoundingClientRect().top;
      // Binary search through the virtual slots, including unrendered pages.
      let low = 1;
      let high = numPages;
      while (low < high) {
        const mid = (low + high) >>> 1;
        const slot = placeholderRefs.current.get(mid);
        if (!slot) return;
        if (slot.getBoundingClientRect().bottom <= top) low = mid + 1;
        else high = mid;
      }
      const rect = placeholderRefs.current.get(low)?.getBoundingClientRect();
      if (!rect?.height) return;
      return {
        kind: 'pdf' as const,
        page: low,
        zoom: zoomMode,
        fraction: scroll.scrollTop === 0 ? 0 : (top - rect.top) / rect.height,
        left: scroll.scrollLeft / Math.max(1, scroll.scrollWidth - scroll.clientWidth),
      };
    };
    const onScroll = () => {
      const next = capture();
      if (!next) return;
      applied.current = { top: scroll.scrollTop, left: scroll.scrollLeft };
      reading.save(next);
    };
    reading.capture(capture);
    scroll.addEventListener('scroll', onScroll);
    return () => scroll.removeEventListener('scroll', onScroll);
  }, [numPages, layoutReady, reading, zoomMode]);

  useLayoutEffect(() => {
    const scroll = scrollRef.current;
    const pages = pagesRef.current;
    if (!scroll || !pages || !numPages || !layoutReady) return;
    const restore = () => {
      // The browser may update scrollTop before dispatching "scroll". Never
      // undo this pending input while an earlier page reports its final size.
      const last = applied.current;
      if (last && (scroll.scrollTop !== Math.min(last.top, scroll.scrollHeight - scroll.clientHeight)
        || scroll.scrollLeft !== Math.min(last.left, scroll.scrollWidth - scroll.clientWidth))) return;
      const anchor = reading.read();
      if (!anchor) return;
      const rect = placeholderRefs.current.get(anchor.page)?.getBoundingClientRect();
      if (!rect?.height || !scroll.clientHeight) return;
      const pageTop = scroll.scrollTop + rect.top - scroll.getBoundingClientRect().top;
      scroll.scrollTop = anchor.page === 1 && anchor.fraction === 0
        ? 0 : pageTop + anchor.fraction * rect.height;
      scroll.scrollLeft = anchor.left * Math.max(0, scroll.scrollWidth - scroll.clientWidth);
      // Ignore the deferred scroll event from this correction. A user
      // movement to any other coordinate immediately takes ownership.
      applied.current = { top: scroll.scrollTop, left: scroll.scrollLeft };
    };
    restore();
    const observer = new ResizeObserver(restore);
    observer.observe(pages);
    return () => observer.disconnect();
  }, [layoutKey, layoutReady, numPages, reading, pageAspects, pageBaseWidths]);

  // Virtualization: track which page placeholders are inside the viewport
  // (plus a generous rootMargin buffer) and only mount real <Page> for those.
  // Depends on numPages + layout — the first paint after onLoadSuccess may
  // still have fitWidth unset (ResizeObserver is async), so we (re)observe
  // once layout settles and placeholders actually mount.
  useEffect(() => {
    if (numPages === 0 || !layoutReady) return;
    const container = scrollRef.current;
    if (!container) return;

    const observer = new IntersectionObserver(
      (entries) => {
        setVisiblePages((prev) => {
          const next = new Set(prev);
          let changed = false;
          for (const entry of entries) {
            const pageNum = Number((entry.target as HTMLElement).dataset.pageNum);
            if (!pageNum) continue;
            if (entry.isIntersecting) {
              if (!next.has(pageNum)) {
                next.add(pageNum);
                changed = true;
              }
            } else {
              if (next.has(pageNum)) {
                next.delete(pageNum);
                changed = true;
              }
            }
          }
          return changed ? next : prev;
        });
      },
      {
        root: container,
        // Viewport + 3 screens of buffer above and below — keeps pages
        // mounted briefly after they scroll out so a quick scroll-back
        // doesn't re-render. Root is the scroll pane only (zoom dock excluded).
        rootMargin: '300% 0px',
        threshold: 0,
      },
    );

    placeholderRefs.current.forEach((el) => observer.observe(el));

    return () => observer.disconnect();
  }, [numPages, layoutReady, layoutKey]);

  const onLoadSuccess = ({ numPages: n }: { numPages: number }) => {
    numPagesRef.current = n;
    setNumPages(n);
    setError(null);
    setForceReconvertOnRetry(false);
    const page = Math.min(n, initial?.page ?? 1);
    if (!initial || page !== initial.page) {
      reading.save({ kind: 'pdf', zoom: zoomMode, page, fraction: 0, left: 0 });
    }
    setVisiblePages(new Set([page]));
    setPageAspects({});
    setPageBaseWidths({});
  };

  const onLoadError = (err: Error) => {
    const message = err.message || 'Failed to load PDF';
    // A converted Office PDF that reached pdf.js but cannot be decoded is
    // suspect even when a browser/pdf.js version uses an unfamiliar error
    // string. Do not rebuild for clear network/HTTP failures.
    const contentFailure = isPdfContentFailure(message)
      || (!!onRetry && !isPdfTransportFailure(message));
    setForceReconvertOnRetry(contentFailure);
    setError(
      contentFailure && onRetry
        ? 'The converted PDF is invalid or incomplete. Retry will rebuild it.'
        : 'Could not load this PDF. The file may be damaged or temporarily unavailable.',
    );
    numPagesRef.current = 0;
    setNumPages(0);
  };

  const onPageLoadSuccess = (page: {
    pageNumber: number;
    width: number;
    height: number;
    originalWidth?: number;
    originalHeight?: number;
  }) => {
    if (!page.width) return;
    const aspect = page.height / page.width;
    const baseWidth = page.originalWidth && page.originalWidth > 0
      ? page.originalWidth
      : NOMINAL_PAGE_WIDTH_PT;
    setPageAspects((prev) => (
      prev[page.pageNumber] === aspect ? prev : { ...prev, [page.pageNumber]: aspect }
    ));
    setPageBaseWidths((prev) => {
      const rounded = Math.round(baseWidth * 10) / 10;
      if (prev[page.pageNumber] === rounded) return prev;
      return { ...prev, [page.pageNumber]: rounded };
    });
  };

  const onPageLoadError = (err: Error) => {
    const message = err.message || '';
    const contentFailure = isPdfContentFailure(message)
      || (!!onRetry && !isPdfTransportFailure(message));
    setForceReconvertOnRetry(contentFailure);
    setError(
      contentFailure && onRetry
        ? 'The converted PDF page is invalid. Retry will rebuild the preview.'
        : 'Could not load this PDF page. The file may be damaged or temporarily unavailable.',
    );
  };

  const widestLayout = useMemo(() => {
    if (zoomMode === 'fit') return fitWidth ?? 0;
    let maxBase = NOMINAL_PAGE_WIDTH_PT;
    for (const w of Object.values(pageBaseWidths)) {
      if (w > maxBase) maxBase = w;
    }
    return maxBase * zoomMode;
  }, [zoomMode, fitWidth, pageBaseWidths]);

  const wideOverflow = zoomMode !== 'fit' && containerWidth > 0 && widestLayout > containerWidth - 8;

  return (
    // Shell owns the zoom dock; only the inner pane scrolls — so the toolbar
    // never rides along with page content at 150%/200%.
    <div style={styles.shell}>
      <div ref={scrollRef} data-pdf-scroll style={styles.scroll}>
        {!error && !numPages && (
          <LoadingOverlay message={slowLoad
            ? 'Download finished, still opening PDF...'
            : 'Download finished, opening PDF...'} />
        )}

        {error && (
          <div style={styles.errorBox}>
            <p style={styles.errorText}>{error}</p>
            <div style={{ display: 'flex', gap: 12 }}>
              <button
                type="button"
                onClick={() => {
                  if (onRetry) {
                    onRetry({ forceReconvert: forceReconvertOnRetry });
                  } else {
                    retry();
                  }
                }}
                style={styles.retryBtn}
              >
                Retry
              </button>
              <FileDownloadLink
                agentId={agentId}
                root={root}
                path={downloadPath}
                style={styles.downloadLink}
              />
            </div>
          </div>
        )}

        {!error && (
          <CompletePdfDocument
            data={data}
            onLoadSuccess={onLoadSuccess}
            onLoadError={onLoadError}
          >
            <div
              ref={pagesRef}
              style={{
                ...styles.pagesColumn,
                alignItems: wideOverflow ? 'flex-start' : 'center',
                width: wideOverflow ? 'max-content' : '100%',
                minWidth: '100%',
                // Hide until the document reports page count. Use opacity,
                // NEVER visibility:visible — a child with visibility:visible
                // punches through an ancestor's visibility:hidden, which is
                // how pinned inactive PDF panes used to paint over the
                // active tab (see pinnedPaneHiddenStyle in previewShared).
                opacity: numPages > 0 ? 1 : 0,
              }}
            >
              {numPages > 0 && layoutReady && Array.from({ length: numPages }, (_, i) => {
                const pageNum = i + 1;
                const isVisible = visiblePages.has(pageNum);
                // Placeholder keeps its slot in the document flow with either the
                // real aspect (cached after first render) or an A4 estimate, so
                // the scrollbar stays stable while pages mount/unmount — critical
                // for multi-page PDFs under virtualization + zoom changes.
                const aspect = pageAspects[pageNum] ?? ESTIMATED_ASPECT;
                const slotWidth = zoomMode === 'fit'
                  ? fitWidth!
                  : (pageBaseWidths[pageNum] ?? NOMINAL_PAGE_WIDTH_PT) * zoomMode;
                const placeholderHeight = aspect * slotWidth;
                return (
                  <div
                    key={pageNum}
                    data-page-num={pageNum}
                    ref={(el) => {
                      if (el) placeholderRefs.current.set(pageNum, el);
                      else placeholderRefs.current.delete(pageNum);
                    }}
                    style={{
                      ...styles.pageWrap,
                      // Keep the slot at least placeholderHeight tall while the real
                      // <Page> canvas loads. Without this the wrap collapses to the
                      // spinner's ~20px height, which shifts total document height,
                      // toggles the container scrollbar, and — because the
                      // ResizeObserver feeds that width back into fitWidth — kicks
                      // off a self-sustaining flicker/jump loop (see scrollbarGutter
                      // note below).
                      height: isVisible ? 'auto' : placeholderHeight,
                      minHeight: placeholderHeight,
                    }}
                  >
                    {isVisible ? (
                      <Page
                        // Key includes layout so canvas rebuilds at the new size
                        // without remounting every virtualized placeholder slot.
                        key={layoutKey}
                        pageNumber={pageNum}
                        {...(zoomMode === 'fit'
                          ? { width: fitWidth }
                          : { scale: zoomMode })}
                        renderAnnotationLayer={false}
                        renderTextLayer={false}
                        loading={<PageSpinner />}
                        onLoadSuccess={onPageLoadSuccess}
                        onLoadError={onPageLoadError}
                      />
                    ) : (
                      // Placeholder: a centered spinner tells the user the page is
                      // queued for render, not that the page is blank. Without this
                      // cue, virtualized pages look like missing content.
                      <div style={{ ...styles.placeholderInner, minHeight: placeholderHeight }}>
                        <PageSpinner />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </CompletePdfDocument>
        )}
      </div>

      {numPages > 0 && (
        <div style={styles.zoomBar} role="toolbar" aria-label="PDF zoom">
          {initial && initial.page > numPages && (
            <span role="status" style={{ fontSize: 11, color: c.textSecondary }}>
              This document now ends at page {numPages}.
            </span>
          )}
          <div style={styles.zoomChips}>
            {PDF_ZOOM_OPTIONS.map((opt) => {
              const active = opt.value === zoomMode;
              return (
                <button
                  key={String(opt.value)}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setZoom(opt.value)}
                  style={{
                    ...styles.zoomChip,
                    ...(active ? styles.zoomChipActive : null),
                  }}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

// Copy the buffer on this instance's mount so pdf.js transferring it into
// the worker cannot detach the parent state (React StrictMode remounts).
function CompletePdfDocument({
  data,
  onLoadSuccess,
  onLoadError,
  children,
}: {
  data: ArrayBuffer;
  onLoadSuccess: (info: { numPages: number }) => void;
  onLoadError: (err: Error) => void;
  children: ReactNode;
}) {
  const file = useMemo(() => ({ data: data.slice(0) }), [data]);
  return (
    <Document
      file={file}
      onLoadSuccess={onLoadSuccess}
      onLoadError={onLoadError}
      loading=""
      error=""
    >
      {children}
    </Document>
  );
}

const styles: Record<string, React.CSSProperties> = {
  shell: {
    height: '100%',
    minWidth: 0,
    display: 'flex',
    flexDirection: 'column',
    background: c.bgSubtle,
    fontFamily: font.sans,
    position: 'relative',
    overflow: 'hidden',
  },
  scroll: {
    flex: 1,
    minHeight: 0,
    minWidth: 0,
    overflow: 'auto',
    position: 'relative',
    // Reserve a stable gutter for the scrollbar even when content doesn't
    // overflow. The ResizeObserver feeds contentRect.width back into
    // fitWidth, so without this, the scrollbar appearing/disappearing as
    // pages mount/unmount changes the available width a few pixels each way,
    // which re-renders every page, which shifts total height, which toggles
    // the scrollbar again — a self-sustaining flicker/jump loop even with no
    // user interaction. `stable` keeps the gutter constant so the width is
    // invariant to overflow state, breaking the feedback loop.
    scrollbarGutter: 'stable',
    overflowAnchor: 'none',
  },
  pagesColumn: {
    display: 'flex',
    flexDirection: 'column',
    gap: 12,
    padding: 12,
    boxSizing: 'border-box',
  },
  pageWrap: {
    background: c.surface, borderRadius: radius.md,
    boxShadow: shadow.sm, overflow: 'hidden',
  },
  // Centered spinner container used inside the placeholder <div> for pages
  // that haven't mounted yet. The spinner signals "queued for render"
  // rather than "blank page" so virtualization doesn't look like missing
  // content.
  placeholderInner: {
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    width: '100%',
  },
  placeholderSpinner: {
    width: 20, height: 20,
    border: `2px solid ${c.border}`,
    borderTopColor: c.accent,
    borderRadius: '50%',
    animation: 'spin 0.8s linear infinite',
  },
  errorBox: {
    background: c.dangerBg, border: `1px solid ${c.danger}20`,
    borderRadius: radius.md, padding: '14px 18px',
    marginBottom: 12, color: c.danger, fontSize: 13,
    display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10,
    width: '100%', maxWidth: 480,
  },
  errorText: { margin: 0 },
  retryBtn: {
    padding: '6px 16px', borderRadius: radius.md,
    border: `1px solid ${c.accent}`, background: 'transparent',
    color: c.accent, cursor: 'pointer', fontSize: 13, fontWeight: 500,
  },
  downloadLink: {
    padding: '6px 16px', borderRadius: radius.md,
    border: `1px solid ${c.danger}`, color: c.danger,
    textDecoration: 'none', fontSize: 13,
  },
  // Docked footer of the shell — not inside the scroll pane, so it cannot
  // slide away with tall/wide page content.
  zoomBar: {
    flexShrink: 0,
    display: 'flex',
    justifyContent: 'center',
    alignItems: 'center',
    width: '100%',
    padding: '8px 10px',
    boxSizing: 'border-box',
    borderTop: `1px solid ${c.border}`,
    background: c.bgSubtle,
    zIndex: 20,
  },
  zoomChips: {
    display: 'flex',
    alignItems: 'center',
    gap: 4,
    padding: '4px 6px',
    borderRadius: radius.pill,
    background: c.surface,
    border: `1px solid ${c.border}`,
    boxShadow: shadow.sm,
    maxWidth: '100%',
    overflowX: 'auto',
    WebkitOverflowScrolling: 'touch',
    scrollbarWidth: 'none',
  },
  zoomChip: {
    flex: '0 0 auto',
    padding: '6px 10px',
    borderRadius: radius.pill,
    border: 'none',
    background: 'transparent',
    color: c.textSecondary,
    cursor: 'pointer',
    fontSize: 12,
    lineHeight: 1.2,
    fontFamily: font.sans,
    fontWeight: 500,
    whiteSpace: 'nowrap',
    minHeight: 32,
    transition: 'background 0.12s, color 0.12s',
  },
  zoomChipActive: {
    background: c.accentBg,
    color: c.accent,
  },
};

function PageSpinner() {
  return <div style={styles.placeholderSpinner} />;
}
