/** Starts the real API and worker as child processes for the Part 22 suites. */
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { until } from './runner';

export interface Health {
  status: number;
  body: {
    success: boolean;
    code?: string;
    requestId?: string;
    data: { status: string; dependencies: Array<{ dependency: string; status: string }> };
  };
}

export interface Service {
  url: string;
  internalUrl: string;
  logs: () => string;
  /** The structured entries with this event name. */
  events: (event: string) => Array<Record<string, unknown>>;
  health: (probe: 'live' | 'ready' | 'dependencies') => Promise<Health>;
  metrics: () => Promise<string>;
  signal: (name: 'SIGTERM') => void;
  /** Exit code, once the process has ended. */
  exited: Promise<number | null>;
  kill: () => void;
}

const freePort = async (): Promise<number> => {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
};

const running = new Set<ChildProcess>();

export const startService = async (
  service: 'server' | 'worker',
  env: Record<string, string> = {},
): Promise<Service> => {
  const [port, internalPort] = [await freePort(), await freePort()];
  const child = spawn(
    process.execPath,
    [
      '-r',
      'ts-node/register/transpile-only',
      path.join('scripts', 'helpers', `guarded-${service}.ts`),
    ],
    {
      cwd: path.resolve(__dirname, '..', '..'),
      env: {
        ...process.env,
        PORT: String(port),
        INTERNAL_PORT: String(internalPort),
        ENABLE_WORKER: 'false',
        LOG_FORMAT: 'json',
        ...env,
      },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    },
  );
  running.add(child);
  let output = '';
  for (const stream of [child.stdout, child.stderr]) {
    stream?.on('data', (chunk: Buffer) => (output += chunk.toString()));
  }
  const exited = new Promise<number | null>((resolve) =>
    child.once('exit', (code) => {
      running.delete(child);
      resolve(code);
    }),
  );
  const internalUrl = `http://127.0.0.1:${internalPort}`;
  const url = service === 'server' ? `http://127.0.0.1:${port}` : internalUrl;
  const started: Service = {
    url,
    internalUrl,
    logs: () => output,
    events: (event) =>
      output
        .split('\n')
        .filter((line) => line.includes(`"event":"${event}"`))
        .map((line) => JSON.parse(line) as Record<string, unknown>),
    health: async (probe) => {
      const res = await fetch(`${url}/health/${probe}`);
      return { status: res.status, body: (await res.json()) as Health['body'] };
    },
    metrics: async () => (await fetch(`${internalUrl}/metrics`)).text(),
    signal: (name) => void child.send(name),
    exited,
    kill: () => void child.kill('SIGKILL'),
  };
  await until(
    `${service} to start`,
    async () => {
      assert.equal(child.exitCode, null, output.slice(-3_000));
      return started.events('process.started').length > 0;
    },
    120_000,
  ).catch((err: Error) => {
    throw new Error(`${err.message}\n${output.slice(-3_000)}`);
  });
  return started;
};

export const killServices = (): void => {
  for (const child of running) child.kill('SIGKILL');
};
