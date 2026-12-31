import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdir } from 'node:fs/promises';
import { createServer } from 'node:net';
import { resolve } from 'node:path';

async function loopback() {
  const socket = createServer();
  socket.listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const address = socket.address();
  socket.close();
  await once(socket, 'close');
  if (!address || typeof address === 'string') throw new Error('No loopback port');
  return '127.0.0.1:' + address.port;
}

export async function stop(child?: ChildProcess) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  const done = once(child, 'exit');
  child.kill();
  await done;
}

export async function liveStack(cwd: string, soffice?: string) {
  await mkdir(cwd, { recursive: true });
  const address = await loopback();
  const origin = 'http://' + address;
  const executable = (name: string) => resolve(process.env.CARGO_TARGET_DIR ?? '../target', 'debug', name);
  const env = { PATH: process.env.PATH, HOME: cwd, NO_PROXY: '127.0.0.1' };
  const hub = spawn(executable('hub'), [], {
    cwd, stdio: ['ignore', 'ignore', 'pipe'],
    env: {
      ...env, FILEBOX_DEV_MODE: '1', FILEBOX_LISTEN_ADDR: address,
      FILEBOX_CONFIG_PATH: resolve(cwd, 'unused.json'), FILEBOX_FRONTEND_DIR: resolve('dist'),
    },
  });
  let log = '';
  hub.stderr.on('data', chunk => { log += String(chunk); });
  const startAgent = (options: { hubAddress?: string; trustedPort?: number } = {}) => spawn(executable('agent'), [], {
    cwd, stdio: 'ignore',
    env: {
      ...env, FILEBOX_AGENT_HUB: 'ws://' + (options.hubAddress ?? address), FILEBOX_ALLOW_INSECURE_HUB: '1',
      FILEBOX_AGENT_CONFIG: resolve(cwd, 'unused.toml'), FILEBOX_AGENT_DATA_DIR: resolve(cwd, 'data'),
      FILEBOX_AGENT_SOFFICE: soffice,
      FILEBOX_AGENT_PORT_FORWARD: options.trustedPort ? 'on' : 'off',
      FILEBOX_AGENT_TRUSTED_PORTS: options.trustedPort?.toString(),
      FILEBOX_AGENT_NAME: 'isolated-test', FILEBOX_AGENT_TOKEN: 'dev-token',
    },
  });
  return { hub, origin, startAgent, address, log: () => log };
}
