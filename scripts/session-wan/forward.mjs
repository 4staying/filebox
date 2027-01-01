// Fault injection is scoped to disposable loopback sockets owned by this trial.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer, connect } from 'node:net';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const now = () => Math.round(performance.now());

async function faults(ip, bridgePort, listen) {
  const paths = new Set();
  const relay = createServer(client => {
    const server = connect(bridgePort, ip);
    const path = { client, server, data: false };
    paths.add(path);
    const close = () => { client.destroy(); server.destroy(); paths.delete(path); };
    for (const socket of [client, server]) {
      socket.setNoDelay();
      socket.on('error', close).on('close', close);
    }
    client.once('data', head => { path.data = head.toString('ascii', 0, 19).startsWith('GET /ws/agent-data '); });
    client.pipe(server).pipe(client);
  });
  return {
    port: await listen(relay),
    active() { return [...paths].filter(p => p.data && p.client.bytesRead >= 300); },
    counts() { return new Map([...paths].filter(p => p.data).map(p => [p, p.client.bytesRead])); },
    async ready(signal) {
      while (this.active().length < 3) await sleep(50, undefined, {signal});
    },
    freezeControl() {
      const sockets = [...paths].filter(p => !p.data);
      assert.equal(sockets.length, 1);
      sockets[0].client.pause();
      sockets[0].server.pause();
    },
    cutControl() {
      const sockets = [...paths].filter(p => !p.data);
      assert.equal(sockets.length, 1);
      sockets[0].client.destroy();
      sockets[0].server.destroy();
    },
    async breakOne() {
      // Only the two copies of the binary WebSocket echo have >4 KiB of
      // application traffic. Never close the ordinary lane or control socket.
      for (let i = 0; i < 600; i++) {
        const copies = [...paths].filter(p => p.data && p.client.bytesRead > 4096);
        if (copies.length === 2) {
          copies[0].client.destroy();
          copies[0].server.destroy();
          return;
        }
        await sleep(100);
      }
      throw new Error('Missing redundant copy of the echo');
    },
    pause() { for (const p of paths) { p.client.pause(); p.server.pause(); } },
    resume() { for (const p of paths) { p.client.resume(); p.server.resume(); } },
    close() {
      relay.close();
      for (const p of paths) { p.client.destroy(); p.server.destroy(); }
    },
  };
}

async function echo(local, url, headers, origin, relay, data, signal, result) {
  const { WebSocket, WebSocketServer } = createRequire(resolve('frontend/package.json'))('ws');
  const server = new WebSocketServer({ server: local });
  result.dials = 0;
  server.on('connection', peer => {
    result.dials++;
    peer.on('error', () => {});
    peer.on('message', bytes => peer.send(bytes));
  });
  const client = new WebSocket(url.replace('http:', 'ws:') + 'echo', { headers, origin });
  client.on('error', () => {});
  const received = [];
  client.on('message', bytes => received.push(bytes));
  const roundTrip = async n => {
    const offset = (n % (data.length / 8192)) * 8192;
    const body = Buffer.from(data.subarray(offset, offset + 8192));
    body.writeUInt32BE(n);
    const start = now();
    client.send(body);
    while (received.length <= n) {
      assert.equal(client.readyState, WebSocket.OPEN);
      await sleep(100, undefined, { signal });
    }
    assert(received[n].equals(body));
    result.echoMs.push(now() - start);
  };
  try {
    result.echoMs = [];
    await once(client, 'open', { signal });
    if (result.load === 'failover') await relay.ready(signal);
    await roundTrip(0);
    if (result.load === 'control-stall') {
      const start = now();
      relay.freezeControl();
      const registered = result.waitForRegistration().catch(error => { result.controlError = error; });
      while (!result.controlRecovered && !result.controlError) {
        await roundTrip(received.length);
        await sleep(500, undefined, {signal});
      }
      await registered;
      if (result.controlError) throw result.controlError;
      relay.resume();
      await roundTrip(received.length);
      assert.equal(result.dials, 1);
      result.duration = now() - start;
      result.verified = received.length;
      return;
    }
    if (result.load === 'soak') {
      const start = now();
      let lastReport = start;
      while (now() - start < result.seconds * 1000) {
        const n = received.length;
        const payload = Buffer.alloc(256, n % 256);
        payload.writeUInt32BE(n);
        client.send(payload);
        while (received.length <= n) {
          assert.equal(client.readyState, WebSocket.OPEN);
          await sleep(100, undefined, { signal });
        }
        assert(received[n].equals(payload));
        assert.equal(result.dials, 1);
        if (now() - lastReport > 60000) {
          console.error('soak checked', received.length, 'echoes after', now() - start, 'ms');
          lastReport = now();
        }
        await sleep(500, undefined, {signal});
      }
      result.verified = received.length;
      result.duration = now() - start;
      return;
    }
    if (result.load === 'recovery') {
      const cuts = Number(process.env.WAN_CUTS || 2);
      assert(Number.isSafeInteger(cuts) && cuts > 0 && cuts <= 200);
      let seq = 1;
      const copies = async () => {
        await relay.ready(signal);
        const before = relay.counts();
        await roundTrip(seq++);
        for (let i = 0; i < 400; ++i) {
          const live = relay.active().filter(p => p.client.bytesRead - (before.get(p) || 0) >= 8192);
          if (live.length === 2) return live;
          await sleep(50, undefined, { signal });
        }
        throw new Error('Repaired path did not duplicate fresh traffic');
      };
      const cut = p => { p.client.destroy(); p.server.destroy(); };
      for (let i = 0; i < cuts; i++) {
        cut((await copies())[i % 2]);
        await roundTrip(seq++);
        if (i % 10 === 9) console.error('recovered', i + 1);
      }
      result.singleCuts = cuts;
      // No warm survivor. Send the next message while both sockets are gone.
      (await copies()).forEach(cut);
      await roundTrip(seq++);
      await copies();
      result.doubleCut = true;
      relay.cutControl();
      await roundTrip(seq++);
      await result.waitForRegistration();
      await copies();
      assert.equal(received.length, seq);
      assert.equal(result.dials, 1);
      result.verified = seq;
      return;
    }
    await relay.breakOne();
    await roundTrip(1);
    relay.pause();
    const paused = roundTrip(2);
    const resume = setTimeout(() => relay.resume(), 55000);
    try { await paused; } finally { clearTimeout(resume); relay.resume(); }
    assert(result.echoMs[2] >= 55000);
    await roundTrip(3);
    assert.equal(received.length, 4);
    assert.equal(result.dials, 1);
  } finally {
    client.terminate();
    for (const peer of server.clients) peer.terminate();
    server.close();
  }
}

async function events(local, url, headers, data, signal, result, nativeLoad) {
  const block = data.subarray(0, 512 * 1024);
  const event = n => 'id: ' + n + '\ndata: ' + n + '\n\n';
  result.dials = 0;
  local.removeAllListeners('request');
  local.on('request', async (req, res) => {
    if (req.url.endsWith('/bulk')) return res.end(block);
    result.dials++;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    for (let n = 0; n < 15 && !res.destroyed; n++) {
      if (n) await sleep(n === 7 ? 47000 : 900, undefined, { ref: false });
      res.write(event(n));
    }
    res.end();
  });
  const start = now();
  result.events = [];
  result.bytes = 0;
  const bulk = async () => {
    const response = await fetch(url + 'bulk', { headers, signal });
    assert.equal(response.status, 200);
    for await (const chunk of response.body) {
      assert(block.subarray(result.bytes, result.bytes + chunk.length).equals(chunk));
      result.bytes += chunk.length;
    }
    assert.equal(result.bytes, block.length);
  };
  const stream = await fetch(url + 'events', { headers: { ...headers, Accept: 'text/event-stream' }, signal });
  assert.equal(stream.status, 200);
  assert.equal(stream.headers.get('x-accel-buffering'), 'no');
  let pending = '', download;
  for await (const chunk of stream.body) {
    pending += Buffer.from(chunk).toString('ascii');
    while (pending.includes('\n\n')) {
      const expected = event(result.events.length);
      assert(pending.startsWith(expected));
      pending = pending.slice(expected.length);
      result.events.push(now() - start);
      if (result.events.length === 1 && ['stream', 'stream-mixed'].includes(result.load)) {
        const tasks = [bulk()];
        if (result.load === 'stream-mixed') tasks.push(nativeLoad());
        download = Promise.all(tasks).then(() => null, error => error);
      }
    }
  }
  assert.equal(pending, '');
  assert.equal(result.events.length, 15);
  assert.equal(result.dials, 1);
  const error = await download;
  if (error) throw error;
}

export async function testForward({ cwd, ip, root, build, params, seed, load, seconds, start, local, trusted,
  listen, bridgePort, origin, headers, data, counters }) {
  const id = crypto.randomUUID();
  const dir = resolve(cwd, 'data');
  await mkdir(dir);
  await writeFile(resolve(dir, 'agent_state.json'), JSON.stringify({
    agent_id: id, resource_revision: 1, roots: [{ name: 'files', path: root, enabled: true }],
    forwards_revision: 1, forwards: [{ name: 'fixture', port: trusted }],
  }));
  const relay = ['failover', 'recovery', 'soak', 'implicit', 'control-stall'].includes(load) ? await faults(ip, bridgePort, listen) : null;
  const result = { build, params, seed, load, seconds };
  const deadline = AbortSignal.timeout(480000 + (load === 'recovery' ? 15000 * Number(process.env.WAN_CUTS || 2) : 0) + (load === 'soak' ? seconds * 1000 : 0));
  const done = new AbortController();
  const signal = AbortSignal.any([deadline, done.signal]);
  try {
    const began = now();
    const agent = start(build + '/agent', {
      ...(process.env.WAN_TRACE ? { RUST_LOG: 'info,agent::connection=debug,agent::tunnel_mux=debug' } : {}),
      FILEBOX_AGENT_HUB: 'ws://' + ip + ':' + (relay?.port ?? bridgePort),
      FILEBOX_AGENT_TOKEN: 'dev-token', FILEBOX_ALLOW_INSECURE_HUB: '1', FILEBOX_AGENT_NAME: 'wan-forward',
      FILEBOX_AGENT_CONFIG: resolve(cwd, 'unused.toml'), FILEBOX_AGENT_DATA_DIR: dir,
      FILEBOX_AGENT_PORT_FORWARD: 'on', FILEBOX_AGENT_TRUSTED_PORTS: String(trusted),
    });
    if (process.env.WAN_TRACE) agent.stdout.pipe(process.stderr);
    else agent.stdout.resume();
    const current = async () => (await (await fetch(origin + '/api/agents', { headers, signal })).json()).find(a => a.id === id);
    let first;
    while (!(first = await current())) await sleep(200, undefined, { signal });
    result.registrationMs = now() - began;
    if (process.env.WAN_TRACE) console.error('Registered after', result.registrationMs, 'ms, local port', trusted);
    const url = origin + '/_fwd/' + id + '/' + trusted + '/';
    result.waitForRegistration = async () => {
      for (;;) {
        const next = await current();
        if (next?.registration_id && ['online', 'slow'].includes(next.status)
          && next.registration_id !== first.registration_id) break;
        await sleep(200, undefined, {signal});
      }
      result.controlRecovered = true;
    };
    if (load === 'implicit') await implicit(local, url, headers, origin, relay, data, signal, result);
    else if (relay) await echo(local, url, headers, origin, relay, data, signal, result);
    else await events(local, url, headers, data, signal, result, async () => {
      const session = async body => {
        const response = await fetch(origin + '/api/agents/'+id+'/session-manager', {
          method:'POST', headers:{...headers,'Content-Type':'application/json'}, body:JSON.stringify(body), signal,
        });
        assert.equal(response.status, 200);
        return response.json();
      };
      const sessions = async () => {
        const {sessions} = await session({ type:'list_sessions' });
        const sourcePath = sessions.find(s => s.providerId === 'dsh').sourcePath;
        const page = await session({type:'read_session_transcript_page', providerId:'dsh', sourcePath,
          cursor:0, maxBytes:1024*1024});
        assert.equal(page.page.total, 640);
        assert(page.page.nextCursor > 0);
        result.sessionCursor = page.page.nextCursor;
      };
      const file = async () => {
        const response = await fetch(origin + '/api/file/raw?agent_id='+id+'&root=files&path=/sample.bin',
          {headers:{...headers,Range:'bytes=0-'+(data.length-1)}, signal});
        assert(response.ok);
        assert(Buffer.from(await response.arrayBuffer()).equals(data));
        result.fileBytes = data.length;
      };
      await Promise.all([file(), sessions()]);
    });
    assert(first.registration_id);
    if (!['recovery', 'control-stall', 'soak'].includes(load)) assert.equal((await current()).registration_id, first.registration_id);
    console.log(JSON.stringify({ ...result, counters: counters() }));
  } finally {
    done.abort();
    relay?.close();
  }
}

// The app reveals SSE only in response headers. The first POST must keep
// its lane, the first competing bulk request must use a different one.
// The second POST uses the learned route and survives both paths closing.
async function implicit(local, url, headers, origin, relay, data, signal, result) {
  const block = data.subarray(0, 512 * 1024);
  const prefix = 'data: ' + block.subarray(0,16000).toString('base64') + '\n\n';
  const tail = 'data: end\n\n';
  let current;
  result.posts = 0;
  local.removeAllListeners('request');
  local.on('request', async (req,res) => {
    if (req.url.includes('bulk')) return res.end(block);
    result.posts++;
    req.resume();
    res.writeHead(200, {'content-type':'text/event-stream'});
    current = res;
    res.write(prefix);
  });
  await relay.ready(signal);
  for (let i = 1; i <= 2; i++) {
    const before = relay.counts();
    const stream = await fetch(url+'generate?test='+i, { method:'POST', body:'one request',
      headers:{...headers, Origin:origin, Accept:'*/*'}, signal });
    assert.equal(stream.status, 200);
    const reader = stream.body.getReader();
    let body = '';
    while (body.length < prefix.length) {
      const chunk = await reader.read();
      assert(!chunk.done);
      body += Buffer.from(chunk.value).toString('ascii');
    }
    assert.equal(body, prefix);
    const copies = () => relay.active().filter(p => p.client.bytesRead - (before.get(p) || 0) > 8192);
    for (let j=0; j<150 && copies().length < i; ++j) await sleep(100, undefined, {signal});
    const live = copies();
    assert.equal(live.length, i);
    if (i === 1) {
      const start = live[0].client.bytesRead;
      const download = await fetch(url+'bulk', {headers, signal});
      assert.equal(download.status, 200, 'isolated bulk response');
      assert(Buffer.from(await download.arrayBuffer()).equals(block));
      assert(live[0].client.bytesRead - start < 8192);
      result.isolatedBytes = block.length;
    } else {
      for (const p of live) { p.client.destroy(); p.server.destroy(); }
      result.doubleCut = true;
    }
    current.end(tail);
    for (;;) {
      const {value, done} = await reader.read();
      if (done) break;
      body += Buffer.from(value).toString('ascii');
    }
    assert.equal(body, prefix + tail);
    assert.equal(result.posts, i);
  }
}
