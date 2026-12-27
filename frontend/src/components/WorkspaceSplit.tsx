import { useCallback, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { c } from '../theme';
import { keepAliveParkStyle } from './previewKeepAlive';

interface Props {
  splitRatio: number;
  onSplitRatioChange: (ratio: number) => void;
  /** When false, the list panel expands to full width (no preview column). */
  showPreview: boolean;
  /** Keep the stable viewer host for sandbox frames while the preview is collapsed. */
  parkPreview?: boolean;
  /** Focus Preview mode: park the left navigator off-flow so preview fills 100%. */
  listCollapsed?: boolean;
  list: ReactNode;
  preview: ReactNode;
  containerRef?: RefObject<HTMLDivElement | null>;
  style?: CSSProperties;
}

const MIN_RATIO = 0.2;
const MAX_RATIO = 0.8;
const MIN_LIST_PX = 220;
const MIN_PREVIEW_PX = 280;

function clampRatio(ratio: number, width = 0) {
  let min = MIN_RATIO;
  let max = MAX_RATIO;
  if (width >= MIN_LIST_PX + MIN_PREVIEW_PX) {
    min = Math.max(min, MIN_LIST_PX / width);
    max = Math.min(max, 1 - MIN_PREVIEW_PX / width);
  }
  return Math.max(min, Math.min(max, ratio));
}

/**
 * Shared list + draggable splitter + preview layout used by the unified file
 * workbench (Files, Explorer and Collections).
 * WorkspaceContent owns and persists the shared split ratio.
 *
 * Dragging updates the list pane flex-basis directly on the DOM node inside
 * requestAnimationFrame (zero React re-renders during drag) and commits the
 * final ratio once on release.
 */
export function WorkspaceSplit({
  splitRatio,
  onSplitRatioChange,
  showPreview,
  parkPreview = false,
  listCollapsed = false,
  list,
  preview,
  containerRef,
  style,
}: Props) {
  const internalRef = useRef<HTMLDivElement>(null);
  const listPanelRef = useRef<HTMLDivElement>(null);
  const container = containerRef ?? internalRef;
  const [splitterHover, setSplitterHover] = useState(false);
  const collapsed = showPreview && listCollapsed;

  const release = useRef<(() => void) | null>(null);
  useLayoutEffect(() => () => release.current?.(), [showPreview, collapsed]);

  const beginDrag = useCallback((initialClientX: number, pointerId?: number) => {
    release.current?.();
    const el = container.current;
    if (!el) return;
    const { cursor, userSelect } = document.body.style;
    const wasResizing = document.body.classList.contains('split-resizing');
    let rafId: number | null = null;
    let lastClientX = initialClientX;
    let moved = false;
    let liveRatio: number | null = null;

    const applyRatio = (clientX: number) => {
      const rect = el.getBoundingClientRect();
      if (!rect.width) return null;
      const ratio = clampRatio((clientX - rect.left) / rect.width, rect.width);
      liveRatio = ratio;
      if (listPanelRef.current) {
        listPanelRef.current.style.flex = `0 1 ${ratio * 100}%`;
      }
      return ratio;
    };

    const scheduleMove = (clientX: number) => {
      lastClientX = clientX;
      moved = true;
      if (rafId !== null) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        applyRatio(lastClientX);
      });
    };
    const onMouseMove = (ev: MouseEvent) => scheduleMove(ev.clientX);
    const onPointerMove = (ev: PointerEvent) => {
      if (pointerId != null && ev.pointerId !== pointerId) return;
      scheduleMove(ev.clientX);
    };
    const onPointerUp = (ev: PointerEvent) => {
      if (pointerId != null && ev.pointerId !== pointerId) return;
      finish(true);
    };
    const onPointerCancel = (ev: PointerEvent) => {
      if (pointerId != null && ev.pointerId !== pointerId) return;
      finish(true);
    };
    const onMouseUp = () => finish(true);
    const onBlur = () => finish(true);
    const onAbort = () => finish(false);

    const finish = (commit: boolean) => {
      if (release.current !== onAbort) return;
      release.current = null;
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('pointercancel', onPointerCancel);
      document.removeEventListener('pointermove', onPointerMove);
      document.removeEventListener('pointerup', onPointerUp);
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (!wasResizing) document.body.classList.remove('split-resizing');
      document.body.style.cursor = cursor;
      document.body.style.userSelect = userSelect;
      if (commit && moved) {
        const finalRatio = applyRatio(lastClientX) ?? liveRatio;
        if (finalRatio !== null) onSplitRatioChange(finalRatio);
      }
    };
    release.current = onAbort;
    window.addEventListener('blur', onBlur);
    document.addEventListener('pointercancel', onPointerCancel);
    document.body.classList.add('split-resizing');
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    if (pointerId != null) {
      document.addEventListener('pointermove', onPointerMove);
      document.addEventListener('pointerup', onPointerUp);
    } else {
      document.addEventListener('mousemove', onMouseMove);
      document.addEventListener('mouseup', onMouseUp);
    }
  }, [container, onSplitRatioChange]);

  const startSplitDrag = useCallback((e: React.MouseEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    beginDrag(e.clientX);
  }, [beginDrag]);

  const startTouchSplitDrag = useCallback((e: React.PointerEvent) => {
    if (e.pointerType === 'mouse') return;
    e.preventDefault();
    beginDrag(e.clientX, e.pointerId);
  }, [beginDrag]);

  const resetSplit = useCallback(() => {
    onSplitRatioChange(0.5);
  }, [onSplitRatioChange]);

  return (
    <div ref={container as RefObject<HTMLDivElement>} style={{ ...styles.root, ...style }}>
      <div
        ref={listPanelRef}
        style={
          collapsed
            ? styles.listPanelCollapsed
            : {
              ...styles.listPanel,
              flex: showPreview ? `0 1 ${splitRatio * 100}%` : '1',
              ...(showPreview
                ? {
                  minWidth: `min(${MIN_LIST_PX}px, 45%)`,
                  maxWidth: `calc(100% - min(${MIN_PREVIEW_PX}px, 50%) - 4px)`,
                }
                : {}),
            }
        }
        inert={collapsed || undefined}
        aria-hidden={collapsed || undefined}
      >
        {list}
      </div>
      {showPreview && !collapsed && (
        <div
          key="splitter"
          onMouseDown={startSplitDrag}
          onPointerDown={startTouchSplitDrag}
          onDoubleClick={resetSplit}
          onPointerEnter={(e) => { if (e.pointerType === 'mouse') setSplitterHover(true); }}
          onPointerLeave={(e) => { if (e.pointerType === 'mouse') setSplitterHover(false); }}
          style={{ ...styles.splitter, ...(splitterHover ? styles.splitterHover : {}) }}
          title="Drag to resize"
        />
      )}
      {(showPreview || parkPreview) && (
        <div
          key="preview"
          inert={!showPreview || undefined}
          aria-hidden={!showPreview || undefined}
          style={showPreview ? styles.previewPanel : keepAliveParkStyle}
        >
          {preview}
        </div>
      )}
    </div>
  );
}

const styles: Record<string, CSSProperties> = {
  root: {
    display: 'flex', flex: 1, overflow: 'hidden', position: 'relative', minWidth: 0, minHeight: 0,
  },
  listPanel: {
    minWidth: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden', position: 'relative',
  },
  listPanelCollapsed: {
    position: 'absolute', top: 0, left: 0, right: 0, bottom: 0,
    visibility: 'hidden', opacity: 0, pointerEvents: 'none',
    display: 'flex', flexDirection: 'column', overflow: 'hidden',
    contain: 'strict',
  },
  splitter: {
    width: 4, cursor: 'col-resize', background: c.border,
    flexShrink: 0, transition: 'background 0.15s',
    touchAction: 'none',
  },
  splitterHover: {
    background: c.accent,
  },
  previewPanel: {
    flex: 1, minWidth: `min(${MIN_PREVIEW_PX}px, 50%)`, minHeight: 0,
    display: 'flex', flexDirection: 'column', overflow: 'hidden',
  },
};
