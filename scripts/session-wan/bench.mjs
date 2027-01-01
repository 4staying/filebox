// Load against disposable real Hub/Agent processes, never an existing deployment.
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import assert from 'node:assert/strict';
const { chromium } = createRequire(resolve('frontend/package.json'))('@playwright/test');

const profiles = {
  jitter: [20, 50, 10, 0],
  slow: [10, 1400, 0, 0],
  lossy: [12, 80, 15, 0.5],
  narrow: [4, 100, 20, 0],
  severe: [8, 150, 35, 1.5],
  observed: [8, 2036, 397, 19.82],
  third: [8, 2000, 240, 33],
  extreme: [8, 10000, 300, 18.35],
  extreme33: [8, 10000, 300, 33],
};
const [build = 'target/wan-dist/release', profile = 'jitter', mode = 'off', seed = '301',
  seconds = '30', load = 'mixed'] = process.argv.slice(2);
assert(Number.isInteger(Number(seconds)) && Number(seconds) > 0);
assert(Object.hasOwn(profiles, profile) && ['off', 'idle', 'read', 'heavy'].includes(mode));
const streamTest = ['stream', 'stream-alone', 'failover', 'recovery', 'soak', 'implicit', 'control-stall', 'stream-mixed'].includes(load);
assert(streamTest ? mode === 'off' : ['mixed', 'preview', 'file', 'forward', 'sessions'].includes(load));
assert(Number.isSafeInteger(Number(seed)) && Number(seed) >= 0);
assert(load !== 'sessions' || ['read', 'heavy'].includes(mode));
const headStart = process.env.WAN_SESSIONS_FIRST === '1';
const params = profiles[profile];
const ip = '127.0.0.1';
const now = () => performance.now();
const trace = (...args) => { if (process.env.WAN_TRACE) console.error(Math.round(now()), ...args); };
const cwd = await mkdtemp(resolve('target/wan-run-'));
const home = { PATH: process.env.PATH, NO_PROXY: ip, HOME: cwd, TMPDIR: cwd };
const children = [];
let browser, local;
let log = '';
const start = (name, env, args = []) => {
  const child = spawn(resolve(name), args, { cwd, env: { ...home, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(child);
  child.stderr.on('data', chunk => { log = (log + chunk).slice(-4096); });
  return child;
};
const stop = async () => {
  for (const child of children.reverse()) if (child.exitCode == null && child.signalCode == null) child.kill();
  local?.closeAllConnections();
  local?.close();
  await browser?.close();
};
process.once('SIGINT', async () => { await stop(); process.exit(130); });
process.once('SIGTERM', async () => { await stop(); process.exit(143); });
const waitFor = async (test, what) => {
  for (let n = 0; n < 200; n++) {
    const result = await test();
    if (result) { trace(what); return result; }
    await sleep(100);
  }
  throw new Error('Timeout waiting for ' + what);
};
async function listen(server) {
  server.listen(0, ip);
  await once(server, 'listening');
  return server.address().port;
}
function fixture(size) {
  const buffer = Buffer.alloc(size);
  let state = 0x7a61012;
  for (let i = 0; i < size; i += 4) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    buffer.writeUInt32LE(state >>> 0, i);
  }
  return buffer;
}
function stats(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const pick = p => sorted.length ? Math.round(sorted[Math.ceil(sorted.length*p)-1]) : null;
  return { n: sorted.length, median: pick(.50), p95: pick(.95), max: pick(1) };
}
async function run() {
  const root = resolve(cwd, 'files');
  const dir = resolve(cwd, '.dsh/sessions/demo/thread');
  await mkdir(root);
  await mkdir(dir, { recursive: true });
  const data = fixture(8 * 1024 * 1024);
  await writeFile(resolve(root, 'sample.bin'), data);
  const lines = [JSON.stringify({ type: 'session', id: 'demo', cwd: '/workspace/demo' })];
  for (let i = 0; i < 640; ++i) {
    const text = 'WAN sample ' + i + ' ' + data.subarray(2000*i, 2000*i+2000).toString('base64');
    lines.push(JSON.stringify({ type: 'user/message', time: 1700000000000+i, data: { content: [{ type: 'text', text }] } }));
  }
  await writeFile(resolve(dir, 'session.v1.jsonl'), lines.join('\n') + '\n');
  const small = data.subarray(0, 1024);
  local = createServer((req, res) => {
    if (process.env.WAN_TRACE && req.url.includes('bulk')) {
      const id = req.socket.remotePort;
      trace('bulk request', id);
      res.once('finish', () => trace('upstream finished', id));
      req.socket.once('close', hadError => trace('upstream closed', id, hadError));
    }
    res.setHeader('Content-Type', 'application/octet-stream');
    res.end(req.url.includes('probe') ? small : data);
  });
  const trusted = await listen(local);
  const free = createServer();
  const port = await listen(free);
  await new Promise(done => free.close(done));
  const address = ip + ':' + port;
  const origin = 'http://' + address;
  const hub = start(build + '/hub', {
    ...(process.env.WAN_TRACE ? { RUST_LOG: 'info,hub::ws=debug,hub::fwd=debug' } : {}),
    FILEBOX_DEV_MODE: '1', FILEBOX_LISTEN_ADDR: address, FILEBOX_CONFIG_PATH: resolve(cwd, 'unused.json'),
    FILEBOX_FRONTEND_DIR: resolve('frontend/dist'),
  });
  if (process.env.WAN_TRACE) hub.stdout.pipe(process.stderr);
  else hub.stdout.resume();
  await waitFor(() => log.includes('[hub] listening on ' + address), 'Hub');
  execFileSync('curl', ['--noproxy', '*', '-fsS', origin + '/api/health']);
  browser = await chromium.launch({ channel: 'chrome' });
  const page = await browser.newPage();
  await page.goto(origin);
  await page.locator('#fb-username').fill('admin');
  await page.locator('#fb-password').fill('dev-password');
  if (load === 'soak') await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Continue' }).click();
  await waitFor(async () => (await page.context().cookies()).find(c => c.name.startsWith('filebox_csrf_')), 'login');
  const cookies = await page.context().cookies();
  const headers = { cookie: cookies.map(c => c.name + '=' + c.value).join('; '),
    'X-CSRF-Token': cookies.find(c => c.name.startsWith('filebox_csrf_')).value };
  await browser.close();
  browser = undefined;
  const bridge = start(process.env.WAN_BIN || 'target/wan-lab/target/release/filebox-wan', {},
    [port, ...params, seed].map(String));
  let bridgePort, counters;
  createInterface({input: bridge.stdout}).on('line', line => {
    if (!bridgePort) bridgePort = Number(line);
    else counters = line.split(' ').map(Number);
  });
  await waitFor(() => bridgePort, 'bridge');
  if (streamTest) {
    const { testForward } = await import('./forward.mjs');
    return testForward({ cwd, ip, root, build, params, seed, load, seconds: Number(seconds), start, local, trusted,
      listen, bridgePort, origin, headers, data, counters: () => counters });
  }
  const agent = start(build + '/agent', {
    FILEBOX_AGENT_HUB: 'ws://' + ip + ':' + bridgePort, FILEBOX_ALLOW_INSECURE_HUB: '1',
    FILEBOX_AGENT_NAME: 'wan-benchmark', FILEBOX_AGENT_TOKEN: 'dev-token',
    FILEBOX_AGENT_CONFIG: resolve(cwd, 'unused.toml'), FILEBOX_AGENT_DATA_DIR: resolve(cwd, 'data'),
    FILEBOX_AGENT_PORT_FORWARD: 'on', FILEBOX_AGENT_TRUSTED_PORTS: String(trusted),
  });
  agent.stdout.resume();
  let from = Infinity, until = Infinity;
  const ending = new AbortController();
  const request = async (path, body, extra = {}, deadline = AbortSignal.timeout(45000)) => {
    if (from === Infinity) trace(path);
    const response = await fetch(origin + path, {
      method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined,
      headers: { ...headers, ...(body ? { 'Content-Type': 'application/json' } : {}), ...extra },
      signal: AbortSignal.any([ending.signal, deadline]),
    });
    if (!response.ok) throw new Error('HTTP ' + response.status + ' ' + (await response.text()).slice(0, 220));
    return response;
  };
  const json = async (path, body) => (await request(path, body)).json();
  const registered = async () => (await json('/api/agents'))[0];
  const first = await waitFor(registered, 'Agent');
  assert(first.registration_id && (mode === 'off' || first.capabilities.session_manager));
  const base = '/api/agents/' + first.id;
  await json(base + '/roots', { name: 'files', path: root, enabled: true });
  const fwd = await json(base + '/forwards', { port: trusted, name: 'bench' });
  assert.equal(fwd.state, 'applied');
  const endpoint = base + '/session-manager';
  const forwarded = '/_fwd/' + first.id + '/' + trusted + '/';
  const preview = '/api/file/raw?agent_id=' + first.id + '&root=files&path=/sample.bin';
  let item;
  if (mode !== 'off') {
    item = (await json(endpoint, {type: 'list_sessions'})).sessions.find(s => s.providerId === 'dsh');
    assert(item?.sourcePath);
    await json(endpoint, {type: 'get_settings'});
  }
  const names = ['preview', 'forward', 'probe', 'sessions'];
  const samples = Object.fromEntries(names.map(k => [k, { first: [], done: [], bytes: 0, completed: 0 }]));
  const errors = [];
  let restarts = 0, registration = first.registration_id;
  const check = async () => {
    const current = await registered();
    if (registration !== current?.registration_id) { restarts++; registration = current?.registration_id; }
  };
  async function transfer(name, path, expect, extra, body) {
    // Slow, healthy 8 MiB downloads may take over a minute. Bound stalls
    // between reads, without imposing a total time limit on active streams.
    const idle = new AbortController();
    const timer = setTimeout(() => idle.abort(), 45000);
    try {
      return await consume(name, path, expect, extra, body, idle.signal, timer);
    } finally {
      clearTimeout(timer);
    }
  }
  async function consume(name, path, expect, extra, body, deadline, timer) {
    const t0 = now();
    const res = await request(path, body, extra, deadline);
    const metric = samples[name];
    let offset = 0, firstByte;
    const parts = [];
    async function* chunks() {
      try {
        yield* res.body;
      } catch (e) {
        if (!ending.signal.aborted) trace('interrupted', name, offset, now() - t0, e.cause?.code);
        throw e;
      }
    }
    for await (const raw of process.env.WAN_TRACE ? chunks() : res.body) {
      timer.refresh();
      const t = now();
      if (!firstByte) {
        firstByte = t;
        if (t0 >= from && t < until) metric.first.push(t-t0);
      }
      const chunk = Buffer.from(raw.buffer, raw.byteOffset, raw.length);
      if (expect) {
        if (!expect.subarray(offset, offset + raw.length).equals(chunk)) throw new Error(name + ' data mismatch');
      } else parts.push(chunk);
      offset += raw.length;
      if (t >= from && t < until) metric.bytes += raw.length;
    }
    if (expect && offset !== expect.length) throw new Error(name + ' wrong length');
    if (now() >= from && now() < until) metric.completed++;
    if (t0 >= from && now() < until) metric.done.push(now()-t0);
    if (!expect) return JSON.parse(Buffer.concat(parts).toString());
  }
  let n = 0;
  const range = () => {
    const start = (n++ % 128) * 65536;
    return transfer('preview', preview, data.subarray(start, start+65536),
      {Range: 'bytes=' + start + '-' + (start+65535)});
  };
  const probe = () => transfer('probe', forwarded + 'probe', small);
  const read = () => {
    let cursor = 0;
    let snapshot;
    return async () => {
      const res = await transfer('sessions', endpoint, null, null, {
        type: 'read_session_transcript_page', providerId: 'dsh', sourcePath: item.sourcePath,
        cursor, maxBytes: 1024*1024,
      });
      if (res.type !== 'transcript_page' || res.page.total !== 640 || res.page.nextCursor <= cursor) {
        throw new Error('invalid transcript page');
      }
      if (!cursor) snapshot = res.page.snapshot;
      if (snapshot !== res.page.snapshot) throw new Error('transcript changed between pages');
      cursor = res.page.done ? 0 : res.page.nextCursor;
    };
  };
  // Preflight integrity and route checks, excluded from the timed samples.
  await range();
  await probe();
  if (mode === 'idle') await read()();
  const jobs = [];
  function loop(label, fn, pause = 0) {
    jobs.push((async () => {
      while (!ending.signal.aborted) {
        try {
          await fn();
          if (pause) await sleep(pause, undefined, {signal: ending.signal});
        } catch (error) {
          if (ending.signal.aborted) return;
          errors.push(label + ': ' + error.message);
          await sleep(150);
        }
      }
    })());
  }
  loop('registration', check, 1000);
  function foreground() {
    if (load === 'file') loop('file', () => transfer('preview', preview, data, { Range: 'bytes=0-' + (data.length-1) }));
    if (load === 'preview' || load === 'mixed') loop('preview', range);
    if (load === 'forward' || load === 'mixed') {
      for (let i=0; i<2; ++i) loop('forward', () => transfer('forward', forwarded + 'bulk', data));
      loop('probe', probe, 150);
    }
  }
  if (!headStart) foreground();
  else await sleep(3000); // Let preflight bandwidth measurements expire.
  if (mode === 'idle') loop('poll', () => json(endpoint, {type: 'get_session_index_status'}), 5000);
  if (mode === 'read' || mode === 'heavy') loop('sessions', read());
  if (mode === 'heavy') loop('sessions', read());
  trace("warmup");
  await sleep(4500);
  trace("start", counters);
  const before = counters;
  from = now();
  until = from + Number(seconds)*1000;
  if (headStart) foreground();
  await sleep(Number(seconds)*1000);
  trace("end", counters);
  const after = counters;
  ending.abort();
  await Promise.all(jobs);
  const [micros, up, down, outgoing, incoming, lostUp, lostDown, overflow] = after.map((n,i) => n-before[i]);
  const out = { build, profile, mode, seed, load, headStart, params, seconds: Number(seconds), restarts, errors,
    wire: { Mbps: +(up*8/micros).toFixed(3), up, down, outgoing, incoming, lostUp, lostDown, overflow } };
  for (const [key, v] of Object.entries(samples)) {
    out[key] = { Mbps: +(v.bytes*8/Number(seconds)/1e6).toFixed(3), first: stats(v.first), done: stats(v.done) };
  }
  console.log(JSON.stringify({ ...out, samples }));
  if (errors.length || restarts) process.exitCode = 1;
}
try { await run(); } catch (e) {
  console.error(e, log);
  process.exitCode = 1;
} finally {
  await stop();
  await rm(cwd, { recursive: true, force: true });
}
