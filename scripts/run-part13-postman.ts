/**
 * Runs the Part 13 Ride Management folder of the unified Postman collection with Newman against an
 * in-process API.
 *
 * - Local throwaway database and local Redis only (the guard refuses anything else).
 * - Creates a fresh customer through the development OTP flow, so an earlier ride cannot make the
 *   create request ambiguous.
 * - Signs in the seeded Driver, Operator, Fleet Manager and Admin.
 * - Writes reports to a temporary folder and removes it afterwards.
 *
 * Run: `npm run test:postman:part13`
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
const FOLDER = '13 - Part 13 Ride Management';
const TEMP_DIR = path.join(ROOT, '.tmp-part13-postman');
const TEMP_ENVIRONMENT = path.join(TEMP_DIR, 'environment.json');
const REPORT_JSON = path.join(TEMP_DIR, 'part13-newman.json');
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
      {
        cwd: ROOT,
        shell: true,
        stdio: 'inherit',
      },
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
    await purgeCancellations(
      prisma,
      rides.map((r) => r.id),
    );
    await prisma.paymentRefund.deleteMany({
      where: { payment: { rideId: { in: rides.map((r) => r.id) } } },
    });
    await prisma.payment.deleteMany({ where: { rideId: { in: rides.map((r) => r.id) } } });
    for (const ride of rides) {
      await prisma.rideIdempotencyRecord.deleteMany({ where: { rideId: ride.id } });
      await prisma.rideEventOutbox.deleteMany({ where: { rideId: ride.id } });
      await prisma.rideAssignment.deleteMany({ where: { rideId: ride.id } });
      await prisma.rideStatusHistory.deleteMany({ where: { rideId: ride.id } });
      await prisma.rideOffer.deleteMany({ where: { rideId: ride.id } });
      await prisma.ride.delete({ where: { id: ride.id } });
    }
  }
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
  const serverUrl = `http://127.0.0.1:${port}`;

  setEnv('baseUrl', baseUrl);
  setEnv('serverUrl', serverUrl);
  setEnv('runId', RUN);

  const customerEmail = `part13.${RUN}@deligo.test`;
  const otherCustomerEmail = `part13.other.${RUN}@deligo.test`;
  let fixtures: Awaited<ReturnType<typeof createPart13Fixtures>> | undefined;
  try {
    setEnv('part13CustomerToken', await customerSignIn(baseUrl, customerEmail));
    setEnv('part13OtherCustomerToken', await customerSignIn(baseUrl, otherCustomerEmail));
    fixtures = await createPart13Fixtures(prisma);
    setEnv(
      'part13DriverToken',
      await login(baseUrl, '/auth/driver/login', fixtures.driverEmail, fixtures.password),
    );
    setEnv(
      'part13SecondDriverToken',
      await login(baseUrl, '/auth/driver/login', fixtures.secondDriverEmail, fixtures.password),
    );
    setEnv('part13SecondDriverProfileId', fixtures.secondDriverProfileId);
    setEnv(
      'part13OperatorToken',
      await login(baseUrl, '/auth/operator/login', fixtures.operatorEmail, fixtures.password),
    );
    setEnv(
      'part13FleetManagerToken',
      await login(baseUrl, '/auth/fleet-manager/login', fixtures.fleetEmail, fixtures.password),
    );
    setEnv(
      'part13AdminToken',
      await login(baseUrl, '/auth/admin/login', fixtures.adminEmail, fixtures.password),
    );
    setEnv('part13RideId', '');
    setEnv('part13RideReference', '');
    setEnv('part13CancelRideId', '');

    fs.mkdirSync(TEMP_DIR, { recursive: true });
    fs.writeFileSync(TEMP_ENVIRONMENT, JSON.stringify({ ...template, values }, null, 2), 'utf8');

    const code = await runNewman();
    return code;
  } finally {
    await cleanupCustomer(customerEmail).catch(() => undefined);
    await cleanupCustomer(otherCustomerEmail).catch(() => undefined);
    if (fixtures) await fixtures.cleanup().catch(() => undefined);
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
