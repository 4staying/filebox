import { useEffect, useState, type CSSProperties, type PointerEvent } from 'react';
import * as api from '../api/client';
import { useIsMobile } from '../state/useIsMobile';
import { c, font, radius, settingsLayout as layout, shadow } from '../theme';
import { IconDownload, IconUpload } from './icons';

const row: CSSProperties = { display: 'flex', alignItems: 'center', gap: 7 };
const split: CSSProperties = { ...row, justifyContent: 'space-between', flexWrap: 'wrap' };
const faint: CSSProperties = { color: c.textSecondary, fontSize: 12, fontWeight: 400 };
const border = `1px solid ${c.border}`;
const line = `1px solid ${c.borderSubtle}`;
const button: CSSProperties = {
  border: 0, color: c.textSecondary, background: 'transparent', fontFamily: font.sans,
  cursor: 'pointer', borderRadius: radius.sm, fontSize: 12, padding: '4px 9px',
};

function bytes(n: number) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  let i = 0;
  while (n >= 1000 && i < units.length - 1) { n /= 1000; i++; }
  return `${Number(n.toFixed(i === 0 || n >= 100 ? 0 : n >= 10 ? 1 : 2))} ${units[i]}`;
}

function elapsed(seconds: number) {
  if (seconds < 60) return `${Math.max(0, seconds)}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ${Math.floor(seconds % 3600 / 60)}m`;
  return `${Math.floor(seconds / 86400)}d ${Math.floor(seconds % 86400 / 3600)}h`;
}

function clock(seconds: number) {
  const date = new Date(seconds * 1000);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

function useActivity(hours: api.ActivityHours) {
  const [snapshot, setSnapshot] = useState<api.HubActivitySnapshot>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let timer: number;
    let active: AbortController | undefined;
    function poll() {
      window.clearTimeout(timer);
      if (document.hidden) {
        active?.abort();
        active = undefined;
        return;
      }
      if (active) return;
      const controller = new AbortController();
      active = controller;
      void api.getHubActivity(hours, controller.signal).then(data => {
        if (controller.signal.aborted) return;
        setSnapshot(data);
        setError('');
      }).catch(cause => {
        if (!controller.signal.aborted) setError(api.friendlyMessage(cause));
      }).finally(() => {
        if (controller.signal.aborted) return;
        active = undefined;
        timer = window.setTimeout(poll, 5000);
      });
    }
    poll();
    document.addEventListener('visibilitychange', poll);
    window.addEventListener('online', poll);
    return () => {
      active?.abort();
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', poll);
      window.removeEventListener('online', poll);
    };
  }, [hours, retry]);
  return { snapshot, error, retry: () => setRetry(n => n + 1) };
}

function Metric({ label, value, speed, mobile }: {
  label: string; value: number; speed?: 'in' | 'out'; mobile: boolean;
}) {
  const [amount, unit] = bytes(value).split(' ');
  const Icon = speed === 'in' ? IconUpload : IconDownload;
  return (
    <div style={{ padding: mobile ? '0 12px' : '0 clamp(8px, 2vw - 7px, 18px)' }}>
      <div style={{ ...row, ...faint, gap: 5 }}>
        {speed && <Icon style={{ color: c.accent, width: 14, height: 14 }} />}{label}
      </div>
      <div style={{ color: c.text, fontSize: mobile ? 21 : 24, fontWeight: 600, marginTop: 4 }}>
        {amount} <span style={faint}>{unit}{speed && '/s'}</span>
      </div>
    </div>
  );
}

function Key({ color, label }: { color: string; label: string }) {
  return <span style={{ ...row, ...faint, gap: 5 }}>
    <span style={{ width: 8, height: 8, borderRadius: 2, background: color }} />{label}
  </span>;
}

function Chart({ data, mobile }: { data: api.HubActivitySnapshot; mobile: boolean }) {
  const [pinned, setPinned] = useState<number>();
  const [hover, setHover] = useState<number>();
  const points = data.buckets.map(b => {
    const files = b.file_in + b.file_out;
    const web = b.web_in + b.web_out;
    return { files, web, total: files + web, seconds: b.observed_s };
  });
  const count = points.length;
  const width = data.hours * 3600 / count;
  const peak = points.reduce((best, p, i) => p.total > points[best].total ? i : best, count - 1);
  const index = hover ?? pinned ?? peak;
  const point = points[index];
  const start = data.start + index * width;
  const max = points[peak].total;
  // Three evenly spaced grid lines, rounded to readable byte values.
  const magnitude = 10 ** Math.max(0, Math.floor(Math.log10(Math.max(1, max / 3))));
  const axis = Math.ceil(max / 3 / magnitude) * magnitude * 3;
  const ticks = mobile ? 4 : 6;
  const select = (e: PointerEvent<HTMLDivElement>) => {
    const bounds = e.currentTarget.getBoundingClientRect();
    return Math.min(count - 1, Math.max(0, Math.floor((e.clientX - bounds.left) / bounds.width * count)));
  };
  const partial = point.seconds < width;
  const interval = `${clock(start)}–${index === count - 1 ? 'Now' : clock(start + width)}`;
  const hasData = point.seconds > 0 || point.total > 0;
  const legend = !hasData ? 'No samples' : `Files ${bytes(point.files)}, Web forwards ${bytes(point.web)}`;
  return (
    <>
      <div style={{ margin: mobile ? '12px 12px 12px 60px' : '14px 20px 14px 76px' }}>
        <div style={{ position: 'relative', height: mobile ? 132 : 166 }}>
          {(axis ? [0, 1, 2, 3] : [0]).map(i => (
            <div key={i} style={{ position: 'absolute', bottom: `${i * 100 / 3}%`, width: '100%', borderBottom: border }}>
              <span style={{ ...faint, position: 'absolute', right: '100%', paddingRight: 6, top: -7, whiteSpace: 'nowrap', fontSize: 11 }}>
                {i === 0 ? '0' : bytes(i * axis / 3)}
              </span>
            </div>
          ))}
          <div
            role="slider" tabIndex={0} aria-label="Traffic interval" aria-valuemin={0}
            aria-valuemax={count - 1} aria-valuenow={index} aria-valuetext={interval + ', ' + legend}
            onPointerMove={e => { if (e.pointerType !== 'touch') setHover(select(e)); }}
            onPointerLeave={() => setHover(undefined)}
            onPointerUp={e => setPinned(select(e))}
            onKeyDown={e => {
              const next = ({ ArrowRight: index + 1, ArrowLeft: index - 1, ArrowUp: index + 1,
                ArrowDown: index - 1, Home: 0, End: count - 1, Escape: peak } as Record<string, number>)[e.key];
              if (typeof next !== 'number') return;
              e.preventDefault();
              setHover(undefined);
              setPinned(e.key === 'Escape' ? undefined : Math.max(0, Math.min(count - 1, next)));
            }}
            style={{ position: 'absolute', inset: 0, display: 'flex', cursor: 'crosshair', touchAction: 'pan-y' }}
          >
            {points.map((p, i) => (
              <div key={i} style={{
                flex: 1, display: 'flex', flexDirection: 'column-reverse', alignItems: 'center',
                background: i === index ? c.accentBg : !p.seconds && !p.total ? c.bgMuted : 'transparent',
                boxShadow: i === index ? `inset 0 -2px ${c.accent}` : undefined,
              }}>
                {p.files > 0 && <span style={{ background: c.accent, height: `${p.files * 100 / axis}%`, minHeight: 1, width: '76%' }} />}
                {p.web > 0 && <span style={{ background: c.success, height: `${p.web * 100 / axis}%`, minHeight: 1, width: '76%' }} />}
                {i === index && p.total > 0 && <span style={{
                  position: 'absolute', bottom: `${p.total * 100 / axis}%`, transform: 'translateY(50%)',
                  background: c.accentHover, border: `1px solid ${c.surface}`, borderRadius: radius.pill,
                  width: 6, height: 6,
                }} />}
              </div>
            ))}
            {!max && <div style={{ ...faint, position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', pointerEvents: 'none' }}>
              No traffic in this period
            </div>}
          </div>
        </div>
        <div style={{ ...split, ...faint, flexWrap: 'nowrap', fontSize: 11, marginTop: 8 }}>
          {Array.from({ length: ticks + 1 }, (_, i) =>
            <span key={i}>{i === ticks ? 'Now' : clock(data.start + data.hours * 3600 * i / ticks)}</span>)}
        </div>
      </div>
      <div style={{ ...split, padding: mobile ? '9px 12px' : '11px 18px', background: c.bgSubtle, borderTop: line, fontSize: 12 }}>
        <span style={row}>
          <strong>{interval}</strong>
          {!!max && index === peak && <span style={{ color: c.accent }}>Peak</span>}
          {hasData && partial && <span style={faint}>{elapsed(point.seconds)} sampled</span>}
        </span>
        {hasData ? (
          <span style={{ ...row, flexWrap: 'wrap' }}>
            <Key color={c.accent} label="Files" /> <strong>{bytes(point.files)}</strong>
            <Key color={c.success} label="Web forwards" /> <strong>{bytes(point.web)}</strong>
            {!mobile && <strong style={{ borderLeft: border, paddingLeft: 10 }}>{bytes(point.total)} total</strong>}
          </span>
        ) : <span style={faint}>No samples</span>}
      </div>
    </>
  );
}

function Connections({ data, agents, mobile }: {
  data: api.HubActivitySnapshot; agents: api.AgentInfo[]; mobile: boolean;
}) {
  const [showAgents, setShowAgents] = useState(false);
  const spacing = mobile ? '10px 12px' : '11px 18px';
  const grid: CSSProperties = {
    display: 'grid', alignItems: 'center', columnGap: mobile ? 4 : 14,
    gridTemplateColumns: mobile ? 'minmax(0, 1fr) minmax(65px, 23%) minmax(72px, 24%)' : 'minmax(0, 1fr) 16% 17% 17%',
    borderTop: line, padding: spacing, fontSize: mobile ? 12 : 13, textAlign: 'right',
  };
  const title = showAgents ? 'Agents' : 'Browsers';
  const online = agents.filter(a => a.status !== 'offline');
  const list = showAgents ? online.map(agent => ({
    name: agent.name, detail: agent.status, current: false, middle: agent.rtt_ms == null ? '—' : agent.rtt_ms + ' ms',
    rate: data.agents[agent.id], total: '',
  })) : data.browsers.map(b => ({
    name: b.browser, detail: b.os + ' / ' + b.username, current: b.current, rate: b,
    middle: b.tabs + (b.tabs === 1 ? ' tab' : ' tabs'),
    total: elapsed(data.now - b.since) + ', ' + bytes(b.sent + b.received) + ' total',
  }));
  return (
    <section style={layout.card} aria-label={title}>
      <div style={{ ...split, padding: spacing }}>
        <div style={row}>
          {['Browsers', 'Agents'].map((name, i) => (
            <button key={name} type="button" aria-pressed={name === title} onClick={() => setShowAgents(i === 1)}
              style={{ ...button, fontWeight: 600, ...(name === title && { color: c.accent, background: c.accentBg }) }}>
              {name} {i ? online.length : data.browsers.length}
            </button>
          ))}
        </div>
        <span style={{ ...faint, fontSize: mobile ? 11 : 12 }}>5s average</span>
      </div>
      <div style={{ ...grid, ...faint, padding: mobile ? '7px 12px' : '7px 18px', background: c.bgSubtle, fontSize: mobile ? 10.5 : 12 }}>
        <span style={{ textAlign: 'left' }}>{showAgents ? 'Agent' : 'Session'}</span>
        {!mobile && <span>{showAgents ? 'RTT' : 'Open tabs'}</span>}
        <span>To browser</span>
        <span>From browser</span>
      </div>
      {list.map((item, i) => (
        <div key={i} style={grid}>
          <div style={{ textAlign: 'left', overflowWrap: 'anywhere' }}>
            <div style={{ ...row, flexWrap: 'wrap', gap: 5 }}>
              <strong>{item.name}</strong>
              {item.current && <span style={{ color: c.accent, background: c.accentBg, fontSize: 11, borderRadius: radius.sm, padding: '2px 5px' }}>
                {mobile ? 'You' : 'This session'}
              </span>}
              {!mobile && <span style={faint}>{item.detail}</span>}
            </div>
            {mobile && <div style={{ ...faint, fontSize: 11, marginTop: 3 }}>{item.detail} / {item.middle}</div>}
            {item.total && <div style={{ ...faint, fontSize: 11, marginTop: 3 }}>{item.total}</div>}
          </div>
          {!mobile && <span style={faint}>{item.middle}</span>}
          <span>{bytes(item.rate?.sent_bps ?? 0)}/s</span>
          <span>{bytes(item.rate?.received_bps ?? 0)}/s</span>
        </div>
      ))}
      {!list.length && <div style={{ ...faint, padding: spacing }}>No connected {title.toLowerCase()}</div>}
    </section>
  );
}

export function HubActivity({ agents }: { agents: api.AgentInfo[] }) {
  const mobile = useIsMobile();
  const [hours, setHours] = useState<api.ActivityHours>(24);
  const { snapshot: data, error, retry } = useActivity(hours);
  const notice = { ...faint, padding: '9px 12px', borderRadius: radius.md };
  const online = agents.filter(a => a.status !== 'offline').length;
  return (
    <div style={{ ...layout.page, fontVariantNumeric: 'tabular-nums', color: c.text }}>
      <header style={{ ...layout.pageHeader, flexWrap: 'wrap', ...(mobile && { padding: '14px 16px 12px', gap: 8 }) }}>
        <div style={{ ...layout.pageHeaderText, flex: '1 0 auto' }}>
          <p style={layout.eyebrow}>Hub</p>
          <h2 style={layout.pageTitle}>Activity</h2>
        </div>
        {data && <div style={{ ...layout.headerBadge, color: c.textSecondary }}>
          <span style={{ ...layout.statusDot, background: error ? c.warning : online ? c.success : c.textMuted }} />
          {online} {online === 1 ? 'agent' : 'agents'} connected
          <span style={{ paddingLeft: 8, borderLeft: border }}>Up {elapsed(data.uptime_sec)}</span>
        </div>}
      </header>
      <div style={layout.scroll}>
        <div style={{ ...layout.stack, maxWidth: 940, padding: mobile ? '14px 10px 26px' : '20px 24px 30px', gap: 14 }}>
          {error && <div role="alert" style={{ ...notice, ...split, background: c.dangerBg }}>
            <span>{error}{data && ' Showing the last successful update.'}</span>
            <button onClick={retry} style={{ ...button, color: c.accent }}>Retry</button>
          </div>}
          {!data && !error && <span role="status" style={faint}>Loading activity…</span>}
          {data?.history_unavailable && <div role="alert" style={{ ...notice, background: c.warningBg }}>
            History storage is unavailable. Live data stays in memory while the Hub retries.
          </div>}
          {data && <>
            <section style={layout.card} aria-label="Traffic">
              <div style={{ display: 'grid', gridTemplateColumns: mobile ? '1fr 1fr' : 'repeat(4, 1fr)', rowGap: 16, padding: '17px 0', borderBottom: border }}>
                <Metric label="To browsers" value={data.rate.sent_bps} speed="out" mobile={mobile} />
                <Metric label="From browsers" value={data.rate.received_bps} speed="in" mobile={mobile} />
                <Metric label="Sent in 24h" value={data.sent_24h} mobile={mobile} />
                <Metric label="Received in 24h" value={data.received_24h} mobile={mobile} />
              </div>
              <div style={{ ...split, padding: mobile ? '12px 12px 4px' : '14px 18px 6px' }}>
                <div style={row}>
                  <h3 style={layout.cardTitle}>Traffic</h3>
                  <span style={{ ...faint, fontSize: 11 }}>{hours === 1 ? 1 : hours === 6 ? 5 : 15} min per bar</span>
                </div>
                <div style={{ ...row, gap: 2, padding: 2, borderRadius: radius.md, background: c.bgMuted }}>
                  {([1, 6, 24] as const).map(h => (
                    <button type="button" key={h} aria-pressed={h === hours} onClick={() => setHours(h)}
                      style={{ ...button, ...(h === hours && { background: c.surface, color: c.accent, boxShadow: shadow.xs }) }}>{h}h</button>
                  ))}
                </div>
              </div>
              {data.hours === hours ? <Chart key={hours} data={data} mobile={mobile} />
                : <div style={{ ...faint, padding: 24 }}>{error ? 'History unavailable' : 'Loading history…'}</div>}
            </section>
            <Connections data={data} agents={agents} mobile={mobile} />
            <div style={{ ...faint, lineHeight: 1.55, fontSize: 11.5 }}>
              The Hub counts file previews, downloads, temporary uploads and Web forwards.
              {' '}Canceled downloads include bytes already passed to HTTP, even if the browser received less.
              {' '}Gray intervals have no samples. Tab counts are estimated from live event streams.
            </div>
          </>}
        </div>
      </div>
    </div>
  );
}
