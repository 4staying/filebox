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

it('updates list flex-basis directly during drag and commits splitRatio once on release', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { frames.push(cb); return frames.length; });
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  const host = document.createElement('div');
  const root = createRoot(host);
  const onChange = vi.fn();
  try {
    act(() => root.render(
      <WorkspaceSplit splitRatio={0.5} onSplitRatioChange={onChange} showPreview
        list={<div id="list" />} preview={<div id="preview" />} />,
    ));
    const rootEl = host.firstElementChild as HTMLDivElement;
    vi.spyOn(rootEl, 'getBoundingClientRect').mockReturnValue({
      left: 0, width: 1000, top: 0, right: 1000, bottom: 500, height: 500, x: 0, y: 0, toJSON: () => ({}),
    });
    const listPanel = host.querySelector('#list')!.parentElement as HTMLDivElement;
    const handle = host.querySelector('[title="Drag to resize"]')!;

    act(() => { handle.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 500 })); });
    act(() => { document.dispatchEvent(new MouseEvent('mousemove', { clientX: 350 })); });
    frames.shift()?.(16);
    // Live DOM update happened, zero React commits so far.
    expect(listPanel.style.flex).toBe('0 1 35%');
    expect(onChange).not.toHaveBeenCalled();

    // Dragging past the preview pixel floor clamps cleanly (1000px container → max 720px list).
    act(() => { document.dispatchEvent(new MouseEvent('mousemove', { clientX: 950 })); });
    frames.shift()?.(32);
    expect(listPanel.style.flex).toBe('0 1 72%');

    // Release commits once at the clamped ratio.
    act(() => { document.dispatchEvent(new MouseEvent('mouseup', { clientX: 950 })); });
    expect(onChange).toHaveBeenCalledExactlyOnceWith(0.72);

    // Double-click snaps back to 50/50.
    act(() => { handle.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
    expect(onChange).toHaveBeenLastCalledWith(0.5);
  } finally {
    act(() => root.unmount());
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it('preserves list and preview DOM nodes when toggling listCollapsed', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    act(() => root.render(
      <WorkspaceSplit splitRatio={0.5} onSplitRatioChange={vi.fn()} showPreview listCollapsed={false}
        list={<div id="list" />} preview={<div id="preview" />} />,
    ));
    const listNode = host.querySelector('#list');
    const previewNode = host.querySelector('#preview');
    expect(host.querySelector('[title="Drag to resize"]')).toBeTruthy();

    act(() => root.render(
      <WorkspaceSplit splitRatio={0.5} onSplitRatioChange={vi.fn()} showPreview listCollapsed
        list={<div id="list" />} preview={<div id="preview" />} />,
    ));
    expect(host.querySelector('#list')).toBe(listNode);
    expect(host.querySelector('#preview')).toBe(previewNode);
    expect(host.querySelector('[title="Drag to resize"]')).toBeNull();
    expect(listNode?.closest('[inert]')).toBeTruthy();
    expect(previewNode?.closest('[inert]')).toBeNull();
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
