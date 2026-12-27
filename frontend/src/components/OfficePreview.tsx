import { lazy, Suspense, useCallback, useLayoutEffect, useMemo, useState } from 'react';
import { fileRawUrl, officeCacheVirtualPath } from '../api/client';
import { useIsMobile } from '../state/useIsMobile';
import { useSse } from '../state/events';
import { ReadingOutput, useReading } from '../state/preview/reading';
import { c, toolbarHeight } from '../theme';
import { CompactSelect } from './CompactSelect';
import { FileDownloadLink } from './FileDownloadLink';
import { styles } from './previewPresentation';
import { LoadingOverlay } from './previewShared';
import { OfficeOutputProvider } from './previewResources';
import { useViewerResource } from './useViewerResource';

const PdfPreview = lazy(() => import('./PdfPreview').then((m) => ({ default: m.PdfPreview })));
const CsvPreview = lazy(() => import('./CsvPreview').then((m) => ({ default: m.CsvPreview })));

interface Props {
  agentId: string;
  root: string;
  path: string;
}

export function OfficePreview({ agentId, root, path }: Props) {
  const isMobile = useIsMobile();
  const fallback = useMemo(() => ({
    agentId, root, path, key: 'single', id: 'single', format: 'office' as const, threshold: Infinity,
  }), [agentId, root, path]);
  const resource = useViewerResource(fallback);
  const { snapshot, store, resourceKey, cancel, retry } = resource;
  const { outputs, version } = snapshot;
  const reading = useReading('office');
  const [selection, setSelection] = useState(() => reading.read());

  useSse(useCallback((evt) => {
    if (evt.event === 'progress') store.officeProgress(resourceKey, evt.data);
  }, [store, resourceKey]), snapshot.status === 'loading');

  const labels = useMemo(() => outputs?.map(o => o.label), [outputs]);
  const selected = selection ?? reading.read();
  const named = outputs?.findIndex(o => o.label === selected?.label) ?? -1;
  const sheet = named >= 0 ? named : Math.min(selected?.sheet ?? 0, (outputs?.length ?? 1) - 1);
  useLayoutEffect(() => {
    if (labels) reading.save({ kind: 'office', sheet, label: labels[sheet], labels });
  }, [reading, sheet, labels]);

  if (!outputs) {
    return (
      <div style={styles.container}>
        {snapshot.error ? (
          <div style={styles.download}>
            <p role="alert" style={styles.downloadText}>{snapshot.error}</p>
            <button type="button" onClick={retry} style={styles.retryBtn}>Retry</button>
            <FileDownloadLink agentId={agentId} root={root} path={path} style={styles.downloadLink} />
          </div>
        ) : (
          <LoadingOverlay
            message={snapshot.message || (snapshot.slow ? 'Still preparing preview…' : 'Preparing preview…')}
            onCancel={cancel}
          />
        )}
      </div>
    );
  }

  // Sheet labels survive insertions. The numeric fallback is also the only
  // sheet information written to the optional page-restoration snapshot.
  const output = outputs[sheet];
  const derivedPath = officeCacheVirtualPath(output.cache_key, output.format);
  const url = fileRawUrl(agentId, root, derivedPath);
  const select = (index: number) => {
    const next = { kind: 'office' as const, sheet: index, label: outputs[index].label, labels };
    setSelection(next);
    reading.save(next);
  };

  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', background: c.bg }}>
      {outputs.length > 1 && (
        <div style={styles.htmlToolbar}>
          <span style={{ fontSize: 12, color: c.textMuted }}>Worksheet</span>
          <CompactSelect
            aria-label="Worksheet"
            compact={isMobile}
            frameStyle={{ minWidth: 120, maxWidth: 320 }}
            value={sheet}
            onChange={event => select(Number(event.target.value))}
            style={{ ...styles.toolBtn, height: toolbarHeight, maxWidth: 320 }}
          >
            {outputs.map((item, index) => (
              <option key={index} value={index}>{item.label}</option>
            ))}
          </CompactSelect>
        </div>
      )}
      <div style={{ flex: 1, position: 'relative', minHeight: 0 }}>
        <ReadingOutput slot={String(sheet)}>
          <OfficeOutputProvider
            key={version + ':' + derivedPath}
            binding={resource} version={version} format={output.format} path={derivedPath} agentId={agentId} root={root}
          >
            <Suspense fallback={<LoadingOverlay message="Loading viewer…" />}>
              {output.format === 'csv' ? (
                <CsvPreview url={url} ext="csv" path={derivedPath} downloadPath={path} agentId={agentId} root={root} />
              ) : (
                <PdfPreview
                  agentId={agentId} root={root} path={derivedPath} url={url} downloadPath={path}
                  onRetry={retry}
                />
              )}
            </Suspense>
          </OfficeOutputProvider>
        </ReadingOutput>
      </div>
    </div>
  );
}
