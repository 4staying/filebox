import { useCallback, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { c } from '../theme';

interface Props {
  splitRatio: number;
  onSplitRatioChange: (ratio: number) => void;
  /** When false, the list panel expands to full width (no preview column). */
  showPreview: boolean;
  list: ReactNode;
  preview: ReactNode;
  containerRef?: RefObject<HTMLDivElement | null>;
  style?: CSSProperties;
}

/**
 * Shared list + draggable splitter + preview layout used by Files, Explorer and Collections.
 * WorkspaceContent owns and persists the shared split ratio.
 */
export function WorkspaceSplit({
  splitRatio,
  onSplitRatioChange,
  showPreview,
  list,
  preview,
  containerRef,
  style,
}: Props) {
  const internalRef = useRef<HTMLDivElement>(null);
  const container = containerRef ?? internalRef;
  const [splitterHover, setSplitterHover] = useState(false);

  const release = useRef<(() => void) | null>(null);
  useLayoutEffect(() => () => release.current?.(), [showPreview]);

  const beginDrag = useCallback((initialClientX: number, pointerId?: number) => {
    release.current?.();
    const el = container.current;
    if (!el) return;
    const { cursor, userSelect } = document.body.style;
    const wasResizing = document.body.classList.contains('split-resizing');
    let rafId: number | null = null;
    let lastClientX = initialClientX;
    const scheduleMove = (clientX: number) => {
      lastClientX = clientX;
      if (rafId !== null) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        const rect = el.getBoundingClientRect();
        if (!rect.width) return;
        const ratio = (lastClientX - rect.left) / rect.width;
        onSplitRatioChange(Math.max(0.2, Math.min(0.8, ratio)));
      });
    };
    const onMouseMove = (ev: MouseEvent) => scheduleMove(ev.clientX);
    const onPointerMove = (ev: PointerEvent) => {
      if (pointerId != null && ev.pointerId !== pointerId) return;
      scheduleMove(ev.clientX);
    };
    const onPointerUp = (ev: PointerEvent) => {
      if (pointerId != null && ev.pointerId !== pointerId) return;
      onUp();
    };
    const onPointerCancel = (ev: PointerEvent) => {
      if (pointerId != null && ev.pointerId !== pointerId) return;
      onUp();
    };
    const onUp = () => {
      if (release.current !== onUp) return;
      release.current = null;
      window.removeEventListener('blur', onUp);
      document.removeEventListener('pointercancel', onPointerCancel);
      document.removeEventListener('pointermove', onPointerMove);
      document.removeEventListener('pointerup', onPointerUp);
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onUp);
      if (rafId !== null) cancelAnimationFrame(rafId);
      if (!wasResizing) document.body.classList.remove('split-resizing');
      document.body.style.cursor = cursor;
      document.body.style.userSelect = userSelect;
    };
    release.current = onUp;
    window.addEventListener('blur', onUp);
    document.addEventListener('pointercancel', onPointerCancel);
    document.body.classList.add('split-resizing');
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    if (pointerId != null) {
      document.addEventListener('pointermove', onPointerMove);
      document.addEventListener('pointerup', onPointerUp);
    } else {
      document.addEventListener('mousemove', onMouseMove);
      document.addEventListener('mouseup', onUp);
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

  return (
    <div ref={container as RefObject<HTMLDivElement>} style={{ ...styles.root, ...style }}>
      <div
        style={{
          ...styles.listPanel,
          flex: showPreview ? `0 0 ${splitRatio * 100}%` : '1',
        }}
      >
        {list}
      </div>
      {showPreview && (
        <>
          <div
            onMouseDown={startSplitDrag}
            onPointerDown={startTouchSplitDrag}
            onPointerEnter={(e) => { if (e.pointerType === 'mouse') setSplitterHover(true); }}
            onPointerLeave={(e) => { if (e.pointerType === 'mouse') setSplitterHover(false); }}
            style={{ ...styles.splitter, ...(splitterHover ? styles.splitterHover : {}) }}
            title="Drag to resize"
          />
          <div style={styles.previewPanel}>
            {preview}
          </div>
        </>
      )}
    </div>
  );
}

const styles: Record<string, CSSProperties> = {
  root: {
    display: 'flex', flex: 1, overflow: 'hidden', position: 'relative', minWidth: 0, minHeight: 0,
  },
  listPanel: {
    minWidth: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden',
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
    flex: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden',
  },
};
