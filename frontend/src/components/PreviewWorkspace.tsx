import { memo, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { AgentInfo } from '../api/client';
import type { PreviewControls } from '../state/previewTabs';
import { c } from '../theme';
import { PreviewHost } from './PreviewHost';
import { MIN_PREVIEW_WIDTH, previewRatio, previewSuffixes } from './previewLayout';
import { PreviewPaneHeader, type HeaderActions } from './PreviewPaneHeader';
import { usePreviewDrag } from './usePreviewDrag';

interface Props extends HeaderActions {
  agent: Pick<AgentInfo, 'id' | 'roots' | 'capabilities'>;
  previewTabs: PreviewControls;
  mobile: boolean;
}

// The headers can be added/removed freely. All viewers share one host whose
// parent and position in the tree are stable across split, move and resize.
export const PreviewWorkspace = memo(function PreviewWorkspace({
  agent, previewTabs: preview, mobile, onToggleExpand, ...actions
}: Props) {
  const panel = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [hovered, setHovered] = useState(false);

  useLayoutEffect(() => {
    const el = panel.current!;
    const measure = () => setWidth(el.clientWidth);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const { panes, focusedPaneId } = preview;
  const canSplit = preview.visible && !mobile && preview.splitEnabled && width >= MIN_PREVIEW_WIDTH * 2;

  const visiblePanes = useMemo(() => canSplit ? panes : panes.filter(p => p.id === focusedPaneId),
    [canSplit, panes, focusedPaneId]);
  const split = visiblePanes.length === 2;
  const ratio = split ? previewRatio(preview.ratio, width) : 1;
  const tabs = useMemo(() => panes.flatMap(p => p.tabs), [panes]);
  const suffixes = useMemo(() => previewSuffixes(tabs), [tabs]);

  // One CSS variable drives headers, viewer bounds and the handle during
  // a drag. Only the final ratio is committed to the workspace.
  const previewResize = (value: number | null) => {
    if (value === null) panel.current?.style.removeProperty('--preview-drag');
    else panel.current?.style.setProperty('--preview-drag', value * 100 + '%');
  };

  function showSplit(id: string) {
    const pane = panes.find(p => p.tabs.some(t => t.id === id));
    if (!pane || mobile) return;
    if (panes.length === 2) {
      if (pane.selectedTabId !== id) preview.activate(id);
      preview.setSplitEnabled(true);
    } else {
      preview.split(id, 'right');
    }
  }

  const { guide, shield, start } = usePreviewDrag(panel, preview, previewResize);
  const left = `var(--preview-drag, ${ratio * 100}%)`;

  function resize(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    const delta = event.shiftKey ? .01 : .05;
    let next: number;
    switch (event.key) {
      case 'ArrowLeft': next = ratio - delta; break;
      case 'ArrowRight': next = ratio + delta; break;
      case 'Home': next = 0; break;
      case 'End': next = 1; break;
      case 'Enter': next = .5; break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
    preview.setRatio(previewRatio(next, width));
  }

  return (
    <div ref={panel} data-preview-workspace style={styles.panel}>
      <div style={{ display: 'grid', gridTemplateColumns: split ? `${left} minmax(0, 1fr)` : '100%' }}>
        {preview.visible && visiblePanes.map((pane, i) => (
          <PreviewPaneHeader
            {...actions}
            onToggleExpand={mobile ? undefined : onToggleExpand}
            key={pane.id}
            pane={pane}
            roots={agent.roots}
            preview={preview}
            width={width * (i === 0 ? ratio : 1 - ratio)}
            total={tabs.length}
            split={split}
            showSplit={mobile ? undefined : showSplit}
            suffixes={suffixes}
            startDrag={start}
          />
        ))}
      </div>
      <PreviewHost
        preview={preview}
        panes={visiblePanes}
        leftWidth={left}
        officeCapable={!!agent.capabilities?.office_pdf_preview}
      />
      {split && (
        <div
          role="separator"
          aria-label="Resize preview panes"
          aria-orientation="vertical"
          aria-valuemin={Math.round(previewRatio(0, width) * 100)}
          aria-valuemax={Math.round(previewRatio(1, width) * 100)}
          aria-valuenow={Math.round(ratio * 100)}
          tabIndex={0}
          title="Resize preview panes. Double-click to reset."
          onKeyDown={resize}
          onDoubleClick={() => preview.setRatio(.5)}
          onPointerDown={e => start(e)}
          onPointerEnter={() => setHovered(true)}
          onPointerLeave={() => setHovered(false)}
          style={{ ...styles.splitter, left: `calc(${left} - 2px)`, background: hovered ? c.accent : c.border }}
        />
      )}
      <div ref={shield} aria-hidden="true" style={styles.shield} />
      <div ref={guide} aria-hidden="true" style={styles.guide} />
    </div>
  );
});

const styles: Record<string, React.CSSProperties> = {
  panel: {
    position: 'relative', display: 'flex', flexDirection: 'column', overflow: 'hidden',
    flex: 1, minWidth: 0, minHeight: 0,
  },
  splitter: {
    position: 'absolute', width: 4, top: 0, bottom: 0, zIndex: 3, cursor: 'col-resize',
    touchAction: 'none', userSelect: 'none', outlineOffset: -1,
  },
  shield: { position: 'absolute', inset: 0, zIndex: 4, pointerEvents: 'none' },
  guide: { position: 'absolute', zIndex: 4, opacity: 0, pointerEvents: 'none' },
};
