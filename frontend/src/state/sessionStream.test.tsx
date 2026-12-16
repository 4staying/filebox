import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import * as api from '../api/client';
import { useSse } from './events';
import { rotateSession } from './sessionScope';
import { useSession } from './session';

it('ignores a late 401 from the previous session even if fetch ignores abort', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('EventSource', class extends EventTarget { close() {} });
  let finish!: (res: Response) => void;
  let signal!: AbortSignal;
  let mints = 0;
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (path === '/api/access-tokens' && ++mints === 1) {
      signal = init.signal!;
      return new Promise<Response>(resolve => { finish = resolve; });
    }
    if (path === '/api/health') return Response.json({ hub: { cookie_suffix: '12345678' } });
    if (path === '/api/agents') return Response.json([]);
    return Response.json({ ok: true, token: 'new', expires_in_sec: 1800, csrf_token: 'test' });
  });
  let current!: ReturnType<typeof useSession>;
  function Harness() {
    current = useSession();
    useSse(() => {}, current.loggedIn === true);
    return <>{String(current.loggedIn)}</>;
  }
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () => root.render(<Harness />));
    expect(host.textContent).toBe('true');
    await act(async () => current.logout());
    expect(host.textContent).toBe('false');
    await act(async () => { await current.login('test', 'test', false, 'x', 'x'); });
    expect(host.textContent).toBe('true');
    expect(mints).toBe(2);
    await act(async () => finish(Response.json({ error: 'session_expired' }, { status: 401 })));
    expect(host.textContent).toBe('true');
    expect(signal.aborted).toBe(true);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});


it.each([true, false])('serializes login behind pending logout and a concurrent 401 (logout succeeds %s)', async success => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  let finish!: () => void;
  const mutations: string[] = [];
  vi.stubGlobal('fetch', async (path: string) => {
    if (path === '/api/session/logout') {
      mutations.push('logout');
      return new Promise<Response>((resolve, reject) => {
        finish = () => success ? resolve(Response.json({ ok: true })) : reject(new TypeError('offline'));
      });
    }
    if (path === '/api/session/exchange') {
      mutations.push('login');
      return Response.json({ ok: true, csrf_token: 'replacement' });
    }
    if (path === '/api/health') return Response.json({ hub: { cookie_suffix: '12345678' } });
    if (mutations.length) return Response.json({ error: 'session_expired' }, { status: 401 });
    return Response.json([]);
  });
  let session!: ReturnType<typeof useSession>;
  function Harness() {
    session = useSession();
    return null;
  }
  const root = createRoot(document.createElement('div'));
  try {
    await act(async () => root.render(<Harness />));
    expect(session.loggedIn).toBe(true);
    let first!: Promise<void>;
    await act(async () => {
      first = session.logout();
      expect(session.logout()).toBe(first);
    });
    await act(async () => { await expect(api.getAgents()).rejects.toMatchObject({ status: 401 }); });
    expect(session.loggingOut).toBe(true);
    expect(session.loggedIn).toBeNull();
    const login = session.login('test', 'test', false, 'x', 'n');
    await act(async () => {});
    expect(mutations).toEqual(['logout']);
    await act(async () => {
      finish();
      await first;
      expect(await login).toBe(true);
    });
    expect(mutations).toEqual(['logout', 'login']);
    expect(session.loggedIn).toBe(true);
    expect(session.loggingOut).toBe(false);
    expect(api.getCsrfToken()).toBe('replacement');
  } finally {
    act(() => root.unmount());
    api.setCsrfToken(null);
    vi.unstubAllGlobals();
  }
});


it('invalidates the old workspace on cross-tab cookie replacement without logging out the new owner', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  rotateSession();
  let cookie = 'filebox_csrf_12345678=first';
  const reader = vi.spyOn(document, 'cookie', 'get').mockImplementation(() => cookie);
  const fetch = vi.fn(async (path: string) => path === '/api/health'
    ? Response.json({ hub: { cookie_suffix: '12345678' } }) : Response.json([]));
  vi.stubGlobal('fetch', fetch);
  const root = createRoot(document.createElement('div'));
  let session!: ReturnType<typeof useSession>;
  function Harness() { session = useSession(); return null; }
  try {
    await act(async () => root.render(<Harness />));
    expect(session.loggedIn).toBe(true);
    cookie = 'filebox_csrf_12345678=second';
    await act(async () => { window.dispatchEvent(new StorageEvent('storage', { key: 'filebox.sessionChange' })); });
    expect(session.loggedIn).toBe(false);
    expect(fetch.mock.calls.map(([path]) => path)).not.toContain('/api/session/logout');
  } finally {
    act(() => root.unmount());
    reader.mockRestore();
    rotateSession();
    vi.unstubAllGlobals();
  }
});
