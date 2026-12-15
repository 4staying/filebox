import { useState, type CSSProperties, type FormEvent } from 'react';
import * as api from '../api/client';
import { useCopyToClipboard } from '../hooks/useCopyToClipboard';
import { useIsMobile } from '../state/useIsMobile';
import { useIsStandalone } from '../state/useIsStandalone';
import { c, font, radius } from '../theme';
import { IconCheck, IconClipboard, IconClose, IconTrash } from './icons';

interface Props {
  agent: api.AgentInfo;
  onRefresh: () => void;
}

export function PortsView({ agent, onRefresh }: Props) {
  return <PortsViewContent key={agent.id} agent={agent} onRefresh={onRefresh} />;
}

function WebModeSelect({ label, spa, keepPrefix, disabled, onChange }: {
  label: string;
  spa: boolean;
  keepPrefix?: boolean;
  disabled: boolean;
  onChange: (spa: boolean) => void;
}) {
  const active = spa && !keepPrefix;
  return <select
    aria-label={label}
    title={keepPrefix ? 'Turn off “App uses this base path” to choose a web mode.' : 'Web mode for this browser'}
    disabled={disabled || keepPrefix}
    value={keepPrefix ? 'prefix' : spa ? 'spa' : 'standard'}
    onChange={event => onChange(event.target.value === 'spa')}
    style={{
      ...styles.input, marginTop: 0, width: 'auto', maxWidth: '100%', padding: '0 4px',
      color: active ? c.accent : c.text, background: active ? c.accentBg : c.bg,
      cursor: disabled || keepPrefix ? 'default' : 'pointer',
    }}
  >
    <option value="standard">Standard</option>
    <option value="spa">Compatibility (SPA)</option>
    {keepPrefix && <option value="prefix">App base path</option>}
  </select>;
}

function PortsViewContent({ agent, onRefresh }: Props) {
  const isMobile = useIsMobile();
  const isStandalone = useIsStandalone();
  const { copiedPath, copyToClipboard } = useCopyToClipboard();
  const [port, setPort] = useState('');
  const [name, setName] = useState('');
  const [keepPrefix, setKeepPrefix] = useState(false);
  const [draftSpa, setDraftSpa] = useState(false);
  const spaKey = `filebox:spa-ports:${agent.id}`;
  const [spaPorts, setSpaPorts] = useState<Set<number>>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(spaKey) ?? '[]');
      if (Array.isArray(saved)) return new Set(saved.filter(Number.isInteger));
    } catch { /* Storage can be disabled. */ }
    return new Set();
  });
  function setSpa(port: number, enabled: boolean) {
    if (spaPorts.has(port) === enabled) return;
    const next = new Set(spaPorts);
    if (enabled) next.add(port);
    else next.delete(port);
    setSpaPorts(next);
    try { localStorage.setItem(spaKey, JSON.stringify([...next])); } catch { /* Use the in-memory preference. */ }
  }
  const [busy, setBusy] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string | null>>({});
  const [observedConfigError, setObservedConfigError] = useState(agent.last_config_error);
  const [lastOperationError, setLastOperationError] = useState<string | null>(null);
  const error = errors.add;
  const setError = (message: string | null) => setErrors((previous) => ({ ...previous, add: message }));
  const forwards = agent.forwards ?? [];
  const pending = agent.pending_forwards_update;

  if (observedConfigError !== agent.last_config_error && !busy) {
    setObservedConfigError(agent.last_config_error);
    setLastOperationError(null);
    if (!agent.last_config_error) {
      setErrors((previous) => (previous.agent ? { ...previous, agent: null } : previous));
    } else if (agent.last_config_error !== lastOperationError && !Object.values(errors).includes(agent.last_config_error)) {
      setErrors((previous) => ({ ...previous, agent: agent.last_config_error }));
    }
  }

  function dismissError(message: string, scope: string) {
    setErrors((previous) => ({ ...previous, [scope]: null, ...(previous.agent === message ? { agent: null } : {}) }));
  }

  function clearAddError() {
    if (error) dismissError(error, 'add');
  }

  function errorNotice(message: string, scope: string) {
    return <div role="alert" style={{ ...styles.notice, margin: scope === 'agent' ? '0 0 14px' : 0, display: 'flex', alignItems: 'flex-start', gap: 8, width: '100%', color: c.danger, background: c.dangerBg, borderColor: c.danger }}>
      <span style={{ flex: 1, minWidth: 0 }}>{message}</span>
      <button type="button" aria-label="Dismiss error" title="Dismiss error" style={{ ...styles.iconButton, width: 20, height: 20, flexShrink: 0 }} onClick={() => dismissError(message, scope)}><IconClose /></button>
    </div>;
  }

  async function change(operation: () => Promise<api.DesiredStateResponse>, scope = 'add') {
    if (busy) return;
    setBusy(scope);
    setErrors((previous) => ({ ...previous, [scope]: null }));
    try {
      await operation();
      if (scope === 'add') { setPort(''); setName(''); setKeepPrefix(false); setDraftSpa(false); }
    } catch (cause) {
      const details = cause as api.ApiError;
      const message = details?.message || api.friendlyMessage(cause);
      setLastOperationError(message);
      setErrors((previous) => ({ ...previous, [scope]: message, ...(previous.agent === message ? { agent: null } : {}) }));
    } finally {
      setBusy(null);
      onRefresh();
    }
  }

  function add(event: FormEvent) {
    event.preventDefault();
    const value = Number(port);
    if (!/^\d+$/.test(port) || !Number.isInteger(value) || value < 1 || value > 65535) {
      setError('Enter a port from 1 to 65535.');
      return;
    }
    if (forwards.some((forward) => forward.port === value)) {
      setError('This port is already listed.');
      return;
    }
    void change(async () => {
      const result = await api.addForward(agent.id, { port: value, name: name.trim() || `Port ${value}`, ...(keepPrefix ? { keep_prefix: true } : {}) });
      if (result.state !== 'superseded') setSpa(value, draftSpa && !keepPrefix);
      return result;
    });
  }

  return <section style={{ ...styles.view, padding: isMobile ? 16 : 24 }} aria-label="Ports">
    <h2 style={styles.title}>Ports</h2>
    {!agent.capabilities?.port_forward ? <p style={styles.notice}>
      Port forwarding is unavailable on this Agent.
    </p> : <>
      <p style={styles.description}>Open the agent’s local web apps through this Hub.</p>
      <div style={{ ...styles.notice, background: c.warningBg, borderColor: c.warning }}>
        <strong>Only forward apps you trust.</strong> Forwarded pages share the Hub origin: their scripts can act as you and call Filebox APIs.
        {' '}Services can do anything they can do locally, including running code and writing files, bypassing Filebox’s read-only protections.
        {' '}Anyone signed in to this Hub can open them.
      </div>
      {(pending || agent.status === 'offline') && <p role="status" style={styles.notice}>
        {agent.status === 'offline' ? 'Agent offline. Changes will sync on reconnect.' : 'Pending sync with Agent…'}
      </p>}
      {errors.agent && errorNotice(errors.agent, 'agent')}
      <form noValidate onSubmit={add} style={styles.form}>
        <label style={{ ...styles.label, flex: '0 1 84px' }}>Port
          <input aria-label="Port" type="number" min="1" max="65535" step="1" required value={port}
            onChange={(event) => { setPort(event.target.value); clearAddError(); }} style={isMobile ? { ...styles.input, fontSize: 16 } : styles.input} disabled={busy === 'add'} placeholder="9001" />
        </label>
        <label style={{ ...styles.label, flex: '1 1 136px' }}>Name <span style={{ color: c.textMuted }}>(optional)</span>
          <input aria-label="Name (optional)" value={name} onChange={(event) => { setName(event.target.value); clearAddError(); }}
            style={isMobile ? { ...styles.input, fontSize: 16 } : styles.input} disabled={busy === 'add'} placeholder="Local app" />
        </label>
        <label style={{ ...styles.label, display: 'grid', gap: 5 }}>Web mode
          <WebModeSelect label="Web mode" spa={draftSpa} keepPrefix={keepPrefix} disabled={busy === 'add'} onChange={setDraftSpa} />
        </label>
        <button type="submit" disabled={!!busy} style={{ ...styles.button, color: c.onAccent, background: c.accent, borderColor: c.accent, opacity: busy ? 0.6 : 1 }}>
          {busy === 'add' ? 'Saving…' : 'Add port'}
        </button>
        <div style={{ flex: '1 0 100%', display: 'flex', flexWrap: 'wrap', gap: '6px 14px', fontSize: 11, color: c.textSecondary }}>
          <details style={{ minWidth: 0 }}>
            <summary style={{ cursor: 'pointer' }}>Advanced</summary>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 8 }}>
              <input type="checkbox" checked={keepPrefix} disabled={busy === 'add'} onChange={(event) => setKeepPrefix(event.target.checked)} />App uses this base path
            </label>
            <p style={{ margin: '6px 0', lineHeight: 1.5 }}>Keep the forwarding prefix for apps configured with this base URL.</p>
            <code style={{ display: 'block', fontFamily: font.mono, overflowWrap: 'anywhere' }}>{`/_fwd/${encodeURIComponent(agent.id)}/${/^\d+$/.test(port) && Number(port) >= 1 && Number(port) <= 65535 ? Number(port) : '<port>'}/`}</code>
          </details>
          {!keepPrefix && <span>Try Compatibility (SPA) if a page shows “Not Found”. Web mode is saved in this browser.</span>}
        </div>
        {error && errorNotice(error, 'add')}
      </form>
      <div style={styles.list}>
        {forwards.length === 0 ? <div style={styles.empty}>
          <p style={styles.emptyTitle}>No ports yet</p>
          <p style={styles.emptyBody}>Add a local web service above.</p>
        </div> : forwards.map((forward, index) => {
          const base = api.forwardPath(agent.id, forward.port);
          const spa = !forward.keep_prefix && spaPorts.has(forward.port);
          const path = spa ? base + '__filebox_spa/' : base;
          const rowError = errors[forward.port];
          const canOpen = forward.trusted === true && agent.status !== 'offline' && !pending;
          return <div key={forward.port} style={{ ...styles.row, padding: isMobile ? 10 : '12px 14px', ...(index === forwards.length - 1 ? { borderBottom: 'none' } : {}) }}>
            <div style={styles.identity}><span style={styles.name}>{forward.name}</span><span style={styles.port}>:{forward.port}</span>
              {forward.trusted !== true && <span style={{ fontSize: 11, color: c.textMuted }}>Not trusted by agent</span>}
            </div>
            <div style={{ ...styles.actions, gap: isMobile ? 4 : 6 }}>
              <WebModeSelect label={`Web mode for ${forward.name}`} spa={spa} keepPrefix={forward.keep_prefix}
                disabled={!!busy} onChange={enabled => setSpa(forward.port, enabled)} />
              {canOpen ? (
                <a
                  href={path}
                  {...(isStandalone ? {} : { target: '_blank', rel: 'noopener noreferrer' })}
                  style={styles.button}
                >
                  Open
                </a>
              ) : <button type="button" disabled title={forward.trusted !== true ? 'Not trusted by agent' : agent.status === 'offline' ? 'Agent offline' : 'Waiting for sync'} style={{ ...styles.button, color: c.textMuted, cursor: 'default' }}>Open</button>}
              <button type="button" aria-label={`Copy link for ${forward.name}`} title="Copy link" style={styles.iconButton} onClick={async () => {
                const ok = await copyToClipboard(new URL(path, window.location.origin).href, path);
                setErrors((previous) => ({ ...previous, [forward.port]: ok ? null : 'Could not copy the link.' }));
              }}>{copiedPath === path ? <IconCheck /> : <IconClipboard />}</button>
              <button type="button" aria-label={`Delete ${forward.name}`} title="Delete port" disabled={!!busy}
                style={{ ...styles.iconButton, opacity: busy ? 0.6 : 1 }} onClick={() => void change(async () => {
                  const result = await api.deleteForward(agent.id, forward.port);
                  if (result.state !== 'superseded') setSpa(forward.port, false);
                  return result;
                }, String(forward.port))}><IconTrash /></button>
            </div>
            <div style={{ flex: '1 0 100%', minWidth: 0, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, fontSize: 11, color: c.textSecondary }}>
              <label title="Keeps the forwarding prefix for apps configured with this base URL." style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <input type="checkbox" aria-label={`App uses this base path for ${forward.name}`} checked={!!forward.keep_prefix} disabled={!!busy}
                  onChange={(event) => void change(() => api.setForwardPrefix(agent.id, forward.port, event.target.checked), String(forward.port))} />App uses this base path
              </label>
              <div style={{ display: 'flex', alignItems: 'center', minWidth: 0, gap: 4 }}>
                <code style={{ fontFamily: font.mono, overflowWrap: 'anywhere' }}>{base}</code>
                <button type="button" aria-label={`Copy base path for ${forward.name}`} title="Copy base path" style={styles.iconButton} onClick={async () => {
                  const ok = await copyToClipboard(base, `prefix:${base}`);
                  setErrors((previous) => ({ ...previous, [forward.port]: ok ? null : 'Could not copy the base path.' }));
                }}>{copiedPath === `prefix:${base}` ? <IconCheck /> : <IconClipboard />}</button>
              </div>
            </div>
            {busy === String(forward.port) && <span role="status" style={{ fontSize: 11, color: c.textSecondary }}>Saving…</span>}
            {rowError && errorNotice(rowError, String(forward.port))}
          </div>;
        })}
      </div>
    </>}
  </section>;
}

const styles = {
  view: { flex: 1, minWidth: 0, maxWidth: 900, boxSizing: 'border-box', minHeight: 0, overflowY: 'auto', color: c.text, fontFamily: font.sans },
  title: { margin: 0, fontSize: 17, fontWeight: 600 },
  description: { margin: '4px 0 14px', fontSize: 12.5, color: c.textMuted, lineHeight: 1.45 },
  notice: { margin: '0 0 14px', padding: '8px 14px', boxSizing: 'border-box', fontSize: 12.5, lineHeight: 1.5, background: c.bgSubtle, borderWidth: 1, borderStyle: 'solid', borderColor: c.border, borderRadius: radius.md, overflowWrap: 'anywhere' },
  form: { display: 'flex', flexWrap: 'wrap', alignItems: 'flex-end', gap: 10, marginBottom: 20 },
  label: { fontSize: 11, color: c.textSecondary, minWidth: 0 },
  input: { display: 'block', boxSizing: 'border-box', width: '100%', height: 30, marginTop: 5, padding: '4px 8px', border: `1px solid ${c.border}`, borderRadius: radius.sm, background: c.bg, color: c.text, fontFamily: font.sans, fontSize: 12 },
  button: { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', height: 30, boxSizing: 'border-box', padding: '0 10px', borderWidth: 1, borderStyle: 'solid', borderColor: c.border, borderRadius: radius.sm, background: c.bg, color: c.textSecondary, fontFamily: font.sans, fontSize: 12, textDecoration: 'none', cursor: 'pointer', whiteSpace: 'nowrap' },
  iconButton: { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 28, height: 28, padding: 0, border: 0, borderRadius: radius.sm, background: 'transparent', color: c.textSecondary, cursor: 'pointer' },
  list: { display: 'flex', flexDirection: 'column', border: `1px solid ${c.border}`, borderRadius: radius.md, background: c.bg, overflow: 'hidden', flexShrink: 0 },
  row: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10, borderBottom: `1px solid ${c.borderSubtle}` },
  identity: { display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', gap: 8, minWidth: 0, flex: '1 1 120px' },
  name: { fontSize: 13, fontWeight: 500, overflowWrap: 'anywhere' },
  port: { fontSize: 11, fontFamily: font.mono, color: c.textMuted },
  actions: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', maxWidth: '100%' },
  empty: { textAlign: 'center', padding: '28px 16px' },
  emptyTitle: { margin: 0, fontSize: 13.5, fontWeight: 600, color: c.text },
  emptyBody: { margin: '6px auto 0', maxWidth: 360, fontSize: 12.5, lineHeight: 1.45, color: c.textMuted },
} satisfies Record<string, CSSProperties>;
