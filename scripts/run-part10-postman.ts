/**
 * Executes the Part 10 folders of the unified Postman collection end-to-end with Newman.
 *
 * It:
 *  - verifies the seeded Operator owner and Admin exist;
 *  - creates a dedicated Part 10 fixture: an otherwise-eligible Driver with a manual BLOCK override
 *    (never uses the seeded ready Driver or its assignment);
 *  - starts the API in-process with the test-only Redis stand-in;
 *  - runs the two `Part 10 - ...` folders;
 *  - removes every fixture and the generated environment/report files.
 *
 * Run: `npm run test:postman:part10`
 */
import 'dotenv/config';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { installFakeRedis } from './helpers/fake-redis';
import { createPart10Fixtures } from './helpers/part10-fixtures';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);
const refuse = (reason: string): never => {
  console.error(`Refusing to run the Part 10 Postman workflow: ${reason}`);
  process.exit(1);
};

if (process.env.NODE_ENV === 'production') refuse('NODE_ENV must not be "production".');
if (!process.env.DATABASE_URL) refuse('DATABASE_URL is not set.');

const databaseHosts = (): string[] => {
  try {
    const url = new URL(process.env.DATABASE_URL as string);
    const overrides = url.searchParams.getAll('host');
    return (overrides.length > 0 ? overrides : [url.hostname]).map((host) => host.toLowerCase());
  } catch {
    return refuse('DATABASE_URL is not a valid connection URL.');
  }
};

const remoteHosts = databaseHosts().filter((host) => !LOCAL_HOSTS.has(host));
if (remoteHosts.length > 0 && process.env.ALLOW_HOSTED_DB_TEST !== 'true') {
  refuse(
    `DATABASE_URL points to a non-local host (${remoteHosts.join(', ')}). ` +
      'Run with ALLOW_HOSTED_DB_TEST=true for a disposable development database.',
  );
}

process.env.NODE_ENV = 'test';
process.env.SMTP_USER = '';
process.env.SMTP_PASS = '';
process.env.BULKGATE_APPLICATION_ID = '';
process.env.BULKGATE_APPLICATION_TOKEN = '';

installFakeRedis();

/* eslint-disable @typescript-eslint/no-require-imports -- app must load after the Redis stand-in */
const { createApp } = require('../src/app') as typeof import('../src/app');
const prisma = (require('../src/config/db') as typeof import('../src/config/db')).default;
/* eslint-enable @typescript-eslint/no-require-imports */

const ROOT = path.resolve(__dirname, '..');
const COLLECTION = path.join('postman', 'DeliGo Ride-Sharing API.postman_collection.json');
const ENVIRONMENT = path.join('postman', 'DeliGo-TVDE-Local.postman_environment.json');
const TEMP_DIR = path.join(ROOT, '.tmp-part10-postman');
const TEMP_ENVIRONMENT = path.join(TEMP_DIR, 'environment.json');
const REPORT_JSON = path.join(TEMP_DIR, 'part10-newman.json');
const RUN = crypto.randomBytes(4).toString('hex');

interface EnvValue {
  key: string;
  value: string;
  type?: string;
  enabled?: boolean;
}

interface EnvFile {
  values: EnvValue[];
}

const template = JSON.parse(fs.readFileSync(ENVIRONMENT, 'utf8')) as EnvFile;
const envValue = (key: string): string =>
  template.values.find((entry) => entry.key === key)?.value ?? '';

const values = template.values.map((entry) => ({ ...entry }));
const setEnv = (key: string, value: string): void => {
  const existing = values.find((item) => item.key === key);
  if (existing) existing.value = value;
  else values.push({ key, value, type: 'default', enabled: true });
};

async function login(baseUrl: string, route: string, email: string, password: string): Promise<string> {
  const response = await fetch(`${baseUrl}${route}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const payload = (await response.json()) as {
    data?: { tokens?: { accessToken?: string } };
    message?: string;
  };
  const token = payload.data?.tokens?.accessToken;
  if (!response.ok || !token) {
    throw new Error(`Login failed for ${route}: ${response.status} ${payload.message ?? ''}`);
  }
  return token;
}

const runNewman = (): Promise<number> =>
  new Promise((resolve) => {
    fs.mkdirSync(TEMP_DIR, { recursive: true });
    const args = [
      '--yes',
      'newman',
      'run',
      COLLECTION,
      '-e',
      TEMP_ENVIRONMENT,
      '--folder',
      'Part 10 - Driver Dispatch Integration',
      '--folder',
      'Part 10 - Operator Dispatch Visibility',
      '--folder',
      'Part 10 - Admin Dispatch Integration',
      '--reporters',
      'cli,json',
      '--reporter-json-export',
      REPORT_JSON,
      '--color',
      'off',
      '--timeout-request',
      '30000',
    ];
    const child = spawn('npx', args.map((arg) => `"${arg}"`), {
      cwd: ROOT,
      shell: true,
      stdio: 'inherit',
    });
    child.on('close', (code) => resolve(code ?? 1));
  });

async function main(): Promise<number> {
  const ownerEmail = envValue('ownerEmail');
  const [owner, admin] = await Promise.all([
    prisma.user.findUnique({ where: { email: ownerEmail }, select: { id: true } }),
    prisma.user.findUnique({ where: { email: envValue('adminEmail') }, select: { id: true } }),
  ]);
  if (!owner || !admin) {
    throw new Error('Seed accounts are missing. Run `npm run seed:dev` first.');
  }

  const fixtures = await createPart10Fixtures(prisma, ownerEmail, envValue('driverPassword'));

  const server = http.createServer(createApp());
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const serverUrl = `http://127.0.0.1:${port}`;
  const baseUrl = `${serverUrl}/api/v1`;

  try {
    const operatorToken = await login(
      baseUrl,
      '/auth/operator/login',
      envValue('ownerEmail'),
      envValue('ownerPassword'),
    );
    const adminToken = await login(
      baseUrl,
      '/auth/admin/login',
      envValue('adminEmail'),
      envValue('adminPassword'),
    );
    const driverToken = await login(
      baseUrl,
      '/auth/driver/login',
      fixtures.blockedDriverEmail,
      envValue('driverPassword'),
    );

    setEnv('baseUrl', baseUrl);
    setEnv('serverUrl', serverUrl);
    setEnv('ownerToken', operatorToken);
    setEnv('operatorToken', operatorToken);
    setEnv('adminToken', adminToken);
    setEnv('driverToken', driverToken);
    setEnv('part10BlockedDriverToken', driverToken);
    setEnv('part10BlockedDriverProfileId', fixtures.blockedDriverProfileId);
    setEnv('part10BlockedDriverUserId', fixtures.blockedDriverUserId);

    fs.mkdirSync(TEMP_DIR, { recursive: true });
    fs.writeFileSync(
      TEMP_ENVIRONMENT,
      JSON.stringify(
        { name: 'DeliGo Part 10 Local (generated)', values, _postman_variable_scope: 'environment' },
        null,
        2,
      ) + '\n',
      'utf8',
    );

    console.log(`\nPart 10 Postman workflow (run ${RUN})`);
    console.log(`API: ${baseUrl}`);
    console.log(`Collection: ${COLLECTION}\n`);
    return await runNewman();
  } finally {
    await fixtures.cleanup();
    fs.rmSync(TEMP_DIR, { recursive: true, force: true });
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await prisma.$disconnect();
  }
}

void main()
  .then((code) => {
    if (code !== 0) process.exitCode = code;
    else console.log('\nPart 10 Postman collection passed.\n');
    process.exit(code);
  })
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
