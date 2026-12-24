/**
 * Runs the Part 14 Ride Matching & Dispatch folder of the unified Postman collection with Newman
 * against an in-process API.
 *
 * - Local throwaway database and local Redis only (guard refuses anything else).
 * - Creates fresh Part 14 fixtures (two eligible Drivers, Admin) and a fresh Customer via OTP.
 * - Signs tokens through the real auth endpoints, runs Newman, removes temp reports and fixtures.
 *
 * Run: `npm run test:postman:part14`
 */
import './helpers/local-only-env';
import './helpers/without-step-up';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import prisma from '../src/config/db';
import { redis } from '../src/utils/redis';
import { createApp } from '../src/app';
import { createPart13Fixtures } from './helpers/part13-fixtures';
import { currentAdminCode, giveAdminMfa } from './helpers/admin-mfa';
import { startLocalOutboxRelay } from './helpers/local-outbox-relay';
import { purgeCancellations } from './helpers/purge-cancellations';

const ROOT = path.resolve(__dirname, '..');
const COLLECTION = path.join('postman', 'DeliGo Ride-Sharing API.postman_collection.json');
const ENVIRONMENT = path.join('postman', 'DeliGo-TVDE-Local.postman_environment.json');
const FOLDER = '14 - Part 14 Ride Matching & Dispatch';
const TEMP_DIR = path.join(ROOT, '.tmp-part14-postman');
const TEMP_ENVIRONMENT = path.join(TEMP_DIR, 'environment.json');
const REPORT_JSON = path.join(TEMP_DIR, 'part14-newman.json');
const RUN = crypto.randomBytes(4).toString('hex');

interface EnvValue {
  key: string;
  value: string;
  type?: string;
  enabled?: boolean;
}

const template = JSON.parse(fs.readFileSync(ENVIRONMENT, 'utf8')) as { values: EnvValue[] };
const values = template.values.map((entry) => ({ ...entry }));
const setEnv = (key: string, value: string): void => {
  const existing = values.find((item) => item.key === key);
  if (existing) existing.value = value;
  else values.push({ key, value, type: 'default', enabled: true });
};

const api = async (
  baseUrl: string,
  method: string,
  route: string,
  body?: unknown,
  token?: string,
): Promise<{ status: number; body: any }> => {
  const response = await fetch(`${baseUrl}${route}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as any };
};

const login = async (
  baseUrl: string,
  route: string,
  email: string,
  password: string,
): Promise<string> => {
  const adminLogin = route.includes('/auth/admin/');
  if (adminLogin) await giveAdminMfa(email);
  const response = await api(baseUrl, 'POST', route, { email, password });
  let token = response.body?.data?.tokens?.accessToken;
  if (!token && adminLogin && response.body?.data?.mfaChallengeToken) {
    const finish = await api(baseUrl, 'POST', '/auth/login/mfa', {
      mfaChallengeToken: response.body.data.mfaChallengeToken,
      code: currentAdminCode(),
    });
    token = finish.body?.data?.tokens?.accessToken;
    assert.ok(
      finish.status === 200 && token,
      `${route} MFA failed: ${JSON.stringify(finish.body)}`,
    );
  }
  assert.ok(
    response.status === 200 && token,
    `${route} login failed: ${JSON.stringify(response.body)}`,
  );
  return token as string;
};

const customerSignIn = async (baseUrl: string, email: string): Promise<string> => {
  await redis.del(`otp:cooldown:${email}`, `otp:hourly:${email}`);
  const session = await api(baseUrl, 'POST', '/auth/customer/request-otp', { email });
  assert.equal(session.status, 200, JSON.stringify(session.body));
  const loginResponse = await api(baseUrl, 'POST', '/auth/customer/verify-otp', {
    authSessionId: session.body.data.authSessionId,
    email,
    otp: '123456',
  });
  const token = loginResponse.body?.data?.tokens?.accessToken;
  assert.ok(
    (loginResponse.status === 200 || loginResponse.status === 201) && token,
    JSON.stringify(loginResponse.body),
  );
  return token as string;
};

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
      FOLDER,
      '--reporters',
      'cli,json',
      '--reporter-json-export',
      REPORT_JSON,
      '--color',
      'off',
      '--timeout-request',
      '30000',
    ];
    const child = spawn(
      'npx',
      args.map((arg) => `"${arg}"`),
      { cwd: ROOT, shell: true, stdio: 'inherit' },
    );
    child.on('close', (code) => resolve(code ?? 1));
  });

const cleanupCustomer = async (email: string): Promise<void> => {
  const user = await prisma.user.findUnique({
    where: { email },
    include: { customerProfile: true },
  });
  if (!user) return;
  if (user.customerProfile) {
    const rides = await prisma.ride.findMany({ where: { customerId: user.customerProfile.id } });
    const rideIds = rides.map((ride) => ride.id);
    if (rideIds.length > 0) {
      const offers = await prisma.rideOffer.findMany({ where: { rideId: { in: rideIds } } });
      await prisma.dispatchEventOutbox.deleteMany({ where: { rideId: { in: rideIds } } });
      await prisma.rideIdempotencyRecord.deleteMany({ where: { rideId: { in: rideIds } } });
      await prisma.rideEventOutbox.deleteMany({ where: { rideId: { in: rideIds } } });
      await prisma.rideAssignment.deleteMany({ where: { rideId: { in: rideIds } } });
      await prisma.rideStatusHistory.deleteMany({ where: { rideId: { in: rideIds } } });
      await prisma.rideOffer.deleteMany({ where: { rideId: { in: rideIds } } });
      for (const offer of offers) {
        await redis.del(`dispatch:offer:${offer.id}`).catch(() => undefined);
      }
      await purgeCancellations(prisma, rideIds);
      await prisma.paymentRefund.deleteMany({ where: { payment: { rideId: { in: rideIds } } } });
      await prisma.payment.deleteMany({ where: { rideId: { in: rideIds } } });
      await prisma.ride.deleteMany({ where: { id: { in: rideIds } } });
    }
  }
  await prisma.notification.deleteMany({ where: { userId: user.id } });
  await prisma.session.deleteMany({ where: { userId: user.id } });
  await prisma.user.delete({ where: { id: user.id } });
};

async function main(): Promise<number> {
  const server = http.createServer(createApp());
  const stopOutboxRelay = startLocalOutboxRelay();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const baseUrl = `http://127.0.0.1:${port}/api/v1`;
  setEnv('baseUrl', baseUrl);
  setEnv('serverUrl', `http://127.0.0.1:${port}`);
  setEnv('runId', RUN);

  const customerEmail = `part14.${RUN}@deligo.test`;
  for (const key of [
    'part14RideId',
    'part14OfferId',
    'part14SessionId',
    'part14RejectRideId',
    'part14RejectOfferId',
    'part14StopRideId',
    'part14StopSessionId',
    'part14RetriedSessionId',
  ]) {
    setEnv(key, '');
  }
  setEnv('part14UnknownOfferId', '00000000-0000-4000-8000-000000000000');

  let fixtures: Awaited<ReturnType<typeof createPart13Fixtures>> | undefined;
  try {
    setEnv('part14CustomerToken', await customerSignIn(baseUrl, customerEmail));
    fixtures = await createPart13Fixtures(prisma);
    setEnv(
      'part14DriverToken',
      await login(baseUrl, '/auth/driver/login', fixtures.driverEmail, fixtures.password),
    );
    setEnv(
      'part14SecondDriverToken',
      await login(baseUrl, '/auth/driver/login', fixtures.secondDriverEmail, fixtures.password),
    );
    setEnv(
      'part14AdminToken',
      await login(baseUrl, '/auth/admin/login', fixtures.adminEmail, fixtures.password),
    );
    setEnv('part14DriverProfileId', fixtures.driverProfileId);
    setEnv('part14SecondDriverProfileId', fixtures.secondDriverProfileId);

    fs.mkdirSync(TEMP_DIR, { recursive: true });
    fs.writeFileSync(TEMP_ENVIRONMENT, JSON.stringify({ ...template, values }, null, 2), 'utf8');

    const code = await runNewman();
    if (fs.existsSync(REPORT_JSON)) {
      const report = JSON.parse(fs.readFileSync(REPORT_JSON, 'utf8')) as {
        run: {
          stats: Record<string, { total?: number; failed?: number }>;
          executions: Array<{
            item: { name: string };
            assertions: Array<{ assertion: string; error?: { message?: string } }>;
          }>;
        };
      };
      const stats = report.run.stats;
      console.log(
        `\nPart 14 Postman: requests ${stats.requests?.total ?? 0}, ` +
          `assertions ${stats.assertions?.total ?? 0}, failed assertions ${stats.assertions?.failed ?? 0}`,
      );
      const failures = report.run.executions.flatMap((execution) =>
        (execution.assertions ?? [])
          .filter((assertion) => assertion.error)
          .map((assertion) => `${execution.item.name}: ${assertion.assertion}`),
      );
      for (const failure of failures.slice(0, 20)) console.log(` - ${failure}`);
    }
    return code;
  } finally {
    await cleanupCustomer(customerEmail).catch(() => undefined);
    if (fixtures) await fixtures.cleanup().catch(() => undefined);
    await prisma.notification.deleteMany({ where: { title: 'New ride request' } }).catch(() => undefined);
    fs.rmSync(TEMP_DIR, { recursive: true, force: true });
    stopOutboxRelay();
    server.close();
    await prisma.$disconnect();
    redis.disconnect();
  }
}

main()
  .then((code) => process.exit(code))
  .catch(async (err) => {
    console.error(err);
    await prisma.$disconnect().catch(() => undefined);
    redis.disconnect();
    process.exit(1);
  });
