import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as api from '../api/client';
import { PortsView } from './PortsView';

vi.mock('../api/client', async (original) => ({
  ...await original<typeof api>(), addForward: vi.fn(), deleteForward: vi.fn(), setForwardPrefix: vi.fn(),
  getSwitchboard: vi.fn(), updateSwitchboard: vi.fn(),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const agent: api.AgentInfo = {
  id: 'a1', name: 'Agent', status: 'online', last_seen: 0, rtt_ms: null, inflight: 0,
  resource_revision: 0, pending_resource_update: false, last_config_error: null,
  roots: [], collections: [], collections_revision: 0, pending_collections_update: false,
  capabilities: { port_forward: true }, forwards: [], forwards_revision: 0, pending_forwards_update: false,
};
let host: HTMLDivElement;
let root: Root;
const refresh = vi.fn();
const width = window.innerWidth;

beforeEach(() => {
  vi.resetAllMocks();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  vi.mocked(api.addForward).mockResolvedValue({ ok: true, state: 'applied' });
  vi.mocked(api.deleteForward).mockResolvedValue({ ok: true, state: 'applied' });
  vi.mocked(api.setForwardPrefix).mockResolvedValue({ ok: true, state: 'applied' });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.removeItem('filebox:spa-ports:a1');
  window.innerWidth = width;
  vi.restoreAllMocks();
});
async function render(value = agent) {
  await act(async () => root.render(<PortsView key={value.id} agent={value} onRefresh={refresh} />));
}
function input(label: string, value: string) {
  const field = host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function submit() {
  await act(async () => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
}

function webMode(name?: string) {
  const label = name ? `Web mode for ${name}` : 'Web mode';
  return host.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!;
}
function chooseMode(value: 'standard' | 'spa', name?: string) {
  const select = webMode(name);
  act(() => {
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

it.each([false, undefined])('explains unavailable capability %s without showing controls', async (capability) => {
  await render({ ...agent, capabilities: { port_forward: capability } });
  expect(host.textContent).toContain('Port forwarding is unavailable');
  expect(host.textContent).not.toContain('FILEBOX_AGENT');
  expect(host.querySelector('form')).toBeNull();
});

it('shows an empty state and adds an optional default name', async () => {
  await render();
  expect(host.textContent).toContain('No ports yet');
  expect(host.textContent).not.toContain('trusted_ports');
  expect(host.textContent).toContain('Only forward apps you trust');
  expect(host.textContent).toContain('Hub origin');
  expect(host.textContent).toContain('running code and writing files');
  expect(host.textContent).toContain('Anyone signed in to this Hub');
  expect(host.textContent).not.toContain('Allowed ports');
  input('Port', '9001');
  await submit();
  expect(api.addForward).toHaveBeenCalledExactlyOnceWith('a1', { port: 9001, name: 'Port 9001' });
  expect(refresh).toHaveBeenCalledOnce();
  expect(host.querySelector('input')?.value).toBe('');
});

it.each(['', '0', '65536', '1.5'])('validates invalid port %j without sending', async (port) => {
  await render();
  input('Port', port);
  await submit();
  expect(api.addForward).not.toHaveBeenCalled();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('1 to 65535');
});

it.each(['1', '65535'])('accepts boundary port %s and trims the supplied name', async (port) => {
  await render();
  input('Port', port);
  input('Name (optional)', ' Notebook ');
  await submit();
  expect(api.addForward).toHaveBeenCalledWith('a1', { port: Number(port), name: 'Notebook' });
});

it('lists safe new-tab links, copies an absolute link and deletes the selected port', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  await render({ ...agent, forwards: [{ port: 9001, name: 'Python', trusted: true }, { port: 8888, name: 'Notebook', trusted: true }] });
  const link = host.querySelector('a')!;
  expect(link.getAttribute('href')).toBe('/_fwd/a1/9001/');
  expect(link.target).toBe('_blank');
  expect(link.rel).toContain('noopener');
  expect(host.textContent).toContain(':8888');
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Copy link for Python"]')!.click());
  expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/_fwd/a1/9001/`);
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Delete Notebook"]')!.click());
  expect(api.deleteForward).toHaveBeenCalledExactlyOnceWith('a1', 8888);
});

it('saves the selected web mode only after adding the port and resets the draft', async () => {
  await render();
  input('Port', '9001');
  expect(webMode().value).toBe('standard');
  chooseMode('spa');
  vi.mocked(api.addForward).mockRejectedValueOnce({ message: 'Try again' });
  await submit();
  expect(webMode().value).toBe('spa');
  expect(localStorage.getItem('filebox:spa-ports:a1')).toBeNull();
  await submit();
  expect(api.addForward).toHaveBeenLastCalledWith('a1', { port: 9001, name: 'Port 9001' });
  expect(webMode().value).toBe('standard');
  await render({ ...agent, forwards: [{ port: 9001, name: 'App', trusted: true }] });
  expect(webMode('App').value).toBe('spa');
  expect(host.querySelector('a')?.getAttribute('href')).toBe('/_fwd/a1/9001/__filebox_spa/');
  chooseMode('standard', 'App');
  expect(host.querySelector('a')?.getAttribute('href')).toBe('/_fwd/a1/9001/');
  expect(api.setForwardPrefix).not.toHaveBeenCalled();
});

it('scopes SPA mode to one local forward and preserves the real base path', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  const app = { port: 9001, name: 'App', trusted: true };
  const value = { ...agent, forwards: [app, { ...app, port: 8888, name: 'Other' }] };
  const links = () => Array.from(host.querySelectorAll('a'), link => link.getAttribute('href'));
  await render(value);
  chooseMode('spa', 'App');
  expect(links()).toEqual(['/_fwd/a1/9001/__filebox_spa/', '/_fwd/a1/8888/']);
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Copy link for App"]')!.click());
  expect(writeText).toHaveBeenLastCalledWith(window.location.origin + links()[0]);
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Copy base path for App"]')!.click());
  expect(writeText).toHaveBeenLastCalledWith('/_fwd/a1/9001/');
  await render({ ...value, id: 'a2' });
  expect(links()[0]).toBe('/_fwd/a2/9001/');
  await render(value);
  expect(links()[0]).toBe('/_fwd/a1/9001/__filebox_spa/');
  await render({ ...value, forwards: [{ ...app, keep_prefix: true }] });
  expect(webMode('App').disabled).toBe(true);
  expect(webMode('App').value).toBe('prefix');
  expect(links()[0]).toBe('/_fwd/a1/9001/');
  expect(api.setForwardPrefix).not.toHaveBeenCalled();
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Delete App"]')!.click());
  await render(value);
  expect(links()[0]).toBe('/_fwd/a1/9001/');
});

it('rejects duplicate ports and retains the draft on Agent rejection', async () => {
  await render({ ...agent, forwards: [{ port: 9001, name: 'Python' }] });
  input('Port', '9001');
  await submit();
  expect(api.addForward).not.toHaveBeenCalled();
  expect(host.textContent).toContain('already listed');
  vi.mocked(api.addForward).mockRejectedValue({ message: 'Cannot persist forward list' });
  input('Port', '9002');
  await submit();
  expect(host.querySelector('[role="alert"]')?.textContent).toBe('Cannot persist forward list');
  expect(host.querySelector('input')?.value).toBe('9002');
  expect(refresh).toHaveBeenCalledOnce();
});

it.each([false, undefined])('disables untrusted or legacy forwards (%s) without displaying an allowed-ports policy', async (trusted) => {
  await render({ ...agent, forwards: [{ port: 9001, name: 'App', trusted }] });
  expect(host.textContent).toContain('Not trusted by agent');
  expect(host.querySelector('a')).toBeNull();
  const open = Array.from(host.querySelectorAll('button')).find((button) => button.textContent === 'Open');
  expect(open?.disabled).toBe(true);
  expect(host.textContent).not.toContain('Allowed ports');
  await render({ ...agent, forwards: [{ port: 9001, name: 'App', trusted: true }] });
  expect(host.textContent).not.toContain('Not trusted by agent');
  expect(host.querySelector('a')?.getAttribute('href')).toBe('/_fwd/a1/9001/');
});

it('shows the Agent trust rejection and retains the add draft', async () => {
  const message = "Port 9002 is not trusted by this agent; add it to the agent's trusted_ports.";
  vi.mocked(api.addForward).mockRejectedValue({ error: 'port_not_trusted', message });
  await render();
  input('Port', '9002');
  await submit();
  expect(api.addForward).toHaveBeenCalledExactlyOnceWith('a1', { port: 9002, name: 'Port 9002' });
  expect(host.querySelector('[role="alert"]')?.textContent).toBe(message);
  expect(host.querySelector<HTMLInputElement>('[aria-label="Port"]')?.value).toBe('9002');
});

it('reports clipboard failures instead of claiming the link was copied', async () => {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: vi.fn().mockRejectedValue(new Error('Denied')) } });
  await render({ ...agent, forwards: [{ port: 9001, name: 'Python' }] });
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Copy link for Python"]')!.click());
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('Could not copy the link');
});

it('shows pending/offline without a pre-existing config error, then updates from refreshed Agent metadata', async () => {
  const forwards = [{ port: 9001, name: 'Python', trusted: true }];
  await render({ ...agent, forwards, status: 'offline', pending_forwards_update: true, last_config_error: 'Rejected config' });
  expect(host.textContent).toContain('Changes will sync on reconnect');
  expect(host.textContent).not.toContain('Rejected config');
  expect(host.querySelector('a')).toBeNull();
  await render({ ...agent, forwards, pending_forwards_update: true });
  expect(host.textContent).toContain('Pending sync');
  await render({ ...agent, forwards, forwards_revision: 1 });
  expect(host.querySelector('[role="status"]')).toBeNull();
  expect(host.querySelector('a')).not.toBeNull();
});

it('queues offline edits, disables mutations while saving, and resets the form for another Agent', async () => {
  let finish!: (response: api.DesiredStateResponse) => void;
  vi.mocked(api.addForward).mockReturnValue(new Promise((resolve) => { finish = resolve; }));
  await render({ ...agent, status: 'offline' });
  input('Port', '9001');
  await submit();
  expect(host.querySelector('input')?.disabled).toBe(true);
  expect(host.textContent).toContain('Saving…');
  await act(async () => finish({ ok: true, state: 'pending_agent_reconnect' }));
  expect(refresh).toHaveBeenCalledOnce();
  input('Name (optional)', 'Draft');
  await render({ ...agent, id: 'a2' });
  expect(host.querySelector<HTMLInputElement>('[aria-label="Name (optional)"]')?.value).toBe('');
});

it('keeps compact wrapping controls and a scrollable view on mobile', async () => {
  window.innerWidth = 375;
  const name = 'A very long local service name';
  const forwards = [{ port: 9001, name, trusted: true }];
  await render({ ...agent, forwards });
  expect(host.querySelector('section')?.style.padding).toBe('16px');
  expect(host.querySelector('section')?.style.overflowY).toBe('auto');
  expect(host.querySelector('form')?.style.flexWrap).toBe('wrap');
  expect(webMode().style.height).toBe('28px');
  expect(host.querySelector<HTMLButtonElement>('button[type="submit"]')?.style.height).toBe(webMode().style.height);
  const height = webMode(name).style.height;
  expect(height).toBe('24px');
  expect(host.querySelector('a')?.style.height).toBe(height);
  for (const label of [`Copy link for ${name}`, `Delete ${name}`]) {
    expect(host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)?.style.height).toBe(height);
  }
  await render({ ...agent, forwards, status: 'offline' });
  expect(host.querySelector<HTMLButtonElement>('button[title="Agent offline"]')?.style.height).toBe(height);
});

it('adds a configured base path from Advanced and resets its checkbox on success', async () => {
  await render();
  expect(host.querySelector('details summary')?.textContent).toBe('Advanced');
  input('Port', '8888');
  chooseMode('spa');
  await act(async () => host.querySelector<HTMLInputElement>('details input[type="checkbox"]')!.click());
  expect(webMode().disabled).toBe(true);
  expect(webMode().value).toBe('prefix');
  await submit();
  expect(api.addForward).toHaveBeenCalledWith('a1', { port: 8888, name: 'Port 8888', keep_prefix: true });
  expect(localStorage.getItem('filebox:spa-ports:a1')).toBeNull();
  expect(webMode().disabled).toBe(false);
  expect(host.querySelector<HTMLInputElement>('details input[type="checkbox"]')?.checked).toBe(false);
});

it('toggles existing base paths, copies the prefix, and reflects rejection without losing the current value', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  await render({ ...agent, forwards: [{ port: 9001, name: 'Python', keep_prefix: true }] });
  const toggle = host.querySelector<HTMLInputElement>('[aria-label="App uses this base path for Python"]')!;
  expect(toggle.checked).toBe(true);
  await act(async () => toggle.click());
  expect(api.setForwardPrefix).toHaveBeenCalledExactlyOnceWith('a1', 9001, false);
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Copy base path for Python"]')!.click());
  expect(writeText).toHaveBeenCalledWith('/_fwd/a1/9001/');
  vi.mocked(api.setForwardPrefix).mockRejectedValue({ message: 'Cannot persist base path' });
  await act(async () => toggle.click());
  expect(toggle.checked).toBe(true);
  expect(host.querySelector('[role="alert"]')?.textContent).toBe('Cannot persist base path');
});

it('keeps row errors local and clears clipboard failures after a successful retry', async () => {
  const writeText = vi.fn().mockRejectedValueOnce(new Error('Denied')).mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  await render({ ...agent, forwards: [{ port: 9001, name: 'Python', trusted: true }] });
  const copy = host.querySelector<HTMLButtonElement>('[aria-label="Copy base path for Python"]')!;
  await act(async () => copy.click());
  expect(host.querySelector('form [role="alert"]')).toBeNull();
  expect(host.querySelector('[role="alert"]')?.textContent).toBe('Could not copy the base path.');
  await act(async () => copy.click());
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

it('allows drafting during row saves without claiming the add form is saving', async () => {
  let finish!: (response: api.DesiredStateResponse) => void;
  vi.mocked(api.deleteForward).mockReturnValue(new Promise((resolve) => { finish = resolve; }));
  await render({ ...agent, forwards: [{ port: 9001, name: 'Python', trusted: true }] });
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Delete Python"]')!.click());
  expect(host.querySelector<HTMLInputElement>('[aria-label="Port"]')?.disabled).toBe(false);
  expect(host.querySelector('form button')?.textContent).toBe('Add port');
  input('Port', '9002');
  await submit();
  expect(api.addForward).not.toHaveBeenCalled();
  await act(async () => finish({ ok: true, state: 'applied' }));
  expect(host.querySelector<HTMLInputElement>('[aria-label="Port"]')?.value).toBe('9002');
});

it('previews the canonical base path and does not preview invalid ports', async () => {
  await render();
  input('Port', '009001');
  expect(host.querySelector('details code')?.textContent).toBe('/_fwd/a1/9001/');
  input('Port', '65536');
  expect(host.querySelector('details code')?.textContent).toBe('/_fwd/a1/<port>/');
});

it('does not duplicate a rejection echoed through Agent metadata', async () => {
  vi.mocked(api.addForward).mockRejectedValue({ message: 'Rejected port' });
  await render();
  input('Port', '9001');
  await submit();
  await render({ ...agent, last_config_error: 'Rejected port' });
  expect(host.querySelectorAll('[role="alert"]')).toHaveLength(1);
  expect(host.querySelector('form [role="alert"]')?.textContent).toBe('Rejected port');
});

it('dismisses an add error and its metadata echo', async () => {
  vi.mocked(api.addForward).mockRejectedValue({ message: 'Rejected port' });
  await render();
  input('Port', '9001');
  await submit();
  await render({ ...agent, last_config_error: 'Rejected port' });
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Dismiss error"]')!.click());
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

it('dismisses a row error without removing the row', async () => {
  vi.mocked(api.setForwardPrefix).mockRejectedValue({ message: 'Cannot save prefix' });
  await render({ ...agent, forwards: [{ port: 9001, name: 'Python', trusted: true }] });
  await act(async () => host.querySelector<HTMLInputElement>('[aria-label="App uses this base path for Python"]')!.click());
  expect(host.querySelector('[role="alert"]')?.textContent).toBe('Cannot save prefix');
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Dismiss error"]')!.click());
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(host.querySelector('[aria-label="Delete Python"]')).not.toBeNull();
});

it.each(['Port', 'Name (optional)'])('clears the add error when editing %s without exposing its metadata echo', async (field) => {
  vi.mocked(api.addForward).mockRejectedValue({ message: 'Rejected port' });
  await render();
  input('Port', '9001');
  await submit();
  await render({ ...agent, last_config_error: 'Rejected port' });
  input(field, field === 'Port' ? '9002' : 'Draft');
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

it('ignores pre-existing config errors on mount and after remount', async () => {
  const value = { ...agent, last_config_error: 'Old rejection' };
  await render(value);
  expect(host.querySelector('[role="alert"]')).toBeNull();
  await act(async () => root.render(null));
  await render(value);
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

it('shows a newly arriving error once, allows dismissal, and shows a different arrival', async () => {
  const value = { ...agent, last_config_error: 'Old rejection' };
  await render(value);
  await render({ ...value, last_config_error: 'New rejection' });
  expect(host.querySelector('[role="alert"]')?.textContent).toBe('New rejection');
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Dismiss error"]')!.click());
  await render({ ...value, last_config_error: 'New rejection', rtt_ms: 5 });
  expect(host.querySelector('[role="alert"]')).toBeNull();
  await render({ ...value, last_config_error: 'Another rejection' });
  expect(host.querySelector('[role="alert"]')?.textContent).toBe('Another rejection');
});

it('does not retain local or async notices across remounts', async () => {
  vi.mocked(api.addForward).mockRejectedValue({ message: 'Rejected port' });
  await render();
  input('Port', '9001');
  await submit();
  expect(host.querySelector('form [role="alert"]')?.textContent).toBe('Rejected port');
  await act(async () => root.render(null));
  await render({ ...agent, last_config_error: 'Rejected port' });
  expect(host.querySelector('[role="alert"]')).toBeNull();
  await render({ ...agent, last_config_error: 'Async rejection' });
  expect(host.querySelector('[role="alert"]')?.textContent).toBe('Async rejection');
  await act(async () => root.render(null));
  await render({ ...agent, last_config_error: 'Async rejection' });
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

it('does not redisplay a late metadata echo after the local error was dismissed', async () => {
  vi.mocked(api.addForward).mockRejectedValue({ message: 'Rejected port' });
  await render();
  input('Port', '9001');
  await submit();
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Dismiss error"]')!.click());
  await render({ ...agent, last_config_error: 'Rejected port' });
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

it('clears an arriving agent error when last_config_error resets to null and disables native form validation', async () => {
  await render();
  expect(host.querySelector('form')?.noValidate).toBe(true);
  await render({ ...agent, last_config_error: 'New rejection' });
  expect(host.querySelector('[role="alert"]')?.textContent).toBe('New rejection');
  await render({ ...agent, last_config_error: null });
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

it('opens forwarded ports in the same window when running in standalone PWA mode', async () => {
  const originalMatchMedia = window.matchMedia;
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string) => ({
      matches: query === '(display-mode: standalone)',
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
  });
  try {
    await render({ ...agent, forwards: [{ port: 9001, name: 'App', trusted: true }] });
    const link = host.querySelector('a')!;
    expect(link.getAttribute('href')).toBe('/_fwd/a1/9001/');
    expect(link.getAttribute('target')).toBeNull();
  } finally {
    Object.defineProperty(window, 'matchMedia', { configurable: true, value: originalMatchMedia });
  }
});

const localAgent = { ...agent, capabilities: { port_forward: true, switchboard: true } };
const outlet: api.OutletStatus = {
  port: 12480, target: 3000, listen_error: null, reachable: true, active: 2,
  previous: 1, total: 5, failed: 0, bytes_up: 64, bytes_down: 512,
};

async function clickButton(label: string) {
  const button = [...host.querySelectorAll('button')].find(b => b.textContent === label || b.getAttribute('aria-label') === label);
  expect(button, label).toBeDefined();
  await act(async () => button!.click());
}

it.each(['Android', 'iPhone'])('keeps both Ports tabs compact through focus and editing on %s', async device => {
  window.innerWidth = 375;
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(device);
  vi.mocked(api.getSwitchboard).mockResolvedValue({ revision: 1, outlets: [outlet] });
  await render({ ...localAgent, forwards: [{ name: 'Notebook', port: 8888, trusted: true }] });

  function checkField(label: string, height = '28px') {
    const field = host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
    const scale = Number(field.style.transform.match(/scale\(([\d.]+)\)/)?.[1] ?? 1);
    expect(parseFloat(field.style.fontSize) * scale, label).toBe(12.5);
    expect(field.style.fontWeight).toBe('400');
    expect(field.style.fontFamily).not.toContain('mono');
    expect(field.parentElement?.style.height).toBe(height);
    for (const button of field.form!.querySelectorAll('button')) {
      expect(button.style.height, button.textContent ?? label).toBe(height);
    }
    return field;
  }

  checkField('Port');
  checkField('Name (optional)');
  await clickButton('Switchboard');
  await clickButton('Add outlet');
  checkField('Fixed port');
  checkField('Target port');
  checkField('New target for 12480', '24px');
  await clickButton('Edit fixed port 12480');
  const edit = checkField('Fixed port for 12480', '24px');
  expect(document.activeElement).toBe(edit);
  expect(edit.selectionStart).toBe(0);
  expect(edit.selectionEnd).toBe(5);
  await act(async () => edit.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  checkField('New target for 12480', '24px');
});

it('keeps Web forwards separate and reserves an automatically chosen local outlet', async () => {
  vi.mocked(api.getSwitchboard).mockResolvedValue({ revision: 0, outlets: [] });
  vi.mocked(api.updateSwitchboard).mockResolvedValue({ revision: 1, outlets: [outlet] });
  await render(localAgent);
  expect(api.getSwitchboard).not.toHaveBeenCalled();
  input('Port', '9876');
  await clickButton('Switchboard');
  input('Target port', '3000');
  await submit();
  expect(api.updateSwitchboard).toHaveBeenCalledWith('a1', 0, { kind: 'reserve', target: 3000 }, expect.any(AbortSignal));
  expect(host.textContent).toContain('127.0.0.1:12480');
  expect(host.textContent).toContain('1 on prior routes');
  expect(host.querySelector('a')).toBeNull();
  expect(api.addForward).not.toHaveBeenCalled();
  await clickButton('Web forwarding');
  expect(host.querySelector<HTMLInputElement>('[aria-label="Port"]')?.value).toBe('9876');
});

it('opens Switchboard directly when Web forwarding is disabled and follows capability changes', async () => {
  vi.mocked(api.getSwitchboard).mockResolvedValue({ revision: 1, outlets: [outlet] });
  const localOnly = { ...agent, capabilities: { port_forward: false, switchboard: true } };
  await render(localOnly);
  expect(host.querySelector('h2')?.textContent).toBe('Switchboard');
  expect(host.querySelector('[role=tablist]')).toBeNull();
  expect(host.querySelector('article')).not.toBeNull();
  expect(host.querySelector('[aria-label="Port"]')).toBeNull();
  expect(host.textContent).not.toContain('unavailable');
  expect(api.getSwitchboard).toHaveBeenCalledOnce();
  await render(agent);
  expect(host.querySelector('article')).toBeNull();
  expect(host.querySelector('[aria-label="Port"]')).not.toBeNull();
  await render({ ...localOnly, status: 'offline' });
  expect(host.textContent).toContain('Agent offline');
  expect(api.getSwitchboard).toHaveBeenCalledOnce();
});

it('ignores all Web records for shortcuts and lets the Agent decide whether a historical port is available', async () => {
  vi.mocked(api.getSwitchboard).mockResolvedValue({ revision: 1, outlets: [outlet] });
  const saved = { ...outlet, port: 48698, target: 4321 };
  vi.mocked(api.updateSwitchboard).mockResolvedValue({ revision: 2, outlets: [outlet, saved] });
  await render({ ...localAgent, pending_forwards_update: true, forwards: [
    { name: 'Web app', port: 48697, trusted: true },
    { name: 'Historical', port: 48698, trusted: false },
    { name: 'Pending', port: 48699 },
  ] });
  await clickButton('Switchboard');
  expect(host.querySelector('[title^="Route "]')).toBeNull();
  expect(host.textContent).not.toMatch(/Web app|Historical|Pending|4869[789]/);
  await clickButton('Add outlet');
  input('Fixed port', '48698');
  input('Target port', '4321');
  await submit();
  expect(api.updateSwitchboard).toHaveBeenCalledWith('a1', 1,
    { kind: 'reserve', port: 48698, target: 4321 }, expect.any(AbortSignal));
  expect(host.querySelector('[title="Route 12480 to 4321"]')).not.toBeNull();
  expect(api.addForward).not.toHaveBeenCalled();
  expect(api.deleteForward).not.toHaveBeenCalled();
});

it('never suggests an unavailable saved target even after disconnecting it', async () => {
  const blocked = { ...outlet, port: 12481, target: 48697, listen_error: 'Port unavailable.' };
  vi.mocked(api.getSwitchboard).mockResolvedValue({ revision: 1, outlets: [outlet, blocked] });
  vi.mocked(api.updateSwitchboard).mockResolvedValue({ revision: 2,
    outlets: [outlet, { ...blocked, listen_error: null, target: null }] });
  await render(localAgent);
  await clickButton('Switchboard');
  expect(host.querySelector('[title="Route 12480 to 48697"]')).toBeNull();
  expect(host.querySelector('[aria-label="Check target 48697"]')).toBeNull();
  const card = host.querySelector('[aria-label="Outlet 12481"]')!;
  const clear = [...card.querySelectorAll('button')].find(button => button.textContent === 'Disconnect');
  await act(async () => clear!.click());
  expect(api.updateSwitchboard).toHaveBeenCalledWith('a1', 1,
    { kind: 'disconnect', port: 12481 }, expect.any(AbortSignal));
  expect(host.querySelector('[title$="to 48697"]')).toBeNull();
  expect(host.querySelector('[aria-label="New target for 12481"]')).not.toBeNull();
});

it('blocks collisions in both outlet fields and keeps the route intact on rejection', async () => {
  vi.mocked(api.getSwitchboard).mockResolvedValue({ revision: 4, outlets: [outlet] });
  vi.mocked(api.updateSwitchboard).mockRejectedValue({ message: 'Port unavailable on this Agent.' });
  await render({ ...localAgent, forwards: [{ name: 'IDE', port: 8000 }] });
  await clickButton('Switchboard');
  for (const invalid of ['12480', 'host:1234', '0', '65536']) {
    input('New target for 12480', invalid);
    await submit();
    expect(host.querySelector('[role=alert]')).not.toBeNull();
  }
  await clickButton('Add outlet');
  input('Fixed port', '3000');
  await submit();
  expect(api.updateSwitchboard).not.toHaveBeenCalled();
  input('Fixed port', '8500');
  await submit();
  expect(api.updateSwitchboard).toHaveBeenCalledOnce();
  expect(host.querySelector('[role=alert]')?.textContent).toContain('Port unavailable on this Agent.');
  expect(host.textContent).toContain('127.0.0.1:12480');
});

it('rewires to a custom port, reuses a recent target, unplugs, then confirms release', async () => {
  vi.mocked(api.getSwitchboard).mockResolvedValue({ revision: 3, outlets: [outlet] });
  const update = vi.mocked(api.updateSwitchboard);
  update.mockResolvedValueOnce({ revision: 4, outlets: [{ ...outlet, target: 5173 }] })
    .mockResolvedValueOnce({ revision: 5, outlets: [outlet] })
    .mockResolvedValueOnce({ revision: 6, outlets: [{ ...outlet, target: null }] })
    .mockResolvedValueOnce({ revision: 7, outlets: [] });
  await render(localAgent);
  await clickButton('Switchboard');
  input('New target for 12480', '5173');
  await submit();
  await clickButton('3000');
  await clickButton('Disconnect');
  expect(host.textContent).toContain('Unplugged');
  expect(host.textContent).toContain('127.0.0.1:12480');
  await clickButton('Release outlet 12480');
  expect(update).toHaveBeenCalledTimes(3);
  await clickButton('Release');
  expect(update.mock.calls.map(([, rev, action]) => [rev, action])).toEqual([
    [3, { kind: 'connect', port: 12480, target: 5173 }],
    [4, { kind: 'connect', port: 12480, target: 3000 }],
    [5, { kind: 'disconnect', port: 12480 }],
    [6, { kind: 'release', port: 12480 }],
  ]);
  expect(host.querySelector('article')).toBeNull();
});

it('never sends an offline switchboard edit or polls legacy Agents', async () => {
  await render();
  expect(host.querySelector('[role=tablist]')).toBeNull();
  await render({ ...localAgent, status: 'offline' });
  await clickButton('Switchboard');
  expect(host.textContent).toContain('Agent offline');
  expect(host.querySelector('form')).toBeNull();
  expect(api.getSwitchboard).not.toHaveBeenCalled();
});

it('keeps Add outlet visible after three ports and lets the user edit the fourth fixed port', async () => {
  const outlets = [12480, 12481, 12482, 12483].map(port => ({ ...outlet, port }));
  vi.mocked(api.getSwitchboard).mockResolvedValue({ revision: 3, outlets: outlets.slice(0, 3) });
  const update = vi.mocked(api.updateSwitchboard);
  update.mockResolvedValueOnce({ revision: 4, outlets })
    .mockRejectedValueOnce({ message: 'Port already in use.' })
    .mockResolvedValueOnce({ revision: 5, outlets: [...outlets.slice(0, 3), { ...outlet, port: 12500 }] });
  await render(localAgent);
  await clickButton('Switchboard');
  await clickButton('Add outlet');
  input('Fixed port', '12483');
  input('Target port', '3000');
  await submit();
  expect(host.querySelectorAll('article')).toHaveLength(4);
  await clickButton('Edit fixed port 12483');
  const submitEdit = async () => {
    await act(async () => host.querySelector('[aria-label="Outlet 12483"] form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
  };
  input('Fixed port for 12483', '12482');
  await submitEdit();
  expect(update).toHaveBeenCalledOnce();
  input('Fixed port for 12483', '12490');
  await submitEdit();
  expect(host.querySelector('[aria-label="Outlet 12483"] [role=alert]')?.textContent).toContain('Port already in use.');
  input('Fixed port for 12483', '12500');
  await submitEdit();
  expect(update).toHaveBeenLastCalledWith('a1', 4, { kind: 'rebind', port: 12483, new_port: 12500 }, expect.any(AbortSignal));
  expect(host.querySelector('[aria-label="Outlet 12500"]')?.textContent).toContain(':3000');
  expect(host.textContent).toContain('Add outlet');
});
