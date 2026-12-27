import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { PreviewTab } from '../state/previewTabs';
import { type ResourceStore, PREVIEW_SIZE_THRESHOLDS } from '../state/preview/resources';
import { c } from '../theme';
import { useResourceSnapshot, PreviewResource, type Binding } from './useViewerResource';

// A cached file often finishes its metadata check before the user can read
// a notice. Once progress is visible, keep the same Cancel button throughout
// the request, including a restart that returns to the checking phase.
function RefreshProgress({ checking, children }: { checking: boolean; children: ReactNode }) {
  const [visible, setVisible] = useState(!checking);
  useEffect(() => {
    if (visible) return;
    const timer = window.setTimeout(() => setVisible(true), 200);
    return () => window.clearTimeout(timer);
  }, [visible]);
  if (!visible && !checking) setVisible(true);
  return visible ? children : null;
}

function ResourceNotice({ binding }: { binding: Binding }) {
  const snapshot = useResourceSnapshot(binding);
  const { store, resourceKey, owner } = binding;
  // The already published file stays interactive during a refresh. Never use
  // its existence to suppress a change, failed refresh, or size confirmation.
  if (!snapshot.version || snapshot.status === 'ready') return null;
  const confirming = snapshot.status === 'confirm';
  const busy = snapshot.status === 'checking' || snapshot.status === 'loading';
  const message = confirming
    ? 'The updated file is large (' + ((snapshot.size ?? 0) / 1048576).toFixed(1) + ' MB).'
    : busy ? (snapshot.status === 'checking' ? 'Checking for changes…'
        : snapshot.message || 'Refreshing ' + Math.round(snapshot.received / 1024) + ' KB…')
    : snapshot.error || snapshot.message || 'The remote file has changed.';
  const notice = (
    <div role="status" style={{
      position: 'absolute', top: 4, right: 8, maxWidth: '95%', zIndex: 20, display: 'flex',
      alignItems: 'center', gap: 6, padding: '3px 6px', borderRadius: 4, fontSize: 12,
      background: c.surface, color: c.textSecondary, border: '1px solid ' + c.border,
    }}>
      <span>{message}</span>
      <button type="button" style={{
        flexShrink: 0, cursor: 'pointer', font: 'inherit', color: c.accent, border: 0, background: 'transparent',
      }} onClick={() => {
        if (confirming) store.confirm(resourceKey);
        else if (busy) store.cancel(resourceKey, owner);
        else store.refresh(resourceKey);
      }}>{confirming ? 'Load anyway' : busy ? 'Cancel' : snapshot.error ? 'Retry' : 'Reload'}</button>
    </div>
  );
  if (!busy) return notice;
  return (
    <RefreshProgress key={JSON.stringify([owner, resourceKey])} checking={snapshot.status === 'checking'}>
      {notice}
    </RefreshProgress>
  );
}

export function PreviewResourceProvider({ store, tab, children }: {
  store: ResourceStore;
  tab: Pick<PreviewTab, 'id' | 'resourceKey'>;
  children: ReactNode;
}) {
  const { id, resourceKey } = tab;
  const binding = useMemo(() => ({ store, owner: id, resourceKey }), [store, id, resourceKey]);
  return (
    <PreviewResource.Provider value={binding}>
      <ResourceNotice binding={binding} />
      {children}
    </PreviewResource.Provider>
  );
}

export function OfficeOutputProvider({ binding, version, path, root, agentId, format, children }: {
  binding: Binding; version: number; path: string; root: string; agentId: string;
  format: 'csv' | 'pdf'; children: ReactNode;
}) {
  const { store, owner, resourceKey: parent } = binding;
  const resourceKey = JSON.stringify(['office', parent, version, path]);
  useEffect(() => {
    let current = true;
    let detach: (() => void) | undefined;
    queueMicrotask(() => {
      if (!current || store.get(parent).version !== version) return;
      detach = store.mountOutput({
        key: resourceKey, id: owner, parent, path, agentId, root, format, threshold: PREVIEW_SIZE_THRESHOLDS[format],
      });
    });
    return () => { current = false; detach?.(); };
  }, [store, resourceKey, owner, parent, path, agentId, root, format, version]);
  return (
    <PreviewResourceProvider store={store} tab={{ id: owner, resourceKey }}>
      {children}
    </PreviewResourceProvider>
  );
}
