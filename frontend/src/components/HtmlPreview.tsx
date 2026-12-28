import { useState, useEffect, useLayoutEffect, useRef, useCallback } from 'react';
import { createPreviewSession } from '../api/client';
import { isRetryableError, retryAsync } from '../api/retry';
import { c } from '../theme';
import { IconOpenExternal, IconRefresh } from './icons';
import { useReading } from '../state/preview/reading';

import { PREVIEW_SIZE_THRESHOLDS } from '../state/preview/resources';
import { useFileGate } from './useViewerResource';
import { gateLoadingMessage, styles } from './previewPresentation';
import { FileGateError, LargeFileWarning, LoadingOverlay, PreviewHint } from './previewShared';
import { FileDownloadLink } from './FileDownloadLink';

interface Props {
  agentId: string;
  root: string;
  path: string;
}

const HTML_SANDBOX = 'allow-scripts allow-downloads';

// Outer page is a top-level blob: URL (renders fine in Safari). The inner
// iframe loads the tokenized document URL directly — the hub serves it in
// document mode (injected <base> + CSP), so relative links and #anchors keep
// working. srcdoc cannot do that for a document that must navigate itself.
function makeSandboxWrapper(documentUrl: string): string {
  const origin = new URL(documentUrl).origin;
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; object-src 'none'; frame-src ${origin};">
<title>HTML Preview</title>
<style>
html,body{margin:0;width:100%;height:100%;background:${c.surface};}
iframe{border:0;width:100%;height:100%;}
</style>
</head>
<body>
<iframe sandbox="${HTML_SANDBOX}" src="${documentUrl}" title="HTML Preview"></iframe>
</body>
</html>`;
}

// Raw HTML source view is intentionally disabled: modern HTML reports and
// notebooks routinely embed megabytes of single-line base64 PNG/data URIs
// which freeze the browser when laid out in a text node. Users can download
// the file from the preview header or inspect it via "Open in new window".
export function HtmlPreview({ agentId, root, path }: Props) {
  const isNotebook = path.toLowerCase().endsWith('.ipynb');
  const gate = useFileGate({
    agentId,
    root,
    path,
    threshold: isNotebook ? PREVIEW_SIZE_THRESHOLDS.ipynb : PREVIEW_SIZE_THRESHOLDS.html,
  });
  if (gate.sizeUnknown || (!gate.version && !gate.error && gate.bypassed)) {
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
        flavor="HTML"
        onForceLoad={gate.forceLoad}
        agentId={agentId}
        root={root}
        path={path}
      />
    );
  }

  return (
    <SandboxSession key={gate.version} agentId={agentId} root={root} path={path}
      active={gate.active} reconnecting={gate.reconnecting} reportError={gate.reportError} />
  );
}

// Sandboxes are private to one tab. Keep the frame alive when parked, but
// never mint a session for an inactive view. Expiry is handled on demand,
// not by periodically reloading a document the user is reading.
function SandboxSession({ agentId, root, path, active, reconnecting, reportError }: Props & {
  active: boolean;
  reconnecting: boolean;
  reportError: (error: unknown) => void;
}) {
  const reading = useReading('html');
  const [recreated] = useState(() => !!reading.read()?.opened);
  const [session, setSession] = useState<{ url: string; expiresAt: number } | null>(null);
  const [expired, setExpired] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [slow, setSlow] = useState(false);
  const [iframeKey, setIframeKey] = useState(0);
  const [iframeLoading, setIframeLoading] = useState(true);
  const frame = useRef<HTMLIFrameElement>(null);
  const [confirmed, setConfirmed] = useState(false);
  const previewCancelRef = useRef<AbortController | null>(null);
  const wrapperUrlRef = useRef<string | null>(null);
  const wrapperRevokeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // A stat can be ready while the tab's private navigation is still in
  // progress. Keep completed documents, but detach unfinished ones before
  // their old load event can mark the replacement ready.
  if (reconnecting && ((session && (iframeLoading || !confirmed)) || (iframeLoading && previewError))) {
    setSession(null);
    setConfirmed(false);
    setIframeLoading(true);
    setPreviewError(null);
    setExpired(false);
    setSlow(false);
  }

  // Browsers also fire load for blocked HTTP error pages. Only the current
  // opaque frame can confirm its own rendering. This grants no access.
  useLayoutEffect(() => {
    if (!session) return;
    const receive = (event: MessageEvent) => {
      if (event.data === 'filebox-preview-document' && event.origin === 'null' &&
          event.source && event.source === frame.current?.contentWindow) setConfirmed(true);
    };
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, [session]);

  useEffect(() => {
    if (!active || session || previewError) return;
    const job = new AbortController();
    previewCancelRef.current = job;
    queueMicrotask(async () => {
      if (job.signal.aborted) return;
      try {
        const result = await retryAsync(
          (_, signal) => createPreviewSession(agentId, root, path, signal),
          { maxAttempts: 3, agentId, signal: job.signal },
        );
        if (job.signal.aborted) return;
        reading.save({ kind: 'html', opened: true });
        setSession({
          url: new URL(result.document_url, window.location.href).href,
          expiresAt: Date.now() + result.expires_in_sec * 1000,
        });
      } catch (error) {
        if (job.signal.aborted) return;
        reportError(error);
        if (!isRetryableError(error)) setIframeLoading(false);
        setPreviewError((error as { message?: string })?.message || 'Failed to prepare secure preview.');
      }
    });
    return () => {
      job.abort();
      previewCancelRef.current = null;
    };
  }, [active, agentId, root, path, reading, session, previewError, reportError]);

  useEffect(() => {
    if (!session) return;
    const timer = setTimeout(() => setExpired(true), Math.max(0, session.expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [session]);

  useEffect(() => {
    if (!active || !iframeLoading || previewError) return;
    const timer = setTimeout(() => setSlow(true), 8000);
    return () => clearTimeout(timer);
  }, [active, iframeLoading, previewError]);

  useEffect(() => () => {
    if (wrapperRevokeTimerRef.current) clearTimeout(wrapperRevokeTimerRef.current);
    if (wrapperUrlRef.current) URL.revokeObjectURL(wrapperUrlRef.current);
  }, []);

  const documentUrl = session?.url;
  const openInNewWindow = useCallback(() => {
    if (!documentUrl) return;
    if (wrapperRevokeTimerRef.current) clearTimeout(wrapperRevokeTimerRef.current);
    if (wrapperUrlRef.current) URL.revokeObjectURL(wrapperUrlRef.current);

    const wrapperBlob = new Blob([makeSandboxWrapper(documentUrl)], { type: 'text/html' });
    const wrapperUrl = URL.createObjectURL(wrapperBlob);
    wrapperUrlRef.current = wrapperUrl;
    window.open(wrapperUrl, '_blank', 'noopener,noreferrer');
    wrapperRevokeTimerRef.current = setTimeout(() => {
      if (wrapperUrlRef.current === wrapperUrl) {
        URL.revokeObjectURL(wrapperUrl);
        wrapperUrlRef.current = null;
      }
    }, 60000);
  }, [documentUrl]);

  function reload() {
    setExpired(false);
    setIframeLoading(true);
    setSlow(false);
    setPreviewError(null);
    if (expired || !confirmed) setSession(null);
    setConfirmed(false);
    setIframeKey(k => k + 1);
  }

  function cancel() {
    previewCancelRef.current?.abort();
    setIframeLoading(false);
    setSession(null);
    setPreviewError('Cancelled');
  }

  if (previewError) {
    return (
      <div style={styles.container}>
        <div style={styles.largeImageWarning}>
          <p role="alert" style={styles.errorText}>{previewError}</p>
          <div style={{ display: 'flex', gap: 12 }}>
            <button onClick={reload} style={styles.retryBtn}>Retry</button>
            <FileDownloadLink agentId={agentId} root={root} path={path} style={styles.downloadLink} />
          </div>
        </div>
      </div>
    );
  }

  if (!documentUrl && reconnecting) return null;
  if (!documentUrl) return (
    <LoadingOverlay
      message={slow ? 'Still preparing secure preview. The agent may be slow or reconnecting…' : 'Preparing secure preview…'}
      onCancel={cancel}
    />
  );

  const status = expired ? 'Preview expired. Reload to reconnect. Scroll position may reset.'
    : recreated && confirmed && !iframeLoading && iframeKey === 0 ? 'Preview rebuilt. Scroll position may have reset.' : '';
  return (
    <div style={styles.htmlContainer}>
      <div style={styles.htmlToolbar}>
        <button onClick={reload} style={styles.toolbarBtn} title={expired ? status : 'Reload preview'} aria-label="Reload preview">
          <IconRefresh />
        </button>
        <button onClick={openInNewWindow} disabled={expired} style={styles.toolbarBtn}
          title="Open in new window" aria-label="Open in new window">
          <IconOpenExternal />
        </button>
        {status && <PreviewHint key={status} message={status} style={styles.metaInfo} />}
        {!iframeLoading && !confirmed && !expired && (
          <span role="alert" style={styles.metaInfo}>Preview could not be confirmed. Reload to retry.</span>
        )}
      </div>
      <div style={styles.htmlContent}>
        {iframeLoading && (
          <LoadingOverlay message={slow ? 'Still loading preview. The agent may be slow or reconnecting…' : 'Loading preview…'}
            onCancel={cancel} />
        )}
        <iframe
          ref={frame}
          key={iframeKey}
          src={documentUrl}
          sandbox={HTML_SANDBOX}
          style={styles.htmlFrame}
          title="HTML Preview"
          onLoad={() => { setIframeLoading(false); setSlow(false); }}
          onError={() => { setSession(null); setPreviewError('Unable to display the preview.'); }}
        />
      </div>
    </div>
  );
}
