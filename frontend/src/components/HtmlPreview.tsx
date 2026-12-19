import { useState, useEffect, useRef, useCallback } from 'react';
import { createPreviewSession } from '../api/client';
import { retryAsync } from '../api/retry';
import { c } from '../theme';

import {
  useFileGate,
  FileGateError,
  LargeFileWarning,
  PREVIEW_SIZE_THRESHOLDS,
  useMounted,
  LoadingOverlay,
  gateLoadingMessage,
  styles,
} from './previewShared';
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
  const shouldLoad = !gate.sizeUnknown && !gate.error && (!gate.isLarge || gate.bypassed);
  const [documentUrl, setDocumentUrl] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [slowPreviewSetup, setSlowPreviewSetup] = useState(false);
  const [previewRetryToken, setPreviewRetryToken] = useState(0);
  const [iframeKey, setIframeKey] = useState(0);
  const [iframeLoading, setIframeLoading] = useState(true);
  const [slowRendering, setSlowRendering] = useState(false);
  const mounted = useMounted();
  const previewCancelRef = useRef<AbortController | null>(null);
  const previewSetupTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const slowTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wrapperUrlRef = useRef<string | null>(null);
  const wrapperRevokeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!shouldLoad) {
      previewCancelRef.current?.abort();
      previewCancelRef.current = null;
      if (previewSetupTimerRef.current) clearTimeout(previewSetupTimerRef.current);
      setDocumentUrl(null);
      setPreviewError(null);
      setPreviewLoading(false);
      setSlowPreviewSetup(false);
      return;
    }

    let cancelled = false;
    const controller = new AbortController();
    previewCancelRef.current = controller;
    setDocumentUrl(null);
    setPreviewError(null);
    setPreviewLoading(true);
    setSlowPreviewSetup(false);
    if (previewSetupTimerRef.current) clearTimeout(previewSetupTimerRef.current);
    previewSetupTimerRef.current = setTimeout(() => {
      if (mounted.current) setSlowPreviewSetup(true);
    }, 8000);
    void (async () => {
      try {
        const session = await retryAsync(
          () => createPreviewSession(agentId, root, path, controller.signal),
          {
            maxAttempts: 3,
            agentId,
            signal: controller.signal,
            onRetry: () => {
              if (!cancelled && mounted.current) setSlowPreviewSetup(true);
            },
          },
        );
        if (cancelled || !mounted.current) return;
        // The hub serves this URL in document mode for navigation requests,
        // injecting the sandbox guards (absolute <base>, CSP meta, anchor
        // fixup) server-side.
        setDocumentUrl(new URL(session.document_url, window.location.href).href);
        setIframeKey((k) => k + 1);
        setIframeLoading(true);
        setSlowRendering(false);
        setPreviewLoading(false);
        setSlowPreviewSetup(false);
        if (previewSetupTimerRef.current) clearTimeout(previewSetupTimerRef.current);
      } catch (e: unknown) {
        const err = e as { name?: string; message?: string; error?: string };
        if (err?.name === 'AbortError') return;
        if (cancelled || !mounted.current) return;
        setPreviewError(err?.message || err?.error || (isNotebook ? 'Failed to prepare notebook preview' : 'Failed to prepare HTML preview'));
        setPreviewLoading(false);
        setSlowPreviewSetup(false);
        if (previewSetupTimerRef.current) clearTimeout(previewSetupTimerRef.current);
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
      if (previewCancelRef.current === controller) previewCancelRef.current = null;
      if (previewSetupTimerRef.current) clearTimeout(previewSetupTimerRef.current);
    };
  }, [agentId, root, path, isNotebook, shouldLoad, previewRetryToken, mounted]);

  useEffect(() => {
    if (!iframeLoading || !documentUrl) return;
    slowTimerRef.current = setTimeout(() => {
      if (mounted.current) setSlowRendering(true);
    }, 8000);
    return () => {
      if (slowTimerRef.current) clearTimeout(slowTimerRef.current);
    };
  }, [iframeLoading, documentUrl, mounted]);

  useEffect(() => () => {
    previewCancelRef.current?.abort();
    if (previewSetupTimerRef.current) clearTimeout(previewSetupTimerRef.current);
    if (slowTimerRef.current) clearTimeout(slowTimerRef.current);
    if (wrapperRevokeTimerRef.current) clearTimeout(wrapperRevokeTimerRef.current);
    if (wrapperUrlRef.current) URL.revokeObjectURL(wrapperUrlRef.current);
  }, []);

  const handleIframeLoad = useCallback(() => {
    if (slowTimerRef.current) clearTimeout(slowTimerRef.current);
    setIframeLoading(false);
    setSlowRendering(false);
  }, []);

  const handleIframeError = useCallback(() => {
    if (slowTimerRef.current) clearTimeout(slowTimerRef.current);
    setIframeLoading(false);
    setSlowRendering(false);
  }, []);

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

  const handleRefresh = useCallback(() => {
    if (!documentUrl) return;
    setIframeLoading(true);
    setSlowRendering(false);
    setIframeKey((k) => k + 1);
  }, [documentUrl]);

  const handlePreviewSetupCancel = useCallback(() => {
    previewCancelRef.current?.abort();
    previewCancelRef.current = null;
    if (previewSetupTimerRef.current) clearTimeout(previewSetupTimerRef.current);
    setDocumentUrl(null);
    setPreviewLoading(false);
    setSlowPreviewSetup(false);
    setIframeLoading(false);
    setPreviewError('Cancelled');
  }, []);

  if (gate.sizeUnknown) {
    return (
      <div style={styles.container}>
        <LoadingOverlay
          message={gateLoadingMessage(gate.retrying)}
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

  if (previewLoading || (!documentUrl && !previewError && shouldLoad)) {
    return (
      <div style={styles.container}>
        <LoadingOverlay
          message={slowPreviewSetup ? 'Still preparing secure preview. The agent may be slow or reconnecting...' : 'Preparing secure HTML preview...'}
          onCancel={handlePreviewSetupCancel}
        />
      </div>
    );
  }
  if (previewError) {
    return (
      <div style={styles.container}>
        <div style={styles.largeImageWarning}>
          <p style={styles.errorText}>{previewError}</p>
          <div style={{ display: 'flex', gap: 12 }}>
            <button onClick={() => setPreviewRetryToken((n) => n + 1)} style={styles.retryBtn}>Retry</button>
            <FileDownloadLink agentId={agentId} root={root} path={path} style={styles.downloadLink} />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div style={styles.htmlContainer}>
      <div style={styles.htmlToolbar}>
        <button onClick={handleRefresh} style={styles.toolbarBtn} title="Reload preview">
          &#x21bb;
        </button>
        <button onClick={openInNewWindow} style={styles.toolbarBtn} title="Open in new window">
          &#x2197;
        </button>
      </div>

      <div style={styles.htmlContent}>
        {iframeLoading && (
          <LoadingOverlay
            message={slowRendering
              ? 'Still loading HTML — the agent may be slow or reconnecting...'
              : 'Loading HTML...'}
            onCancel={handlePreviewSetupCancel}
          />
        )}
        {documentUrl && (
          <iframe
            key={iframeKey}
            src={documentUrl}
            sandbox={HTML_SANDBOX}
            style={styles.htmlFrame}
            title="HTML Preview"
            onLoad={handleIframeLoad}
            onError={handleIframeError}
          />
        )}
      </div>
    </div>
  );
}
