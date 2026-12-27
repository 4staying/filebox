/** The mobile Back handler and the popup share the existing history sentinel. */
export const DISMISS_PREVIEW_POPUP = 'filebox:dismiss-preview-popup';

export function dismissPreviewPopup(): boolean {
  return !window.dispatchEvent(new Event(DISMISS_PREVIEW_POPUP, { cancelable: true }));
}
