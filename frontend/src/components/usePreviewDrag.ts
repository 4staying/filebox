import { useLayoutEffect, useRef, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import type { PreviewControls } from '../state/previewTabs';
import { c } from '../theme';
import { dragCard } from './previewDragCard';
import { previewRatio } from './previewLayout';
import { shieldFrames } from './previewDragFrames';
import { tabOrder } from './previewTabOrder';

type Order = ReturnType<typeof tabOrder>;
type Region = { left: number; top: number; width: number; height: number };
type Drop =
  | { kind: 'order'; paneId: string; index: number; dx: number }
  | { kind: 'insert'; paneId: string; index: number; region: Region }
  | { kind: 'split'; side: 'left' | 'right'; region: Region }
  | { kind: 'swap' | 'move'; paneId: string; region: Region };

function scrollStrip(strip: HTMLElement, bar: DOMRect, x: number, schedule: () => void) {
  if (strip.scrollWidth <= strip.clientWidth) return;
  const edge = Math.min(36, bar.width / 4);
  const delta = Math.max(0, x - bar.right + edge) - Math.max(0, bar.left + edge - x);
  if (!delta) return;
  const before = strip.scrollLeft;
  strip.scrollLeft += Math.sign(delta) * Math.ceil(Math.abs(delta) * .45);
  if (strip.scrollLeft !== before) schedule();
}

// The drag preview and the commit use the same resolved command. Include
// the outer frame in the drop zone so a small overshoot still lands inside.
function dropAt(panel: HTMLElement, rect: DOMRect, x: number, y: number,
  sourcePaneId: string, onlyTab: boolean, canCreate: boolean, order: Order,
  schedule?: () => void): Drop | null {
  const tolerance = 36;
  if (x < rect.left - tolerance || x > rect.right + tolerance ||
      y < rect.top - tolerance || y > rect.bottom + tolerance) return null;
  x = Math.max(rect.left, Math.min(rect.right - 1, x));
  const headers = panel.querySelectorAll<HTMLElement>('[data-preview-header]');
  for (const header of headers) {
    const bounds = header.getBoundingClientRect();
    if (x < bounds.left || x >= bounds.right) continue;
    const paneId = header.dataset.previewHeader!;
    const strip = header.querySelector<HTMLElement>('[role="tablist"]');
    const bar = strip?.getBoundingClientRect();
    const same = paneId === sourcePaneId;
    const region = {
      left: bounds.left - rect.left, width: bounds.width,
      top: bounds.bottom - rect.top, height: rect.bottom - bounds.bottom,
    };
    // A horizontal drag can dip into the toolbar. Only entry into the
    // document area splits the workspace.
    if (strip && bar && y < bounds.bottom) {
      if (schedule && x < bar.right) scrollStrip(strip, bar, x, schedule);
      if (order && order.strip === strip) {
        return { kind: 'order', paneId, ...order.project(x, bar) };
      }
      if (same) return null;
      const chips = Array.from(strip.children);
      // In a two-document comparison the opposite title, like its body,
      // swaps sides. The free strip space still accepts explicit insertion.
      if (onlyTab && chips.length === 1 && x < chips[0].getBoundingClientRect().right) {
        return { kind: 'swap', paneId, region };
      }
      let index = chips.length;
      if (x < bar.right) {
        const before = chips.findIndex(chip => {
          const box = chip.getBoundingClientRect();
          return x < box.left + box.width / 2;
        });
        if (before !== -1) index = before;
      }
      const edge = chips[index]?.getBoundingClientRect().left ?? chips.at(-1)?.getBoundingClientRect().right ?? bar.left;
      return { kind: 'insert', paneId, index, region: {
        left: Math.max(bar.left, Math.min(bar.right - 3, edge - 1)) - rect.left,
        top: bar.top - rect.top, width: 3, height: bar.height,
      } };
    }
    if (headers.length === 1 && canCreate && y >= bounds.bottom) {
      const right = x >= rect.left + rect.width / 2;
      return { kind: 'split', side: right ? 'right' : 'left', region: {
        ...region, left: right ? rect.width / 2 : 0, width: rect.width / 2,
      } };
    }
    if (!same && headers.length === 2) return { kind: onlyTab ? 'swap' : 'move', paneId, region };
    return null;
  }
  return null;
}

// A drag must not also activate its source button. Escape may arrive well
// before the release, so expire this guard at the next press, not next tick.
function guardClick(origin: HTMLElement) {
  const life = new AbortController();
  const clear = () => life.abort();
  const options = { capture: true, signal: life.signal, once: true };
  window.addEventListener('pointerdown', clear, options);
  window.addEventListener('click', event => {
    clear();
    if (event.detail && event.target instanceof Node && origin.contains(event.target)) {
      event.preventDefault();
      event.stopPropagation();
    }
  }, options);
  const timer = window.setTimeout(clear, 2000);
  life.signal.addEventListener('abort', () => window.clearTimeout(timer), { once: true });
}

// Only the provisional chip order, drop region and divider move during a
// gesture. The workspace receives one command when the gesture ends.
export function usePreviewDrag(
  panel: RefObject<HTMLDivElement | null>,
  preview: PreviewControls,
  previewResize?: (ratio: number | null) => void,
) {
  const shield = useRef<HTMLDivElement>(null);
  const guide = useRef<HTMLDivElement>(null);
  const cancel = useRef<(() => void) | null>(null);
  const topology = JSON.stringify(preview.panes.map(p => [p.id, ...p.tabs.map(t => t.id)]));
  useLayoutEffect(() => () => cancel.current?.(), [topology, preview.canSplit, preview.visible]);

  function start(e: ReactPointerEvent<HTMLElement>, source?: string) {
    if (e.button !== 0 || e.isPrimary === false || (source && e.pointerType === 'touch')) return;
    const host = panel.current;
    const line = guide.current;
    const cover = shield.current;
    if (!host || !line || !cover) return;
    cancel.current?.();
    const { currentTarget, pointerId, clientX, clientY } = e;
    // Capture on the actual button so a click still selects or closes. The
    // surrounding chip owns drag initiation, including its empty margins.
    const target = (e.target as Element).closest('button') ?? currentTarget;
    const canCreate = preview.canSplit && host.querySelectorAll('[data-preview-header]').length === 1;
    const original = preview.panes.find(p => p.tabs.some(t => t.id === source));
    if (source && !original) return;
    const restoreFrames = shieldFrames(host);
    const tab = original?.tabs.find(t => t.id === source);
    let order: Order;
    const life = new AbortController();
    const options = { capture: true, signal: life.signal };
    let x = clientX;
    let y = clientY;
    let extent = 0;
    let frame = 0;
    let ghost: HTMLElement | undefined;
    let painted: { x: number; y: number; drop: Drop | null } | undefined;
    const moved = (nextX: number, nextY: number) => {
      extent = Math.max(extent, Math.hypot(nextX - clientX, nextY - clientY));
      return extent >= (source ? 3 : 1);
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(paint); };
    const resolve = (rect: DOMRect, px: number, py: number, scroll = false) => {
      if (!original) return null;
      // Keep normal tab activation free of per-tab layout measurements.
      order ??= tabOrder(currentTarget, clientX);
      return dropAt(host, rect, px, py, original.id, original.tabs.length === 1, canCreate,
        order, scroll ? schedule : undefined);
    };

    const paint = () => {
      frame = 0;
      const rect = host.getBoundingClientRect();
      if (!source) {
        previewResize?.(previewRatio((x - rect.left) / rect.width, rect.width));
        return;
      }
      const drop = resolve(rect, x, y, true);
      painted = { x, y, drop };
      order?.show(drop?.kind === 'order' ? drop : undefined);
      if (drop?.kind === 'order') {
        ghost?.remove();
        line.style.opacity = '0';
        return;
      }
      ghost ??= dragCard(host, source, tab?.title ?? target.textContent ?? '');
      if (!ghost.isConnected) host.append(ghost);
      const left = Math.max(3, Math.min(x - rect.left - ghost.offsetWidth / 2, rect.width - ghost.offsetWidth - 3));
      const top = Math.max(3, Math.min(y - rect.top + 12, rect.height - ghost.offsetHeight - 3));
      ghost.style.transform = `translate3d(${left}px,${top}px,0)`;
      if (!drop) {
        line.style.opacity = '0';
        return;
      }
      const area = drop.region;
      const zone = drop.kind !== 'insert';
      Object.assign(line.style, {
        left: area.left + 'px', top: area.top + 'px', width: area.width + 'px', height: area.height + 'px',
        background: zone ? c.accent + '14' : c.textMuted, opacity: '1',
      });
    };

    const finish = (position?: { clientX: number; clientY: number }) => {
      if (cancel.current !== abort) return;
      cancel.current = null;
      life.abort();
      if (frame) cancelAnimationFrame(frame);
      const px = position?.clientX ?? x;
      const py = position?.clientY ?? y;
      const dragged = moved(px, py);
      const rect = host.getBoundingClientRect();
      // Reuse the painted target on a steady release. If the browser
      // coalesced the final move, resolve its new coordinates synchronously.
      const drop = position && dragged && source
        ? painted?.drop && painted.drop.kind !== 'order' && Math.hypot(px - painted.x, py - painted.y) < 5
          ? painted.drop : resolve(rect, px, py)
        : null;
      order?.clear();
      ghost?.remove();
      line.style.opacity = '0';
      cover.style.pointerEvents = 'none';
      restoreFrames();
      if (target.hasPointerCapture?.(pointerId)) target.releasePointerCapture(pointerId);
      if (!source) {
        previewResize?.(null);
        if (position && dragged) preview.setRatio(previewRatio((px - rect.left) / rect.width, rect.width));
        return;
      }
      if (!dragged) return;
      if (position && extent <= 6) {
        const b = target.getBoundingClientRect();
        if (px >= b.left && px <= b.right && py >= b.top && py <= b.bottom) return;
      }
      guardClick(currentTarget);
      if (!drop) return;
      switch (drop.kind) {
        case 'split': preview.split(source, drop.side); break;
        case 'swap': preview.swapPanes(source); break;
        case 'move': preview.move(source, drop.paneId); break;
        case 'insert':
        case 'order':
          if (drop.paneId !== original?.id || original.tabs[drop.index]?.id !== source) {
            preview.move(source, drop.paneId, drop.index);
          }
      }
    };
    const abort = () => finish();
    cancel.current = abort;
    target.setPointerCapture(pointerId);
    if (!source || host.querySelector('iframe')) {
      cover.style.top = source ? (host.querySelector<HTMLElement>('[data-preview-host]')?.offsetTop ?? 0) + 'px' : '0px';
      cover.style.cursor = source ? 'grabbing' : 'col-resize';
      cover.style.pointerEvents = 'auto';
    }
    // Keep listening above the capture owner. Losing element capture is
    // not a cancellation, and a mouse release can outlive pointer capture.
    window.addEventListener('pointermove', event => {
      if (event.pointerId !== pointerId) return;
      if (event.pointerType === 'mouse' && !(event.buttons & 1)) {
        finish({ clientX: x, clientY: y });
        return;
      }
      x = event.clientX;
      y = event.clientY;
      if (!moved(x, y)) return;
      if (source) {
        cover.style.top = '0px';
        cover.style.cursor = 'grabbing';
        cover.style.pointerEvents = 'auto';
        if (!painted && !frame) return paint();
      }
      schedule();
    }, options);
    window.addEventListener('pointerup', event => {
      if (event.pointerId === pointerId) finish(event);
    }, options);
    if (e.pointerType === 'mouse') {
      window.addEventListener('mouseup', event => { if (event.button === 0) finish(event); }, options);
    }
    window.addEventListener('pointercancel', event => {
      if (event.pointerId === pointerId) abort();
    }, options);
    window.addEventListener('blur', abort, { signal: life.signal });
    window.addEventListener('resize', () => { if (moved(x, y)) schedule(); }, { signal: life.signal });
    window.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      abort();
    }, options);
  }
  return { guide, shield, start };
}
