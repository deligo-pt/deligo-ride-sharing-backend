/**
 * Runs the Part 22 System Architecture & Infrastructure folder of the unified Postman collection
 * with Newman against an in-process API, a local throwaway database and the local Redis.
 *
 * Run: `npm run test:postman:part22`.
 */
import './helpers/isolated-redis-db';
import { spawn } from 'node:child_process';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { createApp } from '../src/app';
import prisma from '../src/config/db';

const ROOT = path.resolve(__dirname, '..');
const POSTMAN = path.join(ROOT, 'postman');
const COLLECTION = path.join(POSTMAN, 'DeliGo Ride-Sharing API.postman_collection.json');
const FOLDER = '22 - Part 22 System Architecture & Infrastructure';

const main = async (): Promise<number> => {
  await prisma.$connect();
  const server = http.createServer(createApp());
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const serverUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const args = ['--yes', 'newman', 'run', COLLECTION, '--folder', FOLDER];
  args.push('--env-var', `serverUrl=${serverUrl}`, '--env-var', `baseUrl=${serverUrl}/api/v1`);
  args.push('--color', 'off', '--timeout-request', '30000');
  return new Promise((resolve) => {
    const child = spawn(
      'npx',
      args.map((arg) => `"${arg}"`),
      { cwd: ROOT, shell: true, stdio: 'inherit' },
    );
    child.on('close', (code) => resolve(code ?? 1));
  });
};

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err: unknown) => {
    console.error('Postman run failed:', err);
    process.exitCode = 1;
  })
  .finally(() => process.exit());
