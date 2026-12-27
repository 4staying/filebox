import { memo, useLayoutEffect, useRef } from 'react';
import { MarkdownContent } from './MarkdownContent';

import { PREVIEW_SIZE_THRESHOLDS } from '../state/preview/resources';
import { useFetchText, useFileGate } from './useViewerResource';
import { gateLoadingMessage, previewLoadingMessage, styles } from './previewPresentation';
import { FileGateError, LargeFileWarning, CopyButton, LoadingOverlay } from './previewShared';
import { useReading } from '../state/preview/reading';
import { FileDownloadLink } from './FileDownloadLink';

interface Props {
  url: string;
  agentId: string;
  root: string;
  path: string;
}

export function MarkdownPreview({ url, agentId, root, path }: Props) {
  const gate = useFileGate({ agentId, root, path, threshold: PREVIEW_SIZE_THRESHOLDS.markdown });
  const canLoad = !gate.sizeUnknown && !gate.error && (!gate.isLarge || gate.bypassed);
  const { text, error, loading, retrying, cancel, retry, received, total, slow } = useFetchText(url, canLoad, agentId);
  if (gate.sizeUnknown) {
    return (
      <div style={styles.container}>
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
        size={gate.size!}
        flavor="markdown"
        onForceLoad={gate.forceLoad}
        agentId={agentId}
        root={root}
        path={path}
      />
    );
  }

  if (loading) {
    return (
      <div style={styles.container}>
        <LoadingOverlay message={previewLoadingMessage(retrying, 'Loading markdown...', { received, total }, slow)} onCancel={cancel} />
      </div>
    );
  }
  if (error) {
    return (
      <div style={styles.container}>
        <div style={styles.largeImageWarning}>
          <p style={styles.errorText}>{error}</p>
          <div style={{ display: 'flex', gap: 12 }}>
            <button onClick={retry} style={styles.retryBtn}>Retry</button>
            <FileDownloadLink agentId={agentId} root={root} path={path} style={styles.downloadLink} />
          </div>
        </div>
      </div>
    );
  }

  return <MarkdownDocument raw={text!} />;
}

const MarkdownDocument = memo(function MarkdownDocument({ raw }: { raw: string }) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const reading = useReading('markdown');

  useLayoutEffect(() => {
    const el = scrollRef.current;
    const content = contentRef.current;
    if (!el || !content) return;
    const blocks = content.children;
    let appliedTop: number | undefined;
    let appliedLeft: number | undefined;
    const capture = () => {
      if (!el.isConnected || (el.scrollTop === appliedTop && el.scrollLeft === appliedLeft)) return;
      const position = { kind: 'markdown' as const, top: el.scrollTop, left: el.scrollLeft };
      if (position.top === 0 || !blocks.length) return position;
      const top = el.getBoundingClientRect().top;
      let lo = 0;
      let hi = blocks.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (blocks[mid].getBoundingClientRect().bottom <= top) lo = mid + 1;
        else hi = mid;
      }
      const rect = blocks[lo].getBoundingClientRect();
      return rect.height ? { ...position, block: lo, offset: top - rect.top } : position;
    };
    const restore = () => {
      if (appliedTop != null && el.scrollTop !== Math.min(appliedTop, el.scrollHeight - el.clientHeight)) return;
      const saved = reading.read();
      if (!saved) return;
      const rect = saved.block != null && blocks[saved.block]?.getBoundingClientRect();
      el.scrollTop = rect && rect.height && saved.offset != null
        ? el.scrollTop + rect.top - el.getBoundingClientRect().top + saved.offset
        : saved.top;
      el.scrollLeft = saved.left;
      appliedTop = el.scrollTop;
      appliedLeft = el.scrollLeft;
    };
    const onScroll = () => {
      const position = capture();
      if (!position) return;
      appliedTop = el.scrollTop;
      appliedLeft = el.scrollLeft;
      reading.save(position);
    };
    reading.capture(capture);
    restore();
    el.addEventListener('scroll', onScroll);
    // Late image loads, fonts and pane resizes move the block without a
    // user scroll. Reapply the latest anchor, never a stale mount snapshot.
    const observer = new ResizeObserver(restore);
    observer.observe(content);
    return () => {
      el.removeEventListener('scroll', onScroll);
      observer.disconnect();
    };
  }, [raw, reading]);

  const isTruncated = raw.length > 500000;
  const displayText = isTruncated ? raw.slice(0, 500000) + '\n\n---\n*File truncated*' : raw;

  return (
    <div ref={scrollRef} style={{ ...styles.markdownContainer, overflowAnchor: 'none' }}>
      <div style={styles.codeToolbar}>
        <span style={styles.metaInfo}>{raw.length.toLocaleString()} chars{isTruncated ? ' (truncated)' : ''}</span>
        <CopyButton text={raw} />
      </div>
      <div ref={contentRef} className="markdown" style={{ ...styles.markdown, marginTop: 0 }}>
        <MarkdownContent text={displayText} />
      </div>
    </div>
  );
});
