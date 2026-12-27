const PDF_ZOOM_PREF_KEY = 'filebox.pdfZoom';

/** Fit container width, or an absolute pdf.js scale (1 = 100%). */
export type PdfZoomMode = 'fit' | number;

export const PDF_ZOOM_OPTIONS: { value: PdfZoomMode; label: string }[] = [
  { value: 'fit', label: 'Adaptive' },
  { value: 0.5, label: '50%' },
  { value: 0.75, label: '75%' },
  { value: 1, label: '100%' },
  { value: 1.25, label: '125%' },
  { value: 1.5, label: '150%' },
  { value: 2, label: '200%' },
];

export function readPdfZoomPref(): PdfZoomMode {
  try {
    const raw = sessionStorage.getItem(PDF_ZOOM_PREF_KEY);
    if (raw === 'fit' || raw === null) return 'fit';
    const n = Number(raw);
    if (PDF_ZOOM_OPTIONS.some((o) => o.value === n)) return n;
  } catch {
    /* ignore */
  }
  return 'fit';
}

export function writePdfZoomPref(mode: PdfZoomMode) {
  try {
    sessionStorage.setItem(PDF_ZOOM_PREF_KEY, String(mode));
  } catch {
    /* ignore */
  }
}
