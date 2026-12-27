import { c, font, radius, shadow } from '../theme';

// Make one small, inert snapshot per gesture. Only sample an already visible
// reader. Never clone a document, load an inactive file or traverse an iframe.
function thumbnail(panel: HTMLElement, id: string) {
  const host = panel.querySelector('[data-preview-host]');
  const body = host && Array.from(host.children).find(el =>
    el.getAttribute('data-preview-body') === id && el.hasAttribute('data-preview-pane'));
  if (!body) return;
  const canvas = document.createElement('canvas');
  canvas.width = 384;
  canvas.height = 176;
  canvas.style.width = '192px';
  canvas.style.maxWidth = '100%';
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const text = body.querySelector('.markdown, .view-lines, table, pre');
  if (!text) {
    const image = body.querySelector<HTMLCanvasElement | HTMLImageElement>('[data-pdf-scroll] canvas, img');
    if (!image) return;
    const w = image instanceof HTMLImageElement ? image.naturalWidth : image.width;
    const h = image instanceof HTMLImageElement ? image.naturalHeight : image.height;
    if (!w || !h) return;
    const scale = Math.min(canvas.width / w, canvas.height / h);
    ctx.drawImage(image, (canvas.width - w * scale) / 2, 0, w * scale, h * scale);
    return canvas;
  }

  // Sample a bounded number of visible text runs at their original positions.
  const box = body.getBoundingClientRect();
  if (!box.width) return;
  const scale = canvas.width / Math.min(box.width, 640);
  const walker = document.createTreeWalker(text, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  ctx.scale(scale, scale);
  ctx.textBaseline = 'top';
  let top: number | undefined;
  for (let i = 0; i < 128; i++) {
    const node = walker.nextNode() as Text | null;
    if (!node) break;
    const value = node.substringData(0, 100);
    if (!value.trim()) continue;
    range.setStart(node, 0);
    range.setEnd(node, value.length);
    const rect = range.getClientRects()[0];
    if (!rect || rect.bottom <= box.top || rect.left >= box.right || rect.right < box.left) continue;
    top ??= rect.top;
    if ((rect.top - top) * scale >= canvas.height || rect.top >= box.bottom) break;
    const style = getComputedStyle(node.parentElement!);
    ctx.font = style.fontWeight + ' ' + style.fontSize + ' ' + style.fontFamily;
    ctx.fillStyle = style.color;
    ctx.fillText(value, rect.left - box.left, rect.top - top);
  }
  return top === undefined ? undefined : canvas;
}

export function dragCard(panel: HTMLElement, id: string, title: string) {
  const card = document.createElement('div');
  card.setAttribute('aria-hidden', 'true');
  card.dataset.previewDrag = '';
  Object.assign(card.style, {
    position: 'absolute', zIndex: 6, top: 0, left: 0, pointerEvents: 'none',
    display: 'flex', flexDirection: 'column', gap: '8px', maxWidth: 'min(250px, 96%)', padding: '6px 9px',
    background: c.surface, border: '1px solid ' + c.border, boxShadow: shadow.md, opacity: .94,
    color: c.text, borderRadius: radius.sm + 'px', fontFamily: font.sans, fontSize: '12px', whiteSpace: 'nowrap',
  });
  const name = document.createElement('span');
  name.textContent = title;
  Object.assign(name.style, { overflow: 'hidden', textOverflow: 'ellipsis' });
  card.append(name);
  const image = thumbnail(panel, id);
  if (image) card.append(image);
  return card;
}
