import type { ReactNode } from 'react';

export interface SearchPanelProps {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
}
