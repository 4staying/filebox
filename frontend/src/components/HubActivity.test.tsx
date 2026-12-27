import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getHubActivity, type ActivityHours, type HubActivitySnapshot } from '../api/client';
import { settingsLayout } from '../theme';
import { HubActivity } from './HubActivity';

vi.mock('../api/client', () => ({ getHubActivity: vi.fn(), friendlyMessage: () => 'Network failure' }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const button = (name: string) => [...host.querySelectorAll('button')].find(el => el.textContent === name)!;
const slider = () => host.querySelector<HTMLDivElement>('[role="slider"]')!;

function snapshot(hours: ActivityHours): HubActivitySnapshot {
  return {
    hours, start: 0, now: hours * 3600, uptime_sec: 300, history_unavailable: false,
    rate: { sent_bps: 1500, received_bps: 0 }, sent_24h: 6_000_000, received_24h: 90,
    browsers: [{ current: true, browser: 'Safari', os: 'iOS', username: 'admin', tabs: 2,
      since: 0, sent: 1500, received: 90, sent_bps: 1500, received_bps: 0 }],
    agents: {},
    buckets: Array.from({ length: hours === 24 ? 96 : hours === 6 ? 72 : 60 }, (_, i) => ({
      file_in: 0, file_out: i === 3 ? 2400 : 0, web_in: i === 3 ? 40 : 0,
      web_out: 0, observed_s: i === 2 ? 0 : 60,
    })),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  host = document.createElement('div');
  root = createRoot(host);
  vi.mocked(getHubActivity).mockImplementation(async hours => snapshot(hours));
});

afterEach(() => {
  act(() => root.unmount());
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it('explains the Hub accounting boundary for canceled downloads', async () => {
  await act(async () => { root.render(<HubActivity agents={[]} />); });
  expect(host.textContent).toContain('Canceled downloads include bytes already passed to HTTP');
});

it('keeps the Settings-style header and Hub status outside the scrolling activity cards', async () => {
  await act(async () => { root.render(<HubActivity agents={[]} />); });
  const header = host.querySelector('header')!;
  const scroll = header.nextElementSibling as HTMLElement;
  expect(header.parentElement).toBe(host.firstElementChild);
  expect(header.textContent).toContain('0 agents connected');
  expect(header.textContent).toContain('Up 5m');
  const reference = document.createElement('header');
  Object.assign(reference.style, settingsLayout.pageHeader);
  expect(header.style.background).toBe(reference.style.background);
  expect(header.style.borderBottom).toBe(reference.style.borderBottom);
  expect(scroll.style.overflow).toBe(settingsLayout.scroll.overflow);
  expect(scroll.contains(slider())).toBe(true);
});

it('inspects a peak and a gap, changes resolution and retains 24-hour totals', async () => {
  await act(async () => { root.render(<HubActivity agents={[]} />); });
  expect(host.textContent).toContain('This session');
  expect(slider().getAttribute('aria-valuenow')).toBe('3');
  expect(slider().getAttribute('aria-valuetext')).toContain('Files 2.4 KB, Web forwards 40 B');
  act(() => { slider().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })); });
  expect(slider().getAttribute('aria-valuetext')).toContain('No samples');
  await act(async () => { button('1h').click(); });
  expect(slider().getAttribute('aria-valuemax')).toBe('59');
  expect(host.textContent).toContain('6 MB');
});

it('cancels obsolete reads and stops polling while hidden', async () => {
  let finish!: (data: HubActivitySnapshot) => void;
  await act(async () => { root.render(<HubActivity agents={[]} />); });
  vi.mocked(getHubActivity).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await act(async () => vi.advanceTimersByTimeAsync(5000));
  const signal = vi.mocked(getHubActivity).mock.calls[1][1];
  await act(async () => { button('6h').click(); });
  expect(signal.aborted).toBe(true);
  await act(async () => finish(snapshot(24)));
  expect(slider().getAttribute('aria-valuemax')).toBe('71');
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  document.dispatchEvent(new Event('visibilitychange'));
  await act(async () => vi.advanceTimersByTimeAsync(15000));
  expect(getHubActivity).toHaveBeenCalledTimes(3);
  hidden.mockReturnValue(false);
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  expect(getHubActivity).toHaveBeenCalledTimes(4);
});

it('shows disk degradation separately from a stale response and recovers on retry', async () => {
  vi.mocked(getHubActivity).mockResolvedValueOnce({ ...snapshot(24), history_unavailable: true })
    .mockRejectedValueOnce(new Error());
  await act(async () => { root.render(<HubActivity agents={[]} />); });
  expect(host.textContent).toContain('History storage is unavailable');
  await act(async () => vi.advanceTimersByTimeAsync(5000));
  expect(host.textContent).toContain('Showing the last successful update');
  expect(host.textContent).toContain('Safari');
  await act(async () => { button('Retry').click(); });
  expect(host.querySelector('[role="alert"]')).toBeNull();
});
