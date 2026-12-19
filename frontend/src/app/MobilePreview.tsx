import type { AgentInfo } from '../api/client';
import type { PreviewTab } from '../state/previewTabs';
import { parentDir } from '../components/parentDir';
import { PreviewErrorBoundary } from '../components/PreviewErrorBoundary';
import { PreviewHeaderActions } from '../components/PreviewHeaderActions';
import { PreviewPane } from '../components/PreviewPane';
import { c, font } from '../theme';

interface Props {
  agent: AgentInfo;
  tab: PreviewTab;
  onReveal: (root: string, path: string) => void;
  onRefresh: (id: string) => void;
  onAddToCollection?: (root: string, path: string, anchor?: HTMLElement | null) => void;
}

export function MobilePreview({ agent, tab, onReveal, onRefresh, onAddToCollection }: Props) {
  return (
    <div style={styles.mobilePreviewWrap}>
      <div style={styles.previewHeader}>
        <button
          type="button"
          style={styles.previewPathBtn}
          title="Show containing folder in file browser"
          aria-label={`Show containing folder for ${tab.path}`}
          onClick={() => onReveal(tab.root, parentDir(tab.path))}
        >
          {tab.path}
        </button>
        <div style={styles.previewActions}>
          <PreviewHeaderActions
            agentId={agent.id}
            tab={tab}
            roots={agent.roots}
            onRefresh={onRefresh}
            onAddToCollection={onAddToCollection}
          />
        </div>
      </div>
      <PreviewErrorBoundary key={`${tab.id}:${tab.rev}`}>
        <PreviewPane
          agentId={agent.id}
          root={tab.root}
          path={tab.path}
          entryType={tab.entry.entry_type}
          denied={tab.entry.denied}
          officeCapable={!!agent.capabilities?.office_pdf_preview}
        />
      </PreviewErrorBoundary>
    </div>
  );
}

const styles = {
  mobilePreviewWrap: { flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden', minWidth: 0, minHeight: 0 },
  previewHeader: {
    display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12,
    padding: '8px 16px', borderBottom: `1px solid ${c.border}`, background: c.bgSubtle,
  },
  previewActions: { display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 },
  previewPathBtn: {
    color: c.textMuted, fontSize: 12, fontFamily: font.mono,
    overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
    flex: 1, minWidth: 0, textAlign: 'left' as const,
    background: 'none', border: 'none', padding: 0, margin: 0,
    cursor: 'pointer',
  },
} satisfies Record<string, React.CSSProperties>;
