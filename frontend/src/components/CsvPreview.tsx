import { memo, useLayoutEffect, useRef, useState } from 'react';

import { PREVIEW_SIZE_THRESHOLDS } from '../state/preview/resources';
import { useFetchText, useFileGate } from './useViewerResource';
import { gateLoadingMessage, previewLoadingMessage, styles } from './previewPresentation';
import { FileGateError, LargeFileWarning, CopyButton, LoadingOverlay } from './previewShared';
import { useReading } from '../state/preview/reading';
import { FileDownloadLink } from './FileDownloadLink';
import {
  CSV_PREVIEW_ROWS,
  detectCsvDelimiter,
  parseCsvPreview,
} from './csvPreviewParser';

const CSV_PREVIEW_MAX_BYTES = 15 * 1024 * 1024;

interface Props {
  url: string;
  ext: string;
  path: string;
  downloadPath?: string;
  agentId: string;
  root: string;
}

export function CsvPreview({ url, ext, agentId, root, path, downloadPath = path }: Props) {
  const gate = useFileGate({ agentId, root, path, threshold: PREVIEW_SIZE_THRESHOLDS.csv });
  const isTooLarge = gate.size !== null && gate.size > CSV_PREVIEW_MAX_BYTES;
  const canLoad = !gate.sizeUnknown
    && !gate.error
    && !isTooLarge
    && (!gate.isLarge || gate.bypassed);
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
  if (isTooLarge) {
    return (
      <div style={styles.container}>
        <div style={styles.largeImageWarning}>
          <p style={styles.largeImageTitle}>
            CSV is too large to preview ({(gate.size! / (1024 * 1024)).toFixed(1)} MB)
          </p>
          <p style={styles.largeImageText}>
            Files larger than 15 MB are not loaded to keep this tab responsive.
          </p>
          <FileDownloadLink
            agentId={agentId}
            root={root}
            path={downloadPath}
            style={styles.downloadLink}
          >
            Download original file
          </FileDownloadLink>
        </div>
      </div>
    );
  }
  if (gate.isLarge && !gate.bypassed) {
    return (
      <LargeFileWarning
        size={gate.size!}
        flavor="CSV"
        onForceLoad={gate.forceLoad}
        agentId={agentId}
        root={root}
        path={downloadPath}
      />
    );
  }

  if (loading) {
    return (
      <div style={styles.container}>
        <LoadingOverlay message={previewLoadingMessage(retrying, 'Loading CSV...', { received, total }, slow)} onCancel={cancel} />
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
            <FileDownloadLink
              agentId={agentId}
              root={root}
              path={downloadPath}
              style={styles.downloadLink}
            />
          </div>
        </div>
      </div>
    );
  }

  return <CsvDocument raw={text!} ext={ext} />;
}

const CsvDocument = memo(function CsvDocument({ raw, ext }: { raw: string; ext: string }) {
  const reading = useReading('csv');
  const [view, setView] = useState<'table' | 'raw'>(() => reading.read()?.view ?? 'table');
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const tableRef = useRef<HTMLDivElement | null>(null);
  const rawRef = useRef<HTMLPreElement | null>(null);

  useLayoutEffect(() => {
    const outer = scrollRef.current;
    const inner = view === 'table' ? tableRef.current : rawRef.current;
    if (!outer || !inner) return;
    const saved = reading.read();
    const row = inner.querySelector('tbody tr');
    const capture = () => {
      if (!outer.isConnected || !inner.isConnected) return;
      const rowHeight = row?.getBoundingClientRect().height;
      return {
        ...reading.read(),
        kind: 'csv' as const, view,
        outer: { top: outer.scrollTop, left: outer.scrollLeft },
        [view]: { top: inner.scrollTop, left: inner.scrollLeft },
        ...(rowHeight ? { record: Math.floor((outer.scrollTop + inner.scrollTop) / rowHeight) } : {}),
      };
    };
    const save = () => {
      const position = capture();
      if (position) reading.save(position);
    };
    if (saved) {
      outer.scrollTop = saved.view === view ? saved.outer.top : 0;
      outer.scrollLeft = saved.view === view ? saved.outer.left : 0;
      inner.scrollTop = saved[view]?.top ?? 0;
      inner.scrollLeft = saved[view]?.left ?? 0;
    }
    reading.capture(capture);
    save();
    outer.addEventListener('scroll', save);
    inner.addEventListener('scroll', save);
    return () => {
      outer.removeEventListener('scroll', save);
      inner.removeEventListener('scroll', save);
    };
  }, [view, raw, reading]);

  const defaultDelim = ext === 'tsv' ? '\t' : ',';
  const delim = detectCsvDelimiter(raw, defaultDelim);
  const delimLabel = delim === '\t' ? 'tab' : delim;
  const parsed = parseCsvPreview(raw, delim);
  const rows = parsed.rows;
  const isTruncated = parsed.totalRecords > CSV_PREVIEW_ROWS;
  const header = rows[0] || [];
  const bodyRows = rows.slice(1);
  const maxCols = rows.reduce((m, r) => Math.max(m, r.length), 0);

  return (
    <div ref={scrollRef} style={{ ...styles.codeContainer, display: 'flex', flexDirection: 'column' }}>
      <div style={styles.codeToolbar}>
        <span style={styles.metaInfo}>
          {parsed.totalRecords.toLocaleString()} rows{isTruncated ? ` (showing first ${CSV_PREVIEW_ROWS})` : ''}, delim: {delimLabel}
        </span>
        <div style={{ display: 'flex', gap: 4, alignItems: 'center', flexShrink: 0 }}>
          <button
            onClick={() => setView(view === 'table' ? 'raw' : 'table')}
            style={styles.toolBtn}
            title="Toggle view"
          >
            {view === 'table' ? 'Raw' : 'Table'}
          </button>
          <CopyButton text={raw} />
        </div>
      </div>
      {view === 'raw' ? (
        <pre ref={rawRef} style={{
          ...styles.code,
          whiteSpace: 'pre',
          wordBreak: 'normal',
          overflow: 'auto',
        }}>{parsed.rawRecords.join('\n')}{isTruncated ? '\n\n... (truncated)' : ''}</pre>
      ) : (
        <div ref={tableRef} style={styles.csvTableWrap}>
          <table style={styles.csvTable}>
            {header.length > 0 && (
              <thead>
                <tr>
                  {Array.from({ length: maxCols }).map((_, i) => (
                    <th key={i} style={styles.csvTh}>{header[i] ?? ''}</th>
                  ))}
                </tr>
              </thead>
            )}
            <tbody>
              {bodyRows.map((row, ri) => (
                <tr key={ri}>
                  {Array.from({ length: maxCols }).map((_, ci) => (
                    <td key={ci} style={styles.csvTd}>{row[ci] ?? ''}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
});
