import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

const SW_SOURCE = fs.readFileSync(
  path.resolve(__dirname, '../../public/sw.js'),
  'utf8',
);

function createSwHarness(options?: { online?: boolean; existingCaches?: string[] }) {
  const listeners = new Map<string, Array<(event: unknown) => void>>();
  const store = new Map<string, Map<string, Response>>();
  for (const name of options?.existingCaches ?? []) {
    store.set(name, new Map());
  }
  let skipWaitingCalled = false;
  let claimCalled = false;
  const fetchCalls: unknown[] = [];

  const cachesApi = {
    async open(name: string) {
      let bucket = store.get(name);
      if (!bucket) {
        bucket = new Map();
        store.set(name, bucket);
      }
      return {
        async add(req: Request | string) {
          const url = typeof req === 'string' ? req : req.url;
          bucket!.set(new URL(url, 'https://hub.test').pathname, new Response('<h1>Offline</h1>', {
            status: 200,
            headers: { 'Content-Type': 'text/html; charset=utf-8' },
          }));
        },
      };
    },
    async keys() {
      return Array.from(store.keys());
    },
    async delete(name: string) {
      return store.delete(name);
    },
    async match(key: string) {
      for (const bucket of store.values()) {
        const hit = bucket.get(key);
        if (hit) return hit;
      }
      return undefined;
    },
  };

  const selfObj: Record<string, unknown> = {
    location: new URL('https://hub.test/sw.js'),
    addEventListener(type: string, cb: (event: unknown) => void) {
      const list = listeners.get(type) ?? [];
      list.push(cb);
      listeners.set(type, list);
    },
    skipWaiting() {
      skipWaitingCalled = true;
      return Promise.resolve();
    },
    clients: {
      claim() {
        claimCalled = true;
        return Promise.resolve();
      },
    },
    caches: cachesApi,
    URL,
    Request: class MockRequest {
      url: string;
      cache?: string;
      constructor(input: string, init?: { cache?: string }) {
        this.url = new URL(input, 'https://hub.test').href;
        this.cache = init?.cache;
      }
    },
    Response,
    fetch(req: unknown) {
      fetchCalls.push(req);
      if (options?.online === false) {
        return Promise.reject(new TypeError('Failed to fetch'));
      }
      return Promise.resolve(new Response('live-app', { status: 200 }));
    },
  };
  selfObj.self = selfObj;
  vm.runInNewContext(SW_SOURCE, selfObj);

  async function dispatchLifecycle(type: 'install' | 'activate') {
    const waits: Promise<unknown>[] = [];
    for (const cb of listeners.get(type) ?? []) {
      cb({ waitUntil: (p: Promise<unknown>) => waits.push(p) });
    }
    await Promise.all(waits);
  }

  function dispatchFetch(req: { url: string; method?: string; mode?: string }): Promise<Response> | null {
    let responded: Promise<Response> | null = null;
    for (const cb of listeners.get('fetch') ?? []) {
      cb({
        request: {
          url: req.url,
          method: req.method ?? 'GET',
          mode: req.mode ?? 'navigate',
        },
        respondWith: (p: Promise<Response>) => {
          responded = p;
        },
      });
    }
    return responded;
  }

  return {
    store,
    fetchCalls,
    dispatchLifecycle,
    dispatchFetch,
    get skipWaitingCalled() { return skipWaitingCalled; },
    get claimCalled() { return claimCalled; },
  };
}

describe('public/sw.js minimal offline-fallback service worker', () => {
  it('caches only /offline.html on install and removes stale caches on activate', async () => {
    const sw = createSwHarness({ existingCaches: ['filebox-offline-v0'] });
    await sw.dispatchLifecycle('install');
    expect(sw.skipWaitingCalled).toBe(true);
    expect(Array.from(sw.store.get('filebox-offline-v1')?.keys() ?? [])).toEqual(['/offline.html']);

    await sw.dispatchLifecycle('activate');
    expect(sw.claimCalled).toBe(true);
    expect(Array.from(sw.store.keys())).toEqual(['filebox-offline-v1']);
  });

  it('never intercepts /api/*, /ws/*, /_fwd/*, /assets/*, non-GET, non-navigate, or cross-origin requests', () => {
    const sw = createSwHarness();
    const passThroughCases = [
      { url: 'https://hub.test/api/agents', method: 'GET', mode: 'cors' },
      { url: 'https://hub.test/api/file/raw?path=secret.txt', method: 'GET', mode: 'navigate' },
      { url: 'https://hub.test/api/events?access_token=abc', method: 'GET', mode: 'cors' },
      { url: 'https://hub.test/api/preview/tok/index.html', method: 'GET', mode: 'navigate' },
      { url: 'https://hub.test/ws/agent', method: 'GET', mode: 'navigate' },
      { url: 'https://hub.test/_fwd/agent1/8888/', method: 'GET', mode: 'navigate' },
      { url: 'https://hub.test/_fwd/agent1/8888/lab', method: 'GET', mode: 'navigate' },
      { url: 'https://hub.test/assets/index-abc.js', method: 'GET', mode: 'no-cors' },
      { url: 'https://hub.test/', method: 'POST', mode: 'navigate' },
      { url: 'https://hub.test/', method: 'GET', mode: 'same-origin' },
      { url: 'https://other.test/', method: 'GET', mode: 'navigate' },
    ];
    for (const req of passThroughCases) {
      expect(sw.dispatchFetch(req), JSON.stringify(req)).toBeNull();
    }
    expect(sw.fetchCalls).toHaveLength(0);
  });

  it('serves live network response for / when online and /offline.html when offline', async () => {
    const onlineSw = createSwHarness({ online: true });
    await onlineSw.dispatchLifecycle('install');
    const onlineResp = await onlineSw.dispatchFetch({ url: 'https://hub.test/', method: 'GET', mode: 'navigate' });
    expect(onlineResp).not.toBeNull();
    expect(await onlineResp!.text()).toBe('live-app');

    const offlineSw = createSwHarness({ online: false });
    await offlineSw.dispatchLifecycle('install');
    const offlineResp = await offlineSw.dispatchFetch({ url: 'https://hub.test/?next=/_fwd/a/1/', method: 'GET', mode: 'navigate' });
    expect(offlineResp).not.toBeNull();
    expect(await offlineResp!.text()).toContain('Offline');
  });
});
