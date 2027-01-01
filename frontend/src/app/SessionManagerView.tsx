// Filebox host wrapper for the ported session_manager UI.
import { memo, useMemo } from 'react';
import type { AgentInfo } from '../api/client';
import { c, font } from '../theme';
import { SessionManagerPage, SessionManagerTransportProvider } from '../components/session_manager';
import { createFileboxSessionTransport } from './sessionTransport';

export const SessionManagerView = memo(function SessionManagerView({ agent }: { agent: AgentInfo }) {
  // On reconnect retire the old request/cache scope, keeping the reader
  // selection and filters for the same Agent. WorkspaceContent keys Agent changes.
  const scanTasks = Boolean(agent.capabilities?.session_scan_tasks);
  const transport = useMemo(() => createFileboxSessionTransport(agent.id, agent.registration_id, scanTasks),
    [agent.id, agent.registration_id, scanTasks]);

  if (!agent.capabilities?.session_manager) {
    return (
      <div style={{
        padding: 24, fontSize: 13, color: c.textSecondary, background: c.bg,
        fontFamily: font.sans, width: '100%', height: '100%', boxSizing: 'border-box',
      }}>
        <p style={{ margin: '0 0 6px', fontWeight: 600, color: c.text }}>Session browsing is unavailable on this Agent.</p>
        <p style={{ margin: 0 }}>Update and reconnect the Agent to enable session history browsing.</p>
      </div>
    );
  }

  return (
    <SessionManagerTransportProvider transport={transport}>
      <div
        data-session-manager-host=""
        style={{
          display: 'flex', flexDirection: 'column', flex: 1, width: '100%', height: '100%',
          minWidth: 0, minHeight: 0, overflow: 'hidden', background: c.bg, color: c.text,
          fontFamily: font.sans, fontSize: 13,
        }}
      >
        <SessionManagerPage appId="all" />
      </div>
    </SessionManagerTransportProvider>
  );
}, (prev, next) => prev.agent.id === next.agent.id &&
  prev.agent.capabilities?.session_manager === next.agent.capabilities?.session_manager &&
  prev.agent.capabilities?.session_scan_tasks === next.agent.capabilities?.session_scan_tasks &&
  prev.agent.registration_id === next.agent.registration_id);
