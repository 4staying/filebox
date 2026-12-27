import { useState, type CSSProperties, type FormEvent } from 'react';
import * as api from '../api/client';
import { useCopyToClipboard } from '../hooks/useCopyToClipboard';
import { useIsMobile } from '../state/useIsMobile';
import { useIsStandalone } from '../state/useIsStandalone';
import { c, font, radius, settingsLayout, shadow } from '../theme';
import { IconCheck, IconClipboard, IconClose, IconOpenExternal, IconPorts, IconTrash } from './icons';
import { Switchboard } from './Switchboard';

interface Props {
  agent: api.AgentInfo;
  onRefresh: () => void;
}

export function PortsView({ agent, onRefresh }: Props) {
  return <PortsViewContent key={agent.id} agent={agent} onRefresh={onRefresh} />;
}

function IconShield({ style }: { style?: CSSProperties }) {
  return (
    <svg
      style={{ display: 'block', width: 15, height: 15, flexShrink: 0, ...style }}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M8 1.75 13 3.75v4c0 3.1-2.1 5.45-5 6.5-2.9-1.05-5-3.4-5-6.5v-4l5-2Z" />
      <path d="M8 5.5v3" />
      <path d="M8 10.75h.01" />
    </svg>
  );
}

function WebModeSelect({ label, spa, keepPrefix, disabled, compact = false, onChange }: {
  label: string;
  spa: boolean;
  keepPrefix?: boolean;
  disabled: boolean;
  compact?: boolean;
  onChange: (spa: boolean) => void;
}) {
  const active = spa && !keepPrefix;
  return (
    <select
      aria-label={label}
      title={keepPrefix ? 'Turn off “App uses this base path” to choose a web mode.' : 'Web mode for this browser'}
      disabled={disabled || keepPrefix}
      value={keepPrefix ? 'prefix' : spa ? 'spa' : 'standard'}
      onChange={(event) => onChange(event.target.value === 'spa')}
      style={{
        ...styles.select,
        ...(compact ? { height: 30, lineHeight: '28px' } : null),
        color: active ? c.accent : keepPrefix ? c.textMuted : c.text,
        background: active ? c.accentBg : keepPrefix ? c.bgSubtle : c.surface,
        borderColor: active ? c.accent : c.border,
        cursor: disabled || keepPrefix ? 'default' : 'pointer',
      }}
    >
      <option value="standard">Standard</option>
      <option value="spa">Compatibility (SPA)</option>
      {keepPrefix && <option value="prefix">App base path</option>}
    </select>
  );
}

function ActionIconButton({
  label,
  title,
  disabled = false,
  active = false,
  danger = false,
  size = 28,
  onClick,
  children,
}: {
  label: string;
  title: string;
  disabled?: boolean;
  active?: boolean;
  danger?: boolean;
  size?: number;
  onClick: () => void;
  children: React.ReactNode;
}) {
  const [hovered, setHovered] = useState(false);
  const [pressed, setPressed] = useState(false);
  return (
    <button
      type="button"
      aria-label={label}
      title={title}
      disabled={disabled}
      onClick={onClick}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => { setHovered(false); setPressed(false); }}
      onPointerDown={() => setPressed(true)}
      onPointerUp={() => setPressed(false)}
      onPointerCancel={() => setPressed(false)}
      style={{
        ...styles.iconButton,
        width: size,
        height: size,
        ...(hovered && !disabled
          ? (danger ? styles.iconButtonDangerHover : styles.iconButtonHover)
          : null),
        ...(active ? styles.iconButtonActive : null),
        ...(pressed && !disabled ? styles.iconButtonPressed : null),
        ...(disabled ? { opacity: 0.45, cursor: 'default' } : null),
      }}
    >
      {children}
    </button>
  );
}

function PortsViewContent({ agent, onRefresh }: Props) {
  const isMobile = useIsMobile();
  const [local, setLocal] = useState(false);
  const switchboard = local && agent.capabilities?.switchboard;
  const isStandalone = useIsStandalone();
  const { copiedPath, copyToClipboard } = useCopyToClipboard();
  const [port, setPort] = useState('');
  const [name, setName] = useState('');
  const [keepPrefix, setKeepPrefix] = useState(false);
  const [draftSpa, setDraftSpa] = useState(false);
  const [hoveredOpen, setHoveredOpen] = useState<number | null>(null);
  const [hoveredSubmit, setHoveredSubmit] = useState(false);
  const spaKey = `filebox:spa-ports:${agent.id}`;
  const [spaPorts, setSpaPorts] = useState<Set<number>>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(spaKey) ?? '[]');
      if (Array.isArray(saved)) return new Set(saved.filter(Number.isInteger));
    } catch { /* Storage can be disabled. */ }
    return new Set();
  });
  function setSpa(targetPort: number, enabled: boolean) {
    if (spaPorts.has(targetPort) === enabled) return;
    const next = new Set(spaPorts);
    if (enabled) next.add(targetPort);
    else next.delete(targetPort);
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
    return (
      <div role="alert" style={styles.errorBanner}>
        <span style={{ flex: 1, minWidth: 0 }}>{message}</span>
        <ActionIconButton
          label="Dismiss error"
          title="Dismiss error"
          size={22}
          onClick={() => dismissError(message, scope)}
        >
          <IconClose style={{ width: 13, height: 13 }} />
        </ActionIconButton>
      </div>
    );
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
      const result = await api.addForward(agent.id, {
        port: value,
        name: name.trim() || `Port ${value}`,
        ...(keepPrefix ? { keep_prefix: true } : {}),
      });
      if (result.state !== 'superseded') setSpa(value, draftSpa && !keepPrefix);
      return result;
    });
  }

  const previewPort = /^\d+$/.test(port) && Number(port) >= 1 && Number(port) <= 65535 ? Number(port) : '<port>';
  const previewBasePath = `/_fwd/${encodeURIComponent(agent.id)}/${previewPort}/`;

  return (
    <div style={styles.page}>
      <header style={{ ...styles.pageHeader, ...(isMobile ? styles.pageHeaderMobile : null), flexWrap: 'wrap' }}>
        <div style={styles.pageHeaderText}>
          <p style={styles.eyebrow}>{agent.name}</p>
          <h2 style={styles.pageTitle}>Ports</h2>
          {agent.capabilities?.port_forward && (
            <p style={styles.subtitle}>{switchboard
              ? 'Route connections between local ports on this Agent.'
              : 'Open the agent’s local web apps through this Hub.'}</p>
          )}
        </div>
        {agent.capabilities?.switchboard && (
          <div role="tablist" aria-label="Port tools" style={styles.tabs}>
            {['Web forwarding', 'Switchboard'].map((label, index) => {
              const selected = local === (index === 1);
              return (
                <button key={label} type="button" role="tab" aria-selected={selected}
                  tabIndex={selected ? 0 : -1}
                  onClick={() => setLocal(index === 1)}
                  onKeyDown={event => {
                    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
                    event.preventDefault();
                    setLocal(!local);
                    event.currentTarget.parentElement?.querySelector<HTMLButtonElement>('[aria-selected="false"]')?.focus();
                  }}
                  style={{ ...styles.tab, ...(selected ? styles.tabActive : null) }}
                >{label}</button>
              );
            })}
          </div>
        )}
      </header>

      <section
        aria-label="Ports"
        style={{
          ...styles.scroll,
          ...(isMobile ? { padding: 16 } : null),
        }}
      >
        <div style={{ ...styles.stack, ...(isMobile ? styles.stackMobile : null) }}>
          {switchboard ? (
            <Switchboard key={agent.registration_id} agent={agent} />
          ) : !agent.capabilities?.port_forward ? (
            <div style={styles.card}>
              <div style={styles.unavailableBody}>
                <div style={styles.emptyIconWrap}>
                  <IconPorts style={{ width: 18, height: 18, color: c.textMuted }} />
                </div>
                <p style={styles.emptyTitle}>Port forwarding is unavailable on this Agent.</p>
              </div>
            </div>
          ) : (
            <>
              {(pending || agent.status === 'offline') && (
                <div role="status" style={styles.statusBanner}>
                  <span style={{ ...styles.statusDot, background: c.warning }} aria-hidden />
                  <span>
                    {agent.status === 'offline'
                      ? 'Agent offline. Changes will sync on reconnect.'
                      : 'Pending sync with Agent…'}
                  </span>
                </div>
              )}
              {errors.agent && errorNotice(errors.agent, 'agent')}

              {/* ── Forward a local port ── */}
              <div style={styles.card}>
                <div style={styles.cardHeaderRow}>
                  <h3 style={styles.cardTitle}>Forward a port</h3>
                  <span style={styles.cardMeta}>Loopback only (127.0.0.1)</span>
                </div>
                <form noValidate onSubmit={add} style={styles.form}>
                  <div style={styles.formFields}>
                    <label style={{ ...styles.field, flex: '0 0 96px' }}>
                      <span style={styles.fieldLabel}>Port</span>
                      <input
                        aria-label="Port"
                        type="number"
                        min="1"
                        max="65535"
                        step="1"
                        required
                        value={port}
                        onChange={(event) => { setPort(event.target.value); clearAddError(); }}
                        style={{
                          ...styles.input,
                          fontFamily: font.mono,
                          fontVariantNumeric: 'tabular-nums',
                          ...(isMobile ? { fontSize: 16 } : null),
                        }}
                        disabled={busy === 'add'}
                        placeholder="9001"
                      />
                    </label>
                    <label style={{ ...styles.field, flex: '1 1 160px' }}>
                      <span style={styles.fieldLabel}>
                        Name <span style={styles.optionalTag}>(optional)</span>
                      </span>
                      <input
                        aria-label="Name (optional)"
                        value={name}
                        onChange={(event) => { setName(event.target.value); clearAddError(); }}
                        style={isMobile ? { ...styles.input, fontSize: 16 } : styles.input}
                        disabled={busy === 'add'}
                        placeholder="Local app"
                      />
                    </label>
                    <label style={{ ...styles.field, flex: '0 0 168px' }}>
                      <span style={styles.fieldLabel}>Web mode</span>
                      <WebModeSelect
                        label="Web mode"
                        spa={draftSpa}
                        keepPrefix={keepPrefix}
                        disabled={busy === 'add'}
                        onChange={setDraftSpa}
                      />
                    </label>
                    <button
                      type="submit"
                      disabled={!!busy}
                      onMouseEnter={() => setHoveredSubmit(true)}
                      onMouseLeave={() => setHoveredSubmit(false)}
                      style={{
                        ...styles.primaryButton,
                        ...(hoveredSubmit && !busy ? styles.primaryButtonHover : null),
                        ...(busy ? { opacity: 0.6, cursor: 'default' } : null),
                      }}
                    >
                      {busy === 'add' ? 'Saving…' : 'Add port'}
                    </button>
                  </div>

                  {error && errorNotice(error, 'add')}

                  <div style={styles.formFooter}>
                    <details style={styles.advancedDetails}>
                      <summary style={styles.advancedSummary}>Advanced</summary>
                      <div style={styles.advancedBody}>
                        <label style={styles.checkboxLabel}>
                          <input
                            type="checkbox"
                            checked={keepPrefix}
                            disabled={busy === 'add'}
                            onChange={(event) => setKeepPrefix(event.target.checked)}
                          />
                          <span>App uses this base path</span>
                        </label>
                        <p style={styles.advancedHint}>
                          Keep the forwarding prefix for apps configured with this base URL.
                        </p>
                        <code style={styles.pathPill}>{previewBasePath}</code>
                      </div>
                    </details>
                    {!keepPrefix && (
                      <span style={styles.modeHint}>
                        Try Compatibility (SPA) if a page shows “Not Found”. Web mode is saved in this browser.
                      </span>
                    )}
                  </div>
                </form>
              </div>

              {/* ── Forwarded ports list ── */}
              <div style={styles.card}>
                <div style={styles.cardHeaderRow}>
                  <h3 style={styles.cardTitle}>Forwarded ports</h3>
                  {forwards.length > 0 && (
                    <span style={styles.countPill}>{forwards.length}</span>
                  )}
                </div>

                {forwards.length === 0 ? (
                  <div style={styles.empty}>
                    <div style={styles.emptyIconWrap}>
                      <IconPorts style={{ width: 18, height: 18, color: c.textMuted }} />
                    </div>
                    <p style={styles.emptyTitle}>No ports yet</p>
                    <p style={styles.emptyBody}>Add a local web service above.</p>
                  </div>
                ) : (
                  <div style={styles.list}>
                    {forwards.map((forward, index) => {
                      const base = api.forwardPath(agent.id, forward.port);
                      const spa = !forward.keep_prefix && spaPorts.has(forward.port);
                      const path = spa ? base + '__filebox_spa/' : base;
                      const rowError = errors[forward.port];
                      const canOpen = forward.trusted === true && agent.status !== 'offline' && !pending;
                      const rowDotColor = canOpen ? c.success : pending ? c.warning : c.textMuted;
                      const copyLinkActive = copiedPath === path;
                      const copyBaseActive = copiedPath === `prefix:${base}`;
                      return (
                        <div
                          key={forward.port}
                          style={{
                            ...styles.row,
                            padding: isMobile ? '12px 14px' : '14px 20px',
                            ...(index === forwards.length - 1 ? { borderBottom: 'none' } : null),
                          }}
                        >
                          <div style={styles.rowTop}>
                            <div style={styles.identity}>
                              <span style={{ ...styles.rowDot, background: rowDotColor }} aria-hidden />
                              <span style={styles.name}>{forward.name}</span>
                              <span style={styles.portBadge}>:{forward.port}</span>
                              {forward.trusted !== true && (
                                <span style={styles.untrustedBadge}>Not trusted by agent</span>
                              )}
                            </div>

                            <div style={{ ...styles.actions, gap: isMobile ? 4 : 6 }}>
                              <div style={{ flex: '0 0 auto' }}>
                                <WebModeSelect
                                  label={`Web mode for ${forward.name}`}
                                  spa={spa}
                                  keepPrefix={forward.keep_prefix}
                                  disabled={!!busy}
                                  compact
                                  onChange={(enabled) => setSpa(forward.port, enabled)}
                                />
                              </div>
                              {canOpen ? (
                                <a
                                  href={path}
                                  {...(isStandalone ? {} : { target: '_blank', rel: 'noopener noreferrer' })}
                                  onMouseEnter={() => setHoveredOpen(forward.port)}
                                  onMouseLeave={() => setHoveredOpen(null)}
                                  style={{
                                    ...styles.openButton,
                                    ...(hoveredOpen === forward.port ? styles.openButtonHover : null),
                                  }}
                                >
                                  <span>Open</span>
                                  <IconOpenExternal style={{ width: 12, height: 12 }} />
                                </a>
                              ) : (
                                <button
                                  type="button"
                                  disabled
                                  title={
                                    forward.trusted !== true
                                      ? 'Not trusted by agent'
                                      : agent.status === 'offline'
                                        ? 'Agent offline'
                                        : 'Waiting for sync'
                                  }
                                  style={styles.openButtonDisabled}
                                >
                                  Open
                                </button>
                              )}
                              <ActionIconButton
                                label={`Copy link for ${forward.name}`}
                                title={copyLinkActive ? 'Copied!' : 'Copy link'}
                                active={copyLinkActive}
                                size={30}
                                onClick={async () => {
                                  const ok = await copyToClipboard(new URL(path, window.location.origin).href, path);
                                  setErrors((previous) => ({
                                    ...previous,
                                    [forward.port]: ok ? null : 'Could not copy the link.',
                                  }));
                                }}
                              >
                                {copyLinkActive
                                  ? <IconCheck style={{ width: 14, height: 14 }} />
                                  : <IconClipboard style={{ width: 14, height: 14 }} />}
                              </ActionIconButton>
                              <ActionIconButton
                                label={`Delete ${forward.name}`}
                                title="Delete port"
                                disabled={!!busy}
                                size={30}
                                danger
                                onClick={() => void change(async () => {
                                  const result = await api.deleteForward(agent.id, forward.port);
                                  if (result.state !== 'superseded') setSpa(forward.port, false);
                                  return result;
                                }, String(forward.port))}
                              >
                                <IconTrash style={{ width: 14, height: 14 }} />
                              </ActionIconButton>
                            </div>
                          </div>

                          <div style={styles.rowMeta}>
                            <div style={styles.basePathGroup}>
                              <code style={styles.basePathCode}>{base}</code>
                              <ActionIconButton
                                label={`Copy base path for ${forward.name}`}
                                title={copyBaseActive ? 'Copied!' : 'Copy base path'}
                                active={copyBaseActive}
                                size={22}
                                onClick={async () => {
                                  const ok = await copyToClipboard(base, `prefix:${base}`);
                                  setErrors((previous) => ({
                                    ...previous,
                                    [forward.port]: ok ? null : 'Could not copy the base path.',
                                  }));
                                }}
                              >
                                {copyBaseActive
                                  ? <IconCheck style={{ width: 12, height: 12 }} />
                                  : <IconClipboard style={{ width: 12, height: 12 }} />}
                              </ActionIconButton>
                            </div>
                            <label
                              title="Keeps the forwarding prefix for apps configured with this base URL."
                              style={styles.checkboxLabel}
                            >
                              <input
                                type="checkbox"
                                aria-label={`App uses this base path for ${forward.name}`}
                                checked={!!forward.keep_prefix}
                                disabled={!!busy}
                                onChange={(event) => void change(
                                  () => api.setForwardPrefix(agent.id, forward.port, event.target.checked),
                                  String(forward.port),
                                )}
                              />
                              <span>App uses this base path</span>
                            </label>
                            {busy === String(forward.port) && (
                              <span role="status" style={styles.savingTag}>Saving…</span>
                            )}
                          </div>

                          {rowError && errorNotice(rowError, String(forward.port))}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* ── Calm, left-accented security note ── */}
              <div style={styles.securityNote}>
                <IconShield style={{ color: c.warning, marginTop: 2 }} />
                <div style={styles.securityText}>
                  <span style={styles.securityTitle}>Only forward apps you trust.</span>{' '}
                  Forwarded pages share the Hub origin: their scripts can act as you and call Filebox APIs.
                  {' '}Services can do anything they can do locally, including running code and writing files, bypassing Filebox’s read-only protections.
                  {' '}Anyone signed in to this Hub can open them.
                </div>
              </div>
            </>
          )}
        </div>
      </section>
    </div>
  );
}

const styles = {
  page: settingsLayout.page,
  pageHeader: settingsLayout.pageHeader,
  pageHeaderMobile: {
    padding: '14px 16px 12px',
    flexDirection: 'column',
    gap: 10,
  },
  tabs: {
    display: 'flex', padding: 3, gap: 2, background: c.bgMuted, borderRadius: radius.md,
  },
  tab: {
    fontFamily: font.sans, fontSize: 12.5, fontWeight: 500, color: c.textSecondary, cursor: 'pointer',
    background: 'transparent', border: 0, borderRadius: radius.sm, padding: '6px 11px',
  },
  tabActive: { color: c.accent, background: c.surface, boxShadow: shadow.sm },
  pageHeaderText: settingsLayout.pageHeaderText,
  eyebrow: settingsLayout.eyebrow,
  pageTitle: settingsLayout.pageTitle,
  subtitle: {
    margin: '4px 0 0',
    fontSize: 12.5,
    color: c.textMuted,
    lineHeight: 1.45,
  },
  statusDot: {
    width: 7,
    height: 7,
    borderRadius: radius.pill,
    flexShrink: 0,
  },
  scroll: {
    ...settingsLayout.scroll,
    overflowY: 'auto' as const,
    boxSizing: 'border-box' as const,
  },
  stack: settingsLayout.stack,
  stackMobile: {
    padding: 0,
    gap: 12,
  },
  card: settingsLayout.card,
  cardHeaderRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    padding: '13px 20px',
    borderBottom: `1px solid ${c.borderSubtle}`,
  },
  cardTitle: {
    ...settingsLayout.cardTitle,
    whiteSpace: 'nowrap',
    flexShrink: 0,
  },
  cardMeta: {
    fontSize: 11.5,
    color: c.textMuted,
    fontFamily: font.mono,
  },
  countPill: {
    fontSize: 11.5,
    fontWeight: 600,
    fontVariantNumeric: 'tabular-nums',
    color: c.textSecondary,
    background: c.bgMuted,
    borderRadius: radius.pill,
    padding: '1px 8px',
  },
  statusBanner: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    padding: '9px 14px',
    borderRadius: radius.md,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: c.border,
    background: c.surface,
    color: c.textSecondary,
    fontSize: 12.5,
    boxShadow: shadow.xs,
  },
  errorBanner: {
    display: 'flex',
    alignItems: 'flex-start',
    gap: 8,
    width: '100%',
    boxSizing: 'border-box',
    padding: '9px 12px',
    borderRadius: radius.md,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: c.danger,
    background: c.dangerBg,
    color: c.danger,
    fontSize: 12.5,
    lineHeight: 1.45,
    overflowWrap: 'anywhere',
  },
  form: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: 12,
    padding: '16px 20px 14px',
  },
  formFields: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'flex-end',
    gap: 10,
    flex: '1 0 100%',
    minWidth: 0,
  },
  field: {
    display: 'flex',
    flexDirection: 'column',
    gap: 5,
    minWidth: 0,
  },
  fieldLabel: {
    fontSize: 12,
    fontWeight: 500,
    color: c.textSecondary,
    whiteSpace: 'nowrap',
  },
  optionalTag: {
    color: c.textMuted,
    fontWeight: 400,
  },
  input: {
    display: 'block',
    boxSizing: 'border-box',
    width: '100%',
    height: 32,
    padding: '0 10px',
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: c.border,
    borderRadius: radius.sm,
    background: c.surface,
    color: c.text,
    fontFamily: font.sans,
    fontSize: 12.5,
  },
  select: {
    boxSizing: 'border-box',
    height: 32,
    width: '100%',
    minWidth: 136,
    maxWidth: '100%',
    padding: '0 8px',
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: c.border,
    borderRadius: radius.sm,
    background: c.surface,
    color: c.text,
    fontFamily: font.sans,
    fontSize: 12,
    fontWeight: 500,
    lineHeight: '30px',
  },
  primaryButton: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    height: 32,
    boxSizing: 'border-box',
    padding: '0 14px',
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: c.accent,
    borderRadius: radius.sm,
    background: c.accent,
    color: c.onAccent,
    fontFamily: font.sans,
    fontSize: 12.5,
    fontWeight: 500,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
    flexShrink: 0,
    transition: 'background 0.12s, border-color 0.12s',
  },
  primaryButtonHover: {
    background: c.accentHover,
    borderColor: c.accentHover,
  },
  formFooter: {
    flex: '1 0 100%',
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: '8px 16px',
    paddingTop: 12,
    borderTop: `1px solid ${c.borderSubtle}`,
    minWidth: 0,
  },
  advancedDetails: {
    minWidth: 0,
    fontSize: 12,
    color: c.textSecondary,
  },
  advancedSummary: {
    cursor: 'pointer',
    fontWeight: 500,
    color: c.textSecondary,
    userSelect: 'none',
  },
  advancedBody: {
    marginTop: 10,
    padding: '10px 12px',
    borderRadius: radius.md,
    border: `1px solid ${c.borderSubtle}`,
    background: c.bgSubtle,
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
  },
  advancedHint: {
    margin: 0,
    fontSize: 11.5,
    lineHeight: 1.45,
    color: c.textMuted,
  },
  pathPill: {
    display: 'inline-block',
    padding: '4px 8px',
    borderRadius: radius.sm,
    border: `1px solid ${c.border}`,
    background: c.surface,
    color: c.textSecondary,
    fontFamily: font.mono,
    fontSize: 11.5,
    overflowWrap: 'anywhere',
  },
  modeHint: {
    fontSize: 11.5,
    color: c.textMuted,
    lineHeight: 1.45,
  },
  list: {
    display: 'flex',
    flexDirection: 'column',
  },
  row: {
    display: 'flex',
    flexDirection: 'column',
    gap: 10,
    borderBottom: `1px solid ${c.borderSubtle}`,
  },
  rowTop: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    minWidth: 0,
  },
  identity: {
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
    minWidth: 0,
    flex: '1 1 160px',
  },
  rowDot: {
    width: 7,
    height: 7,
    borderRadius: radius.pill,
    flexShrink: 0,
  },
  name: {
    fontSize: 13.5,
    fontWeight: 600,
    color: c.text,
    overflowWrap: 'anywhere',
  },
  portBadge: {
    fontSize: 11.5,
    fontFamily: font.mono,
    fontVariantNumeric: 'tabular-nums',
    color: c.textSecondary,
    background: c.bgSubtle,
    border: `1px solid ${c.border}`,
    borderRadius: radius.sm,
    padding: '1px 6px',
  },
  untrustedBadge: {
    fontSize: 11,
    fontWeight: 500,
    color: c.warning,
    background: c.warningBg,
    borderRadius: radius.pill,
    padding: '1px 8px',
  },
  actions: {
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    maxWidth: '100%',
  },
  openButton: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    height: 30,
    boxSizing: 'border-box',
    padding: '0 10px',
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: c.border,
    borderRadius: radius.sm,
    background: c.surface,
    color: c.text,
    fontFamily: font.sans,
    fontSize: 12,
    fontWeight: 500,
    textDecoration: 'none',
    cursor: 'pointer',
    whiteSpace: 'nowrap',
    boxShadow: shadow.xs,
    transition: 'background 0.12s, border-color 0.12s, color 0.12s',
  },
  openButtonHover: {
    background: c.accentBg,
    borderColor: c.accent,
    color: c.accent,
  },
  openButtonDisabled: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    height: 30,
    boxSizing: 'border-box',
    padding: '0 10px',
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: c.border,
    borderRadius: radius.sm,
    background: c.bgSubtle,
    color: c.textMuted,
    fontFamily: font.sans,
    fontSize: 12,
    fontWeight: 500,
    cursor: 'default',
    whiteSpace: 'nowrap',
  },
  iconButton: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 0,
    flexShrink: 0,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: 'transparent',
    borderRadius: radius.sm,
    background: 'transparent',
    color: c.textSecondary,
    cursor: 'pointer',
    transition: 'background 0.12s, border-color 0.12s, box-shadow 0.12s, color 0.12s, transform 0.08s',
  },
  iconButtonHover: {
    background: c.surface,
    borderColor: c.border,
    boxShadow: shadow.xs,
    color: c.text,
  },
  iconButtonDangerHover: {
    background: c.dangerBg,
    borderColor: c.danger,
    color: c.danger,
  },
  iconButtonActive: {
    background: c.accentBg,
    borderColor: c.accent,
    color: c.accent,
  },
  iconButtonPressed: {
    background: c.border,
    borderColor: c.border,
    boxShadow: 'none',
    transform: 'scale(0.93)',
  },
  rowMeta: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '6px 14px',
    paddingLeft: 15,
    minWidth: 0,
  },
  basePathGroup: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    padding: '2px 4px 2px 8px',
    borderRadius: radius.sm,
    border: `1px solid ${c.borderSubtle}`,
    background: c.bgSubtle,
    maxWidth: '100%',
    minWidth: 0,
  },
  basePathCode: {
    fontFamily: font.mono,
    fontSize: 11,
    color: c.textSecondary,
    overflowWrap: 'anywhere',
  },
  checkboxLabel: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    fontSize: 12,
    color: c.textSecondary,
    cursor: 'pointer',
    userSelect: 'none',
  },
  savingTag: {
    fontSize: 11.5,
    color: c.textMuted,
  },
  empty: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    textAlign: 'center',
    padding: '32px 20px',
  },
  unavailableBody: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    textAlign: 'center',
    padding: '36px 20px',
    gap: 4,
  },
  emptyIconWrap: {
    width: 38,
    height: 38,
    borderRadius: radius.pill,
    border: `1px solid ${c.border}`,
    background: c.bgSubtle,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 10,
  },
  emptyTitle: {
    margin: 0,
    fontSize: 13.5,
    fontWeight: 600,
    color: c.text,
  },
  emptyBody: {
    margin: '4px auto 0',
    maxWidth: 360,
    fontSize: 12.5,
    lineHeight: 1.45,
    color: c.textMuted,
  },
  securityNote: {
    display: 'flex',
    alignItems: 'flex-start',
    gap: 10,
    padding: '11px 14px',
    borderRadius: radius.md,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: c.border,
    borderLeftWidth: 3,
    borderLeftColor: c.warning,
    background: c.surface,
    boxShadow: shadow.xs,
  },
  securityText: {
    flex: 1,
    minWidth: 0,
    fontSize: 12,
    lineHeight: 1.55,
    color: c.textSecondary,
  },
  securityTitle: {
    fontWeight: 600,
    color: c.text,
  },
} satisfies Record<string, CSSProperties>;
