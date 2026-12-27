import { shadow } from '../theme';

interface Slot { left: number; right: number }
interface Motion { index: number; dx: number }

// Frozen strip coordinates include scroll but never the transforms we draw.
// Compare the moving edge with each neighbour's centre, independent of where
// on the title (or either button) the pointer was pressed.
export function projectTab(slots: Slot[], from: number, start: number, x: number, previous = from): Motion {
  const origin = slots[from];
  const dx = Math.max(slots[0].left - origin.left,
    Math.min(x - start, slots[slots.length - 1].right - origin.right));
  const step = Math.sign(dx);
  let index = from;
  // Even a grip right on a seam has room for normal click jitter.
  if (Math.abs(dx) < 8) return { index, dx };
  const edge = (step > 0 ? origin.right : origin.left) + dx;
  for (let i = from + step; slots[i]; i += step) {
    const { left, right } = slots[i];
    const entered = step > 0 ? x - left : right - x;
    const overlap = (edge - (left + right) / 2) * step;
    if (i === from + step) {
      // Accept a short, deliberate pull even on a wide title. A small
      // reversal must not toggle the neighbour back and forth.
      const pull = (previous - from) * step > 0 ? 8 : Math.min(32, (origin.right - origin.left) * .2);
      if (entered < 0 && Math.abs(dx) < pull && overlap < 0) break;
    } else {
      // A grip near the back edge can put the front a full tab ahead
      // of the pointer. Leave a small landing area at each seam.
      const returning = (previous - i) * step >= 0;
      const covered = step > 0 ? edge >= right : edge <= left;
      if (overlap < (returning ? -5 : 0) || (!covered && entered < (returning ? 0 : 10))) break;
    }
    index = i;
  }
  return { index, dx };
}

export function tabOrder(source: HTMLElement, grabX: number) {
  const strip = source.parentElement;
  if (!strip || !source.hasAttribute('data-preview-tab') || strip.getAttribute('role') !== 'tablist') return;
  const chips = Array.from(strip.children) as HTMLElement[];
  const from = chips.indexOf(source);
  const offset = strip.getBoundingClientRect().left - strip.scrollLeft;
  const slots = chips.map(chip => {
    const rect = chip.getBoundingClientRect();
    return { left: rect.left - offset, right: rect.right - offset };
  });
  const width = slots[from].right - slots[from].left;
  const resting = source.style.boxShadow;
  const slide = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ? '' : 'transform 160ms cubic-bezier(.22, 1, .36, 1)';
  let shown: number | undefined;

  const project = (clientX: number, bar: DOMRect) =>
    projectTab(slots, from, grabX - offset, clientX - bar.left + strip.scrollLeft,
      shown === -1 ? from : shown);

  function show(motion?: Motion) {
    // The actual tab stays under the grip with no easing. Detaching it
    // closes its slot without unmounting the pointer capture owner.
    source.style.transform = motion ? `translate3d(${motion.dx}px, 0, 0)` : '';
    const index = motion?.index ?? -1;
    if (shown === index) return;
    source.style.opacity = motion ? '' : '0';
    source.style.zIndex = '1';
    source.style.boxShadow = resting ? resting + ', ' + shadow.sm : shadow.sm;
    if (motion) source.dataset.previewDrag = '';
    else delete source.dataset.previewDrag;
    chips.forEach((chip, i) => {
      if (i === from) return;
      const closeGap = i > from && (index < 0 || i <= index);
      const openGap = i < from && index >= 0 && i >= index;
      const dx = closeGap ? -width : openGap ? width : 0;
      chip.style.transition = slide;
      chip.style.transform = dx ? `translate3d(${dx}px, 0, 0)` : '';
    });
    shown = index;
  }

  function clear() {
    if (shown === undefined) return;
    delete source.dataset.previewDrag;
    source.style.opacity = '';
    source.style.zIndex = '';
    source.style.boxShadow = resting;
    for (const chip of chips) {
      chip.style.transition = '';
      chip.style.transform = '';
    }
  }
  return { strip, project, show, clear };
}
