import { useState, useEffect, useLayoutEffect, useRef, useCallback, type MouseEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { PREVIEW_SIZE_THRESHOLDS } from '../state/preview/resources';
import { useFetchBytes, useFileGate } from './useViewerResource';
import { gateLoadingMessage, previewLoadingMessage, styles } from './previewPresentation';
import { FileGateError, LargeFileWarning, LoadingOverlay } from './previewShared';
import { useReading } from '../state/preview/reading';
import { FileDownloadLink } from './FileDownloadLink';

// Extracted from PreviewPane so the TIFF decoder (UTIF, ~50KB) can be lazy-
// loaded only when a TIFF is actually opened. Native image formats
// (png/jpg/...) stay on the fast path — no decoder needed, just fetch the
// blob and hand the URL to <img>.

const ZOOM_MIN = 0.1;
const ZOOM_MAX = 5.0;
const ZOOM_STEP = 0.1;
// Cap decoded preview raster size so a multi-megapixel photo (or a tiny
// file with huge dimensions) cannot freeze the tab. Animated GIF / SVG are
// left alone — canvas re-encode would destroy animation / vector sharpness.
const MAX_PREVIEW_EDGE = 8192;
const MAX_PREVIEW_PIXELS = 16 * 1024 * 1024;

interface Props {
  agentId: string;
  root: string;
  path: string;
  url: string;
  ext: string;
}

function clampZoom(z: number): number {
  return Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, z));
}

// Decode TIFF ArrayBuffer into a PNG blob via UTIF + canvas. UTIF is
// dynamically imported so non-TIFF previews never pay the cost.
function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }
}

async function decodeTiff(buffer: ArrayBuffer, signal?: AbortSignal): Promise<Blob> {
  throwIfAborted(signal);
  const UTIF = (await import('utif')).default;
  throwIfAborted(signal);
  const ifds = UTIF.decode(buffer);
  if (!ifds || ifds.length === 0) throw new Error('No image data in TIFF');
  const ifd = ifds[0]; // multi-page TIFF: show first page
  UTIF.decodeImage(buffer, ifd);
  const rgba: Uint8Array = UTIF.toRGBA8(ifd);
  throwIfAborted(signal);
  const width: number = ifd.width;
  const height: number = ifd.height;
  if (!width || !height) throw new Error('TIFF has no dimensions');
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable');
  const imageData = ctx.createImageData(width, height);
  imageData.data.set(rgba);
  ctx.putImageData(imageData, 0, 0);
  return await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('Failed to encode decoded TIFF'))),
      'image/png',
    );
  });
}

function shouldDownscale(ext: string, blob: Blob): boolean {
  if (ext === 'gif' || ext === 'svg') return false;
  const type = (blob.type || '').toLowerCase();
  if (type === 'image/gif' || type === 'image/svg+xml') return false;
  return true;
}

/** Downscale oversized rasters; returns the original blob when under budget. */
async function maybeDownscaleBlob(
  blob: Blob,
  ext: string,
  signal?: AbortSignal,
): Promise<Blob> {
  throwIfAborted(signal);
  if (!shouldDownscale(ext, blob) || typeof createImageBitmap !== 'function') {
    return blob;
  }
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(blob);
  } catch {
    return blob;
  }
  if (signal?.aborted) {
    bitmap.close();
    throwIfAborted(signal);
  }
  const { width, height } = bitmap;
  const pixels = width * height;
  const edge = Math.max(width, height);
  if (pixels <= MAX_PREVIEW_PIXELS && edge <= MAX_PREVIEW_EDGE) {
    bitmap.close();
    return blob;
  }
  const scale = Math.min(
    MAX_PREVIEW_EDGE / edge,
    Math.sqrt(MAX_PREVIEW_PIXELS / pixels),
  );
  const dw = Math.max(1, Math.round(width * scale));
  const dh = Math.max(1, Math.round(height * scale));
  try {
    const canvas = document.createElement('canvas');
    canvas.width = dw;
    canvas.height = dh;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      bitmap.close();
      return blob;
    }
    ctx.drawImage(bitmap, 0, 0, dw, dh);
    bitmap.close();
    const mime = (blob.type || '').toLowerCase().includes('png')
      ? 'image/png'
      : 'image/jpeg';
    const quality = mime === 'image/jpeg' ? 0.92 : undefined;
    const out = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((b) => resolve(b), mime, quality);
    });
    throwIfAborted(signal);
    return out ?? blob;
  } catch {
    bitmap.close();
    return blob;
  }
}

export function ImagePreview({ agentId, root, path, url, ext }: Props) {
  const gate = useFileGate({ agentId, root, path, threshold: PREVIEW_SIZE_THRESHOLDS.image });
  const fileSize = gate.size;
  const mayLoad = !gate.sizeUnknown && !gate.error && (!gate.isLarge || gate.bypassed);
  const {
    data, mime, loading, retrying, cancel, retry, received, total, slow, error, version,
  } = useFetchBytes(url, mayLoad, agentId);
  if (gate.sizeUnknown) {
    return (
      <div style={styles.imageViewer}>
        <LoadingOverlay
          message={gateLoadingMessage(gate.retrying, gate.slow)}
          onCancel={gate.cancel}
        />
      </div>
    );
  }
  if (gate.error) return <FileGateError message={gate.error} onRetry={gate.retry} />;

  if (gate.isLarge && !gate.bypassed) {
    return (
      <LargeFileWarning
        size={fileSize!}
        flavor="image"
        onForceLoad={gate.forceLoad}
        agentId={agentId}
        root={root}
        path={path}
      />
    );
  }

  if (loading) {
    const title = fileSize
      ? `Loading image (${(fileSize / (1024 * 1024)).toFixed(1)} MB)`
      : 'Loading image...';
    return (
      <div style={styles.imageViewer}>
        <LoadingOverlay message={previewLoadingMessage(retrying, title, { received, total: total ?? fileSize }, slow)}
          onCancel={cancel} />
      </div>
    );
  }
  if (error || !data) return <FileGateError message={error || 'Missing image data'} onRetry={retry} />;
  return <ImageViewer key={version} {...{ agentId, root, path, ext, mime, data, retry }} />;
}

function ImageViewer({
  agentId, root, path, ext, mime, data, retry,
}: Omit<Props, 'url'> & { mime: string; data: ArrayBuffer; retry: () => void }) {
  const [objectURL, setObjectURL] = useState<string | null>(null);
  const [imgLoading, setImgLoading] = useState(true);
  const [slowLoading, setSlowLoading] = useState(false);
  const [imgError, setImgError] = useState<string | null>(null);
  const reading = useReading('image');
  const [initialImage] = useState(reading.read);
  const [zoom, setZoom] = useState(initialImage?.zoom ?? 1);
  const [rotation, setRotation] = useState(initialImage?.rotation ?? 0);
  const [pos, setPos] = useState({ x: initialImage?.x ?? 0, y: initialImage?.y ?? 0 });
  const [dragging, setDragging] = useState(false);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const dragStartRef = useRef<{ x: number; y: number; posX: number; posY: number } | null>(null);
  // Pinch state: two-finger zoom on touch devices.
  const pinchRef = useRef<{
    startDist: number;
    startZoom: number;
    startPos: { x: number; y: number };
    midX: number;
    midY: number;
  } | null>(null);
  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const zoomRef = useRef(zoom);
  const posRef = useRef(pos);
  const imageRef = useRef<HTMLImageElement | null>(null);
  const width = useRef(initialImage?.width ?? 0);
  const abort = useRef<AbortController | null>(null);

  // Translations are screen pixels. Scale them with the untransformed image
  // width so the same document point stays at the center after a resize.
  useLayoutEffect(() => {
    const img = imageRef.current;
    if (imgLoading || !img || imgError) return;
    const resize = () => {
      const nextWidth = img.offsetWidth;
      if (!nextWidth || width.current === nextWidth) return;
      const ratio = width.current ? nextWidth / width.current : 1;
      width.current = nextWidth;
      const { x, y } = posRef.current;
      posRef.current = { x: x * ratio, y: y * ratio };
      setPos(posRef.current);
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(img);
    return () => observer.disconnect();
  }, [imgLoading, imgError]);

  useLayoutEffect(() => {
    if (imgLoading || imgError) return;
    reading.save({ kind: 'image', zoom, rotation, ...pos, width: width.current });
  }, [imgLoading, imgError, pos, reading, rotation, zoom]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let localURL: string | undefined;
    abort.current = controller;
    void (async () => {
      try {
        const isTiff = ext === 'tiff' || ext === 'tif';
        const blob = isTiff
          ? await decodeTiff(data.slice(0), signal)
          : new Blob([data], { type: mime });
        const scaled = await maybeDownscaleBlob(blob, isTiff ? 'png' : ext, signal);
        if (signal.aborted) return;
        localURL = URL.createObjectURL(scaled);
        setObjectURL(localURL);
      } catch (e) {
        if (!signal.aborted) {
          setImgError(e instanceof Error ? e.message : 'Could not decode image');
          setImgLoading(false);
        }
      }
    })();
    return () => {
      controller.abort();
      if (localURL) URL.revokeObjectURL(localURL);
    };
  }, [data, ext, mime]);

  useEffect(() => {
    if (!imgLoading) return;
    const timer = setTimeout(() => setSlowLoading(true), 8000);
    return () => clearTimeout(timer);
  }, [imgLoading]);

  const cancelLoad = () => {
    abort.current?.abort();
    setImgError('Cancelled');
    setImgLoading(false);
  };

  const resetView = useCallback(() => {
    zoomRef.current = 1;
    posRef.current = { x: 0, y: 0 };
    setZoom(1);
    setRotation(0);
    setPos({ x: 0, y: 0 });
  }, []);

  const applyZoomAt = useCallback((nextZoom: number, clientX: number, clientY: number) => {
    const stage = stageRef.current;
    const z0 = zoomRef.current;
    const z1 = clampZoom(+nextZoom.toFixed(2));
    if (z1 === z0) return;
    if (z1 <= 1) {
      zoomRef.current = z1;
      posRef.current = { x: 0, y: 0 };
      setZoom(z1);
      setPos({ x: 0, y: 0 });
      return;
    }
    if (!stage) {
      zoomRef.current = z1;
      setZoom(z1);
      return;
    }
    const rect = stage.getBoundingClientRect();
    const cx = clientX - rect.left - rect.width / 2;
    const cy = clientY - rect.top - rect.height / 2;
    const { x, y } = posRef.current;
    // Keep the stage point under the cursor stable across the zoom change.
    const ratio = z1 / z0;
    const nextPos = {
      x: cx - (cx - x) * ratio,
      y: cy - (cy - y) * ratio,
    };
    zoomRef.current = z1;
    posRef.current = nextPos;
    setZoom(z1);
    setPos(nextPos);
  }, []);

  // Non-passive wheel on the stage so we can preventDefault (stop the
  // preview pane / page from scrolling while zooming). React's onWheel is
  // passive in modern browsers and cannot cancel the scroll.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const onWheel = (e: WheelEvent) => {
      if (imgLoading || imgError) return;
      e.preventDefault();
      const delta = e.deltaY < 0 ? ZOOM_STEP : -ZOOM_STEP;
      applyZoomAt(zoomRef.current + delta, e.clientX, e.clientY);
    };
    stage.addEventListener('wheel', onWheel, { passive: false });
    return () => stage.removeEventListener('wheel', onWheel);
  }, [imgLoading, imgError, applyZoomAt]);

  const handleDoubleClick = useCallback((e: MouseEvent) => {
    if (imgLoading || imgError) return;
    const next = zoomRef.current < 1.5 ? 2.0 : 1.0;
    if (next <= 1) {
      zoomRef.current = 1;
      posRef.current = { x: 0, y: 0 };
      setZoom(1);
      setPos({ x: 0, y: 0 });
      return;
    }
    applyZoomAt(next, e.clientX, e.clientY);
  }, [imgLoading, imgError, applyZoomAt]);

  const endDrag = useCallback(() => {
    setDragging(false);
    dragStartRef.current = null;
  }, []);

  const onPointerDown = useCallback((e: ReactPointerEvent) => {
    if (imgLoading || imgError) return;
    const stage = stageRef.current;
    if (!stage) return;

    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try { stage.setPointerCapture(e.pointerId); } catch { /* ignore */ }

    if (pointersRef.current.size === 2) {
      const pts = [...pointersRef.current.values()];
      const dx = pts[0].x - pts[1].x;
      const dy = pts[0].y - pts[1].y;
      const dist = Math.hypot(dx, dy) || 1;
      const rect = stage.getBoundingClientRect();
      pinchRef.current = {
        startDist: dist,
        startZoom: zoomRef.current,
        startPos: { ...posRef.current },
        midX: (pts[0].x + pts[1].x) / 2 - rect.left - rect.width / 2,
        midY: (pts[0].y + pts[1].y) / 2 - rect.top - rect.height / 2,
      };
      dragStartRef.current = null;
      setDragging(false);
      return;
    }

    // Single-finger / mouse pan only when zoomed in.
    if (zoomRef.current <= 1) return;
    e.preventDefault();
    setDragging(true);
    dragStartRef.current = {
      x: e.clientX,
      y: e.clientY,
      posX: posRef.current.x,
      posY: posRef.current.y,
    };
  }, [imgLoading, imgError]);

  const onPointerMove = useCallback((e: ReactPointerEvent) => {
    if (!pointersRef.current.has(e.pointerId)) return;
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointersRef.current.size >= 2 && pinchRef.current) {
      const pts = [...pointersRef.current.values()];
      const dx = pts[0].x - pts[1].x;
      const dy = pts[0].y - pts[1].y;
      const dist = Math.hypot(dx, dy) || 1;
      const pinch = pinchRef.current;
      const next = clampZoom(+(pinch.startZoom * (dist / pinch.startDist)).toFixed(2));
      if (next <= 1) {
        zoomRef.current = next;
        posRef.current = { x: 0, y: 0 };
        setZoom(next);
        setPos({ x: 0, y: 0 });
        return;
      }
      const ratio = next / pinch.startZoom;
      const nextPos = {
        x: pinch.midX - (pinch.midX - pinch.startPos.x) * ratio,
        y: pinch.midY - (pinch.midY - pinch.startPos.y) * ratio,
      };
      zoomRef.current = next;
      posRef.current = nextPos;
      setZoom(next);
      setPos(nextPos);
      return;
    }

    const start = dragStartRef.current;
    if (!start || zoomRef.current <= 1) return;
    const nextPos = {
      x: start.posX + (e.clientX - start.x),
      y: start.posY + (e.clientY - start.y),
    };
    posRef.current = nextPos;
    setPos(nextPos);
  }, []);

  const onPointerUp = useCallback((e: ReactPointerEvent) => {
    pointersRef.current.delete(e.pointerId);
    if (pointersRef.current.size < 2) pinchRef.current = null;
    if (pointersRef.current.size === 0) endDrag();
    // If one finger remains after a pinch, re-arm pan from current pos.
    if (pointersRef.current.size === 1 && zoomRef.current > 1) {
      const remaining = [...pointersRef.current.values()][0];
      setDragging(true);
      dragStartRef.current = {
        x: remaining.x,
        y: remaining.y,
        posX: posRef.current.x,
        posY: posRef.current.y,
      };
    }
  }, [endDrag]);

  const handleRotate = (dir: 'left' | 'right') => {
    setRotation((r) => (dir === 'left' ? (r - 90 + 360) % 360 : (r + 90) % 360));
  };

  const bumpZoom = (delta: number) => {
    const stage = stageRef.current;
    if (!stage) {
      const z1 = clampZoom(+(zoomRef.current + delta).toFixed(2));
      zoomRef.current = z1;
      setZoom(z1);
      if (z1 <= 1) {
        posRef.current = { x: 0, y: 0 };
        setPos({ x: 0, y: 0 });
      }
      return;
    }
    const rect = stage.getBoundingClientRect();
    applyZoomAt(
      zoomRef.current + delta,
      rect.left + rect.width / 2,
      rect.top + rect.height / 2,
    );
  };

  const interactive = !imgLoading && !imgError;
  const canPan = interactive && zoom > 1;
  const cursor = !interactive
    ? 'default'
    : (dragging ? 'grabbing' : (canPan ? 'grab' : 'zoom-in'));

  return (
    <div style={styles.imageViewer}>
      {imgLoading && (
        <LoadingOverlay
          message={slowLoading ? 'Still decoding image...' : 'Decoding image...'}
          onCancel={cancelLoad}
        />
      )}
      {imgError ? (
        <div style={styles.largeImageWarning}>
          <p style={styles.errorText}>{imgError}</p>
          <div style={{ display: 'flex', gap: 12 }}>
            <button onClick={retry} style={styles.retryBtn}>Retry</button>
            <FileDownloadLink agentId={agentId} root={root} path={path} style={styles.downloadLink} />
          </div>
        </div>
      ) : (
        <>
          <div
            ref={stageRef}
            style={{ ...styles.imageStage, cursor }}
            onDoubleClick={handleDoubleClick}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
          >
            <img
              ref={imageRef}
              src={objectURL || undefined}
              alt={path}
              draggable={false}
              style={{
                ...styles.image,
                display: !objectURL ? 'none' : 'block',
                opacity: imgLoading ? 0 : 1,
                transition: dragging ? 'none' : 'opacity 0.3s ease',
                transform: `translate(${pos.x}px, ${pos.y}px) scale(${zoom}) rotate(${rotation}deg)`,
                transformOrigin: 'center center',
                userSelect: 'none',
                pointerEvents: 'none',
              }}
              onLoad={() => setImgLoading(false)}
              onError={() => {
                setImgLoading(false);
                setImgError('Failed to decode image (data may be corrupt)');
              }}
            />
          </div>
          {interactive && (
            <div style={styles.imageToolbar}>
              <button onClick={() => bumpZoom(-ZOOM_STEP)} style={styles.imgToolBtn} title="Zoom out">&minus;</button>
              <span style={styles.imgZoomLabel}>{Math.round(zoom * 100)}%</span>
              <button onClick={() => bumpZoom(ZOOM_STEP)} style={styles.imgToolBtn} title="Zoom in">+</button>
              <span style={styles.imgToolDivider} />
              <button onClick={() => handleRotate('left')} style={styles.imgToolBtn} title="Rotate left">&#x21ba;</button>
              <button onClick={() => handleRotate('right')} style={styles.imgToolBtn} title="Rotate right">&#x21bb;</button>
              <span style={styles.imgToolDivider} />
              <button onClick={resetView} style={styles.imgToolBtn} title="Reset view">Reset</button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
