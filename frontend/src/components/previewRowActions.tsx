import { IconPlus, IconPreview } from './icons';

const background = {
  kind: 'button', id: 'background', label: 'Open in background', icon: <IconPlus />,
} as const;
const other = {
  kind: 'button', id: 'other', label: 'Open in other pane', icon: <IconPreview />,
} as const;

export function previewRowActions(canOpenOther: boolean) {
  return canOpenOther ? [background, other] : [background];
}
