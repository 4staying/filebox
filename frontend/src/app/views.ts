import type { AgentInfo } from '../api/client';
import {
  IconCollection, IconExplorer, IconFolder, IconHistory, IconPorts, IconSearch, IconSettings, IconStats, IconUpload,
} from '../components/icons';

// Search overlays the current view. Activity and Audit belong to the hub, even without an agent.
export const workspaceItems = [
  { id: 'files', label: 'Files', Icon: IconFolder },
  { id: 'explorer', label: 'Explorer', Icon: IconExplorer },
  // <FILEBOX_SPECIFIC_CODE>
  { id: 'collections', label: 'Collections', Icon: IconCollection },
  { id: 'sessions', label: 'Sessions', Icon: IconHistory },
  // </FILEBOX_SPECIFIC_CODE>
  { id: 'ports', label: 'Ports', Icon: IconPorts },
  { id: 'transfer', label: 'Transfer', Icon: IconUpload },
  { id: 'search', label: 'Search', Icon: IconSearch },
  { id: 'settings', label: 'Settings', Icon: IconSettings },
  { id: 'stats', label: 'System', Icon: IconStats },
] as const;

export type View = Exclude<typeof workspaceItems[number]['id'], 'search'> | 'activity' | 'audit';

export function supportsPreview(view: View) {
  return view === 'files' || view === 'explorer' || view === 'collections';
}

export function supportsTransfer(agent: AgentInfo | null) {
  return !!agent?.capabilities?.temp_upload && !!agent.temp_root_name;
}

export function supportsSessionManager(agent: AgentInfo | null) {
  return !!agent?.capabilities?.session_manager;
}
