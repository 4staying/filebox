import { memo, useCallback, useLayoutEffect, useState, type CSSProperties } from 'react';
import type { PreviewControls, PreviewGroup, PreviewTab } from '../state/previewTabs';
import { ReadingScope } from '../state/preview/reading';
import { PreviewResourceProvider } from './previewResources';
import { keepAliveParkStyle, MAX_DOM_PARKED, selectDomParkTabIds } from './previewKeepAlive';
import { PreviewPane } from './PreviewPane';
import { PreviewErrorBoundary } from './PreviewErrorBoundary';

interface Props {
  preview: PreviewControls;
  panes: PreviewGroup[];
  leftWidth: string;
  officeCapable: boolean;
}

const Body = memo(function Body({ tab, officeCapable, reading, resources, navigated }: {
  tab: PreviewTab;
  officeCapable: boolean;
} & Pick<PreviewControls, 'reading' | 'resources' | 'navigated'>) {
  const done = useCallback((seq: number) => navigated(tab.id, seq), [tab.id, navigated]);
  return (
    <PreviewErrorBoundary>
      <ReadingScope store={reading} id={tab.id}>
        <PreviewResourceProvider store={resources} tab={tab}>
          <PreviewPane
            agentId={tab.agentId}
            root={tab.root}
            path={tab.path}
            entryType={tab.entry.entry_type}
            denied={tab.entry.denied}
            officeCapable={officeCapable}
            navigation={tab.navigation}
            onNavigate={done}
          />
        </PreviewResourceProvider>
      </ReadingScope>
    </PreviewErrorBoundary>
  );
});

const slot: CSSProperties = {
  position: 'absolute', top: 0, bottom: 0, display: 'flex', flexDirection: 'column',
  overflow: 'hidden', minWidth: 0, minHeight: 0,
};

// Keep siblings in creation order, even when their pane or strip order changes.
// Reordering actual DOM nodes can cause the browser to reload an iframe.
export function PreviewHost({ preview, panes, leftWidth, officeCapable }: Props) {
  const { present, visible, narrow, resources, reading, navigated } = preview;
  const active = visible ? panes.map(p => p.selectedTabId) : [];
  const tabs = preview.panes.flatMap(p => p.tabs);
  const [recent, setRecent] = useState<string[]>([]);
  const parked = selectDomParkTabIds(tabs, active, recent, narrow ? 1 : MAX_DOM_PARKED);
  // A pane swap changes physical order. Keep the focused reader most recent
  // so hiding both panes at once retains the viewer the user last touched.
  const focused = panes.find(p => p.id === preview.focusedPaneId)?.selectedTabId;
  const mounted = [...recent.filter(id => parked.includes(id)), ...active.filter(id => id !== focused)];
  if (visible && focused) mounted.push(focused);
  if (mounted.length !== recent.length || mounted.some((id, i) => id !== recent[i])) setRecent(mounted);
  useLayoutEffect(() => {
    present(visible ? panes.map(p => p.selectedTabId) : [], officeCapable);
  }, [present, visible, panes, narrow, officeCapable]);
  return (
    <div data-preview-host style={{ flex: 1, position: 'relative', overflow: 'hidden', minHeight: 0, minWidth: 0 }}>
      {tabs.filter(tab => mounted.includes(tab.id)).sort((a, b) => a.id.localeCompare(b.id)).map(tab => {
        const index = active.indexOf(tab.id);
        const pane = panes[index];
        const focus = () => { if (pane) preview.focus(pane.id); };
        // A parked right-hand PDF or iframe must keep the same measured width.
        const right = panes.length === 2 && panes[1].tabs.includes(tab);
        const width = panes.length === 1 ? '100%' : right ? `calc(100% - ${leftWidth})` : leftWidth;
        return (
          <div
            key={tab.id}
            data-preview-pane={pane?.id}
            data-preview-body={tab.id}
            onPointerDownCapture={focus}
            onFocusCapture={focus}
            inert={!pane || undefined}
            aria-hidden={!pane || undefined}
            style={pane
              ? { ...slot, width, left: right ? leftWidth : 0 }
              : { ...keepAliveParkStyle, width }}
          >
            <Body tab={tab} officeCapable={officeCapable} reading={reading} resources={resources} navigated={navigated} />
          </div>
        );
      })}
    </div>
  );
}
