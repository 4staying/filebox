import { memo, useState } from 'react';
import { FileDownloadLink } from './FileDownloadLink';
import { IconCheck, IconClipboard, IconCollection, IconDownload, IconRefresh } from './icons';
import { fullServerAddress } from './fullServerAddress';
import { useCopyToClipboard } from '../hooks/useCopyToClipboard';
import { c, radius, shadow } from '../theme';
import type { PreviewTab } from '../state/previewTabs';
import type { RootInfo } from '../api/client';

interface Props {
  agentId: string;
  tab: PreviewTab;
  roots: RootInfo[];
  onRefresh: (tabId: string) => void;
  onAddToCollection?: (root: string, path: string, anchor?: HTMLElement | null) => void;
  collectionPickerOpen?: boolean;
}

// ── Preview header actions ───────────────────────────────────────────────
// Compact tactile ghost icon buttons shared by the desktop tabbed header
// (PreviewWorkspace) and the mobile single-tab header (MobilePreview).
export const PreviewHeaderActions = memo(function PreviewHeaderActions({
  agentId, tab, roots, onRefresh, onAddToCollection, collectionPickerOpen = false,
}: Props) {
  const { copiedPath, copyToClipboard } = useCopyToClipboard();
  const [hovered, setHovered] = useState<string | null>(null);
  const [pressed, setPressed] = useState<string | null>(null);
  // Label is unique per file so the "Copied!" feedback only lights up on
  // the button that copied it (same convention as search hit rows).
  const copyLabel = `preview-${agentId}:${tab.root}:${tab.path}`;
  const copied = copiedPath === copyLabel;
  const canCollect = !!onAddToCollection && tab.entry.entry_type === 'file' && !tab.entry.denied;
  const btnStyle = (id: string, active = false): React.CSSProperties => ({
    ...styles.iconBtn,
    ...(hovered === id ? styles.iconBtnHover : {}),
    ...(active ? styles.iconBtnActive : {}),
    ...(pressed === id ? styles.iconBtnPressed : {}),
  });
  const bindInteraction = (id: string) => ({
    onMouseEnter: () => setHovered(id),
    onMouseLeave: () => {
      setHovered((prev) => (prev === id ? null : prev));
      setPressed((prev) => (prev === id ? null : prev));
    },
    onPointerDown: () => setPressed(id),
    onPointerUp: () => setPressed((prev) => (prev === id ? null : prev)),
    onPointerCancel: () => setPressed((prev) => (prev === id ? null : prev)),
  });
  return (
    <>
      <button
        type="button"
        onClick={() => onRefresh(tab.id)}
        {...bindInteraction('refresh')}
        style={btnStyle('refresh')}
        title="Refresh preview"
        aria-label={`Refresh preview of ${tab.title}`}
      >
        <IconRefresh style={{ width: 14, height: 14 }} />
      </button>
      {canCollect && (
        <button
          type="button"
          data-collection-trigger="preview"
          onClick={(e) => onAddToCollection(tab.root, tab.path, e.currentTarget)}
          {...bindInteraction('collect')}
          aria-expanded={collectionPickerOpen}
          style={btnStyle('collect', collectionPickerOpen)}
          title="Add to collection"
          aria-label={`Add ${tab.title} to collection`}
        >
          <IconCollection style={{ width: 14, height: 14 }} />
        </button>
      )}
      <button
        type="button"
        onClick={() => void copyToClipboard(fullServerAddress(roots, tab.root, tab.path), copyLabel)}
        {...bindInteraction('copy')}
        style={btnStyle('copy', copied)}
        title={copied ? 'Copied!' : 'Copy file address'}
        aria-label="Copy file address"
      >
        {copied
          ? <IconCheck style={{ width: 14, height: 14 }} />
          : <IconClipboard style={{ width: 14, height: 14 }} />}
      </button>
      <span
        {...bindInteraction('download')}
        style={{ display: 'flex' }}
      >
        <FileDownloadLink
          agentId={agentId}
          root={tab.root}
          path={tab.path}
          title="Download"
          aria-label={`Download ${tab.title}`}
          style={{ ...btnStyle('download'), cursor: undefined }}
        >
          <IconDownload style={{ width: 14, height: 14 }} />
        </FileDownloadLink>
      </span>
    </>
  );
});

const styles: Record<string, React.CSSProperties> = {
  iconBtn: {
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    width: 26, height: 26, padding: 0, flexShrink: 0,
    borderWidth: 1, borderStyle: 'solid', borderColor: 'transparent', borderRadius: radius.sm,
    background: 'transparent', color: c.textSecondary, cursor: 'pointer',
    transition: 'background 0.12s, border-color 0.12s, box-shadow 0.12s, color 0.12s, transform 0.08s',
  },
  iconBtnHover: {
    background: c.surface, borderColor: c.border, boxShadow: shadow.xs, color: c.text,
  },
  iconBtnActive: {
    background: c.accentBg, borderColor: c.accent, color: c.accent,
  },
  iconBtnPressed: {
    background: c.border, borderColor: c.border, boxShadow: 'none', color: c.text,
    transform: 'scale(0.93)',
  },
};
