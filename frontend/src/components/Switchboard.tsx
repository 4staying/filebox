import { useState, type CSSProperties, type FormEvent } from 'react';
import type { AgentInfo, OutletStatus, SwitchboardAction } from '../api/client';
import { useCopyToClipboard } from '../hooks/useCopyToClipboard';
import { useIsMobile } from '../state/useIsMobile';
import { c, font, radius, settingsLayout } from '../theme';
import { formatSize } from './fileListShared';
import { IconCheck, IconClipboard, IconClose, IconPlus, IconRefresh, IconTrash } from './icons';
import { useSwitchboard } from './useSwitchboard';

function portNumber(text: string) {
  return /^\d+$/.test(text) && Number(text) > 0 && Number(text) <= 65535 ? Number(text) : undefined;
}

type Controls = {
  apply: (action: SwitchboardAction) => Promise<boolean>;
  busy?: SwitchboardAction;
  warn: (message: string) => void;
  outlets: OutletStatus[];
  mobile: boolean;
};

export function Switchboard({ agent }: { agent: AgentInfo }) {
  if (agent.status === 'offline') {
    return <div role="status" style={s.note}>Agent offline. Reconnect to view and change local routes.</div>;
  }
  return <OnlineBoard agent={agent} />;
}

function OnlineBoard({ agent }: { agent: AgentInfo }) {
  const { data, busy, error, pollError, setError, change } = useSwitchboard(agent.id);
  const mobile = useIsMobile();
  const [adding, setAdding] = useState(false);
  const [errorPort, setErrorPort] = useState<number>();
  const [recent, setRecent] = useState<number[]>([]);
  const outlets = data?.board.outlets ?? [];
  const choices = new Map<number, string>();
  for (const port of recent) choices.set(port, '');
  for (const outlet of outlets) if (outlet.target) choices.set(outlet.target, '');
  for (const app of agent.forwards ?? []) choices.set(app.port, app.name);
  for (const outlet of outlets) choices.delete(outlet.port);
  const shortcuts = [...choices].slice(0, 7);

  function warn(message: string, port?: number) {
    setErrorPort(port);
    setError(message);
  }

  async function apply(action: SwitchboardAction) {
    setErrorPort(action.kind === 'reserve' ? undefined : action.port);
    const before = outlets.find(o => o.port === action.port)?.target;
    const ok = await change(action);
    if (ok && action.kind !== 'check') {
      const ports = ['target' in action && action.target, before].filter((p): p is number => !!p);
      setRecent(prev => [...new Set([...ports, ...prev])].slice(0, 6));
      if (action.kind === 'reserve') setAdding(false);
    }
    return ok;
  }

  const controls = { apply, busy, warn, outlets, mobile };
  const notice = error && <div role="alert" style={{ ...s.warning, ...s.heading }}>
    <span>{error}</span>
    <button type="button" style={s.flat} aria-label="Dismiss error" onClick={() => warn('')}><IconClose /></button>
  </div>;
  return (
    <>
      {pollError && <div role="alert" style={s.warning}>{pollError} Retrying…</div>}
      {!data && !pollError && <div role="status" style={s.note}>Loading local routes…</div>}
      {data && <>
        <div style={s.heading}>
          <h3 style={settingsLayout.cardTitle}>Fixed outlets <span style={s.count}>{outlets.length}</span></h3>
          {outlets.length > 0 && (
            <button type="button" disabled={!!busy} style={s.button} onClick={() => { setAdding(!adding); setError(''); }}>
              {adding ? <IconClose /> : <IconPlus />}{adding ? 'Cancel' : 'Add outlet'}
            </button>
          )}
        </div>
        {!outlets.some(o => o.port === errorPort) && notice}
        {(outlets.length === 0 || adding) && (
          <ReserveForm {...controls} agent={agent} />
        )}
        {outlets.map(outlet => (
          <Outlet key={outlet.port} {...controls} outlet={outlet}
            warn={message => warn(message, outlet.port)}
            notice={errorPort === outlet.port ? notice : null}
            choices={shortcuts.filter(([port]) => port !== outlet.target).slice(0, 6)}
            rate={data.rates.get(outlet.port)} />
        ))}
        <div style={s.note}>
          <strong style={{ color: c.text }}>Local to {agent.name}.</strong>{' '}
          Use these addresses on the Agent. Traffic stays on that machine.
          {' '}Switching or disconnecting affects new connections only. An unplugged outlet keeps its port.
        </div>
      </>}
    </>
  );
}

function ReserveForm({ apply, agent, busy, warn, outlets, mobile }: Controls & { agent: AgentInfo }) {
  const [port, setPort] = useState('');
  const [target, setTarget] = useState('');
  function reserve(event: FormEvent) {
    event.preventDefault();
    const fixed = portNumber(port);
    const service = portNumber(target);
    if ((port && !fixed) || (target && !service)) return warn('Enter a port from 1 to 65535 or leave the field blank.');
    if (fixed && agent.forwards?.some(f => f.port === fixed)) return warn('This port is already listed under Web forwarding.');
    if (fixed && (fixed === service || outlets.some(o => o.port === fixed || o.target === fixed))) {
      return warn('Choose a fixed port outside the current outlets and targets.');
    }
    if (outlets.some(o => o.port === service)) return warn('A fixed outlet cannot be a target.');
    void apply({ kind: 'reserve', port: fixed, target: service });
  }
  return (
    <form style={{ ...settingsLayout.card, padding: mobile ? 14 : 18 }} onSubmit={reserve}>
      <div style={{ ...s.row, alignItems: 'end', gap: 12 }}>
        <label style={s.field}>Fixed port
          <input aria-label="Fixed port" value={port} inputMode="numeric" placeholder="Auto" disabled={!!busy}
            style={mobile ? s.mobileInput : s.input} onChange={e => { setPort(e.target.value); warn(''); }} />
        </label>
        <label style={s.field}>Target port
          <input aria-label="Target port" value={target} inputMode="numeric" placeholder="Optional" disabled={!!busy}
            style={mobile ? s.mobileInput : s.input} onChange={e => { setTarget(e.target.value); warn(''); }} />
        </label>
        <button type="submit" disabled={!!busy} style={s.primary}>
          {busy?.kind === 'reserve' ? 'Reserving…' : 'Reserve outlet'}
        </button>
      </div>
      <p style={{ ...s.hint, margin: '12px 0 0' }}>
        Leave the fixed port blank to pick a free port automatically. Outlets must be outside the Agent’s
        {' '}<code>trusted_ports</code> and saved Web forwards. Any local service can be a target.
      </p>
    </form>
  );
}

function Outlet({ outlet, apply, busy, outlets, warn, mobile, rate, choices, notice }: Controls & {
  outlet: OutletStatus;
  notice: React.ReactNode;
  rate?: { up: number; down: number };
  choices: [number, string][];
}) {
  const { port, target, reachable, listen_error: listenError } = outlet;
  const [input, setInput] = useState('');
  const [fixed, setFixed] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const { copiedPath, copyToClipboard } = useCopyToClipboard();
  const address = `127.0.0.1:${port}`;
  const pending = busy?.port === port ? busy.kind : null;
  const compact = mobile ? 14 : 18;

  async function connect(service?: number) {
    if (!service) return warn('Enter a target port from 1 to 65535.');
    if (outlets.some(o => o.port === service)) return warn('A fixed outlet cannot be a target.');
    if (await apply({ kind: 'connect', port, target: service })) setInput('');
  }

  async function rebind(event: FormEvent) {
    event.preventDefault();
    const next = portNumber(fixed ?? '');
    if (!next) return warn('Enter a fixed port from 1 to 65535.');
    if (next === port) { setFixed(null); return; }
    if (outlets.some(o => o.port === next || o.target === next)) {
      return warn('Choose a fixed port outside the current outlets and targets.');
    }
    if (await apply({ kind: 'rebind', port, new_port: next })) setFixed(null);
  }

  return (
    <article style={settingsLayout.card} aria-label={`Outlet ${port}`} aria-busy={!!pending}>
      <div style={{ padding: compact }}>
        <div style={{ ...s.heading, flexWrap: 'wrap' }}>
          <div style={s.row}>
            <span style={{ ...s.row, fontSize: 12, color: c.textSecondary }}>
              <span aria-hidden style={{ ...s.dot, background: listenError ? c.danger : c.success }} />
              {listenError ? 'Unavailable' : 'Listening'}
            </span>
            {target && !listenError && <button type="button" disabled={!!busy}
              style={{ ...s.flat, color: reachable === false ? c.danger : c.textSecondary }}
              aria-label={`Check target ${target}`} title="Test the local connection"
              onClick={() => void apply({ kind: 'check', port })}>
              <IconRefresh style={{ width: 14, height: 14 }} />
              {pending === 'check' ? 'Checking…' : reachable == null ? 'Check target' : reachable ? 'Reachable' : 'Unreachable'}
            </button>}
          </div>
          <div style={s.row}>
            {target && !listenError && <button type="button" disabled={!!busy} style={s.flat}
              title="Keep this port reserved and stop routing new connections"
              onClick={() => void apply({ kind: 'disconnect', port })}>{pending === 'disconnect' ? 'Disconnecting…' : 'Disconnect'}</button>}
            <button type="button" style={{ ...s.flat, color: confirm ? c.danger : c.textSecondary }}
              disabled={!!busy} aria-label={`Release outlet ${port}`} title="Release outlet"
              onClick={() => { setFixed(null); setConfirm(!confirm); }}><IconTrash /></button>
          </div>
        </div>
        {confirm && <div style={{ ...s.warning, marginTop: 8 }}>
          <div style={s.row}>
            <span style={{ flex: '1 1 180px' }}>Release {port} and close all its connections?</span>
            <button type="button" style={s.button} disabled={!!busy} onClick={() => setConfirm(false)}>Cancel</button>
            <button type="button" style={{ ...s.primary, background: c.danger }} disabled={!!busy}
              onClick={() => void apply({ kind: 'release', port })}>{pending === 'release' ? 'Releasing…' : 'Release'}</button>
          </div>
        </div>}
        <div style={{ ...s.row, gap: mobile ? 8 : 16, margin: '10px 0 16px', flexWrap: 'nowrap' }}>
          <div>
            <div style={{ ...s.label, ...s.row, flexWrap: 'nowrap' }}>
              Fixed outlet
              {fixed === null && <button type="button" disabled={!!busy} aria-label={`Edit fixed port ${port}`}
                style={{ ...s.flat, height: 16, padding: 0, color: c.accent }}
                onClick={() => { setConfirm(false); setFixed(String(port)); warn(''); }}>Edit port</button>}
            </div>
            <div style={{ ...s.row, gap: 2, flexWrap: 'nowrap' }}>
              <code style={{ ...s.address, fontSize: mobile ? 14 : 16 }}>{address}</code>
              <button type="button" style={s.flat} aria-label={`Copy address for ${port}`} title="Copy local address"
                onClick={async () => { if (!await copyToClipboard(address, address)) warn('Could not copy the address.'); }}>
                {copiedPath === address ? <IconCheck style={{ color: c.success }} /> : <IconClipboard />}
              </button>
            </div>
          </div>
          <div aria-hidden style={{ ...s.line, color: target && !listenError ? c.accent : c.textFaint }}>
            <span style={{ ...s.dot, background: 'currentColor' }} />
            <span style={{ flex: 1, borderTop: target ? '1.5px solid' : '1.5px dashed' }} />
            <svg width="16" height="16" viewBox="0 0 16 16" style={{ marginLeft: -9 }}>
              <path d="M5 3.5 10 8l-5 4.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </div>
          <div style={{ minWidth: mobile ? 72 : 140 }}>
            <div style={s.label}>Local target</div>
            <div style={{ ...s.row, gap: 5, minHeight: 24 }}>
              {target ? <code style={{ ...s.address, color: c.accent, fontSize: mobile ? 14 : 16 }}>
                {mobile ? ':' : 'localhost:'}{target}
              </code> : <span style={{ color: c.textMuted, fontSize: 13 }}>Unplugged</span>}
            </div>
          </div>
        </div>
        {notice && <div style={{ marginBottom: 10 }}>{notice}</div>}
        {fixed !== null ? (
          <form style={s.row} onSubmit={rebind}>
            <label style={{ ...s.row, fontSize: 12, color: c.textSecondary }}>
              Fixed port
              <input aria-label={`Fixed port for ${port}`} inputMode="numeric" value={fixed} disabled={!!busy}
                autoFocus onFocus={event => event.target.select()}
                onKeyDown={event => { if (event.key === 'Escape') { setFixed(null); warn(''); } }}
                onChange={event => { setFixed(event.target.value); warn(''); }}
                style={{ ...(mobile ? s.mobileInput : s.input), width: 90 }} />
            </label>
            <button type="submit" style={s.primary} disabled={!!busy}>{pending === 'rebind' ? 'Saving…' : 'Save'}</button>
            <button type="button" style={s.flat} disabled={!!busy} onClick={() => { setFixed(null); warn(''); }}>Cancel</button>
          </form>
        ) : listenError ? <div role="alert" style={s.warning}>{listenError}</div> : <>
          <form style={s.row} onSubmit={event => { event.preventDefault(); void connect(portNumber(input)); }}>
            <input aria-label={`New target for ${port}`} inputMode="numeric" value={input} disabled={!!busy}
              placeholder="Target port" onChange={event => { setInput(event.target.value); warn(''); }}
              style={{ ...(mobile ? s.mobileInput : s.input), maxWidth: 130 }} />
            <button type="submit" style={s.primary} disabled={!!busy}>
              {pending === 'connect' ? 'Connecting…' : target ? 'Switch' : 'Connect'}
            </button>
            {choices.length > 0 && <div style={{ ...s.row, ...(mobile ? { width: '100%' } : {}) }}>
              {choices.map(([choice, name]) => (
                <button key={choice} type="button" disabled={!!busy} style={s.quick}
                  title={`Route ${port} to ${choice}`} onClick={() => void connect(choice)}>
                  {name && <span style={s.truncate}>{name}</span>}<code>{choice}</code>
                </button>
              ))}
            </div>}
          </form>
        </>}
      </div>
      <div style={{ ...s.metrics, padding: `10px ${compact}px`, gridTemplateColumns: mobile ? '1fr 1fr' : 'repeat(4, 1fr)' }}>
        <Metric label="Active" value={String(outlet.active)} detail={outlet.previous ? `${outlet.previous} on prior routes` : undefined} />
        <Metric label="Sessions" value={String(outlet.total)} detail={outlet.failed ? `${outlet.failed} failed` : undefined} />
        <Metric label="Sent" value={formatSize(outlet.bytes_up)} detail={rate && `${formatSize(rate.up)}/s`} />
        <Metric label="Received" value={formatSize(outlet.bytes_down)} detail={rate && `${formatSize(rate.down)}/s`} />
      </div>
    </article>
  );
}

function Metric({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return <div style={s.hint}>
    {label} <strong style={{ color: c.text, fontWeight: 600 }}>{value}</strong>
    <div style={{ minHeight: 16, fontSize: 11 }}>{detail}</div>
  </div>;
}

const button: CSSProperties = {
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 5, cursor: 'pointer',
  color: c.textSecondary, background: c.surface, font: `500 12.5px ${font.sans}`,
  padding: '0 10px', height: 30, border: `1px solid ${c.border}`, borderRadius: radius.sm,
};
const input: CSSProperties = {
  fontFamily: font.mono, color: c.text, background: c.bg, minWidth: 0, width: '100%', height: 32,
  padding: '0 9px', border: `1px solid ${c.border}`, borderRadius: radius.sm, boxSizing: 'border-box',
};

const s = {
  row: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  heading: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  count: { marginLeft: 5, color: c.textSecondary, fontSize: 12, fontWeight: 500 },
  field: { display: 'flex', flexDirection: 'column', gap: 6, flex: '1 1 110px', fontSize: 12, color: c.textSecondary },
  input,
  mobileInput: { ...input, fontSize: 16 },
  button,
  primary: { ...button, background: c.accent, color: c.onAccent, height: 32, padding: '0 13px', border: 0 },
  quick: { ...button, background: c.bgSubtle, height: 26, fontSize: 12, padding: '0 8px' },
  truncate: { maxWidth: 98, overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' },
  flat: { ...button, padding: '0 4px', height: 24, fontSize: 12, background: 'transparent', border: 0, gap: 3 },
  note: { fontSize: 12.5, color: c.textSecondary, lineHeight: 1.6, overflowWrap: 'anywhere' },
  warning: { fontSize: 12.5, color: c.text, lineHeight: 1.5, background: c.warningBg, borderRadius: radius.md, padding: '9px 12px' },
  label: { fontSize: 11.5, color: c.textSecondary, marginBottom: 4 },
  hint: { fontSize: 12, lineHeight: 1.45, color: c.textSecondary },
  address: { fontFamily: font.mono, color: c.text, fontWeight: 600, whiteSpace: 'nowrap', letterSpacing: '-0.025em' },
  line: { display: 'flex', alignItems: 'center', flex: 1, minWidth: 16, marginTop: 17 },
  dot: { display: 'block', width: 7, height: 7, borderRadius: radius.pill },
  metrics: { display: 'grid', background: c.bgSubtle, borderTop: `1px solid ${c.borderSubtle}`, gap: 10, fontVariantNumeric: 'tabular-nums' },
} satisfies Record<string, CSSProperties>;
