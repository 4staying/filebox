import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { WorkspaceSplit } from './WorkspaceSplit';

it.each(['unmount', 'hide', 'blur', 'pointercancel', 'mouseup'])(
  'releases drag listeners, pending paint and global styles on %s', reason => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const schedule = vi.fn(() => 42);
    const cancel = vi.fn();
    vi.stubGlobal('requestAnimationFrame', schedule);
    vi.stubGlobal('cancelAnimationFrame', cancel);
    const host = document.createElement('div');
    const root = createRoot(host);
    const show = (visible: boolean) => act(() => root.render(
      <WorkspaceSplit splitRatio={0.5} onSplitRatioChange={vi.fn()} showPreview={visible}
        list={<div />} preview={<div />} />,
    ));
    const { userSelect, cursor } = document.body.style;
    try {
      document.body.style.userSelect = 'text';
      document.body.style.cursor = 'help';
      show(true);
      const handle = host.querySelector('[title="Drag to resize"]')!;
      act(() => { handle.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); });
      document.dispatchEvent(new MouseEvent('mousemove'));
      expect(document.body.style.userSelect).toBe('none');
      expect(document.body.classList.contains('split-resizing')).toBe(true);
      if (reason === 'unmount') act(() => root.render(null));
      else if (reason === 'hide') show(false);
      else if (reason === 'blur') window.dispatchEvent(new Event('blur'));
      else document.dispatchEvent(new Event(reason));
      document.dispatchEvent(new MouseEvent('mousemove'));
      document.dispatchEvent(new MouseEvent('mouseup'));
      expect(schedule).toHaveBeenCalledTimes(1);
      expect(cancel).toHaveBeenCalledExactlyOnceWith(42);
      expect(document.body.classList.contains('split-resizing')).toBe(false);
      expect(document.body.style.userSelect).toBe('text');
      expect(document.body.style.cursor).toBe('help');
    } finally {
      act(() => root.unmount());
      document.body.style.userSelect = userSelect;
      document.body.style.cursor = cursor;
      vi.unstubAllGlobals();
    }
  },
);
