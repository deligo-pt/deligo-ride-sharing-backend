/**
 * Runs the Part 17 Payment Management folder of the unified Postman collection with Newman
 * against an in-process API using local throwaway infrastructure and MockPaymentGateway.
 *
 * Run: `npm run test:postman:part17`
 */
import './helpers/isolated-redis-db';
import './helpers/local-only-env';
import './helpers/without-step-up';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import jwt from 'jsonwebtoken';

/* eslint-disable @typescript-eslint/no-require-imports -- modules load after the env guard */
const prisma = (require('../src/config/db') as typeof import('../src/config/db')).default;
const { config } = require('../src/config') as typeof import('../src/config');
const { createApp } = require('../src/app') as typeof import('../src/app');
const { redis } = require('../src/utils/redis') as typeof import('../src/utils/redis');
const { grantAdminPermissions } =
  require('./helpers/admin-permissions') as typeof import('./helpers/admin-permissions');

const ROOT = path.resolve(__dirname, '..');
const COLLECTION = path.join(ROOT, 'postman', 'DeliGo Ride-Sharing API.postman_collection.json');
const ENVIRONMENT = path.join(ROOT, 'postman', 'DeliGo-TVDE-Local.postman_environment.json');
const FOLDER = '17 - Part 17 Payment Management';
const RUN = crypto.randomBytes(4).toString('hex');
const TEMP_DIR = path.join(os.tmpdir(), `deligo-part17-postman-${RUN}`);
const TEMP_ENVIRONMENT = path.join(TEMP_DIR, 'environment.json');

interface EnvValue {
  key: string;
  value?: string;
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
      'cli',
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

const tokenFor = async (user: { id: string; role: 'ADMIN' | 'CUSTOMER' }): Promise<string> => {
  const session = await prisma.session.create({
    data: {
      userId: user.id,
      tokenHash: crypto.randomBytes(24).toString('hex'),
      expiresAt: new Date(Date.now() + 3_600_000),
      mfaVerifiedAt: new Date(),
    },
  });
  return jwt.sign(
    {
      sub: user.id,
      role: user.role,
      sessionId: session.id,
      jti: crypto.randomUUID(),
      iatMs: Date.now(),
    },
    config.jwt.accessSecret,
    { algorithm: 'HS256', expiresIn: 3600 },
  );
};

async function main(): Promise<void> {
  const server = http.createServer(createApp());
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const address = server.address() as AddressInfo;
  setEnv('baseUrl', `http://127.0.0.1:${address.port}/api/v1`);
  setEnv('serverUrl', `http://127.0.0.1:${address.port}`);

  let customerUserId: string | null = null;
  let customerProfileId: string | null = null;
  let rideId: string | null = null;
  let exitCode: number;

  try {
    const admin = await prisma.user.create({
      data: {
        email: `part17.postman.${RUN}.admin@deligo.test`,
        role: 'ADMIN',
        status: 'ACTIVE',
        isEmailVerified: true,
        referralCode: `P17A${crypto.randomBytes(4).toString('hex')}`.toUpperCase(),
      },
    });
    await grantAdminPermissions(admin.id, [
      'admin:payment:view',
      'admin:payment-reconciliation:view',
      'admin:refund:initiate',
      'admin:refund:approve',
      'admin:refund:view',
    ]);

    // Maker-checker: the refund the first admin asks for is approved by a different administrator.
    const checker = await prisma.user.create({
      data: {
        email: `part17.postman.${RUN}.checker@deligo.test`,
        role: 'ADMIN',
        status: 'ACTIVE',
        isEmailVerified: true,
        referralCode: `P17K${crypto.randomBytes(4).toString('hex')}`.toUpperCase(),
      },
    });
    await grantAdminPermissions(checker.id, ['admin:refund:approve', 'admin:approval:view']);

    const customer = await prisma.user.create({
      data: {
        email: `part17.postman.${RUN}.customer@deligo.test`,
        role: 'CUSTOMER',
        status: 'ACTIVE',
        isEmailVerified: true,
        referralCode: `P17C${crypto.randomBytes(4).toString('hex')}`.toUpperCase(),
      },
    });
    customerUserId = customer.id;
    const profile = await prisma.customerProfile.create({
      data: { userId: customer.id, accountStatus: 'ACTIVE' },
    });
    customerProfileId = profile.id;

    const ride = await prisma.ride.create({
      data: {
        rideReference: `RIDE-P17-PM-${RUN}`.toUpperCase(),
        customerId: profile.id,
        pickupAddress: 'Aeroporto de Lisboa',
        pickupLatitude: 38.7742,
        pickupLongitude: -9.1342,
        dropoffAddress: 'Gare do Oriente',
        dropoffLatitude: 38.7678,
        dropoffLongitude: -9.099,
        estimatedFare: 20,
        currency: 'EUR',
        status: 'COMPLETED',
        startedAt: new Date(Date.now() - 3_600_000),
        completedAt: new Date(),
      },
    });
    rideId = ride.id;

    setEnv('part17Run', RUN);
    setEnv('part17Provider', 'MOCK');
    setEnv('mockWebhookSecret', process.env.PAYMENT_MOCK_WEBHOOK_SECRET ?? '');
    setEnv('part17CustomerToken', await tokenFor(customer as never));
    setEnv('part17AdminToken', await tokenFor(admin as never));
    setEnv('part17CheckerToken', await tokenFor(checker as never));
    setEnv('part17RideId', ride.id);
    setEnv('part17RefundIdempotencyKey', `part17-refund-${RUN}`);

    fs.mkdirSync(TEMP_DIR, { recursive: true });
    fs.writeFileSync(TEMP_ENVIRONMENT, JSON.stringify({ ...template, values }, null, 2), 'utf8');
    exitCode = await runNewman();
  } finally {
    try {
      const payments = await prisma.payment.findMany({
        where: {
          OR: [
            ...(rideId ? [{ rideId }] : []),
            ...(customerProfileId ? [{ customerId: customerProfileId }] : []),
          ],
        },
        select: { id: true },
      });
      const paymentIds = payments.map((row) => row.id);
      if (paymentIds.length > 0) {
        await prisma.paymentWebhookEvent
          .deleteMany({ where: { paymentId: { in: paymentIds } } })
          .catch(() => undefined);
        await prisma.paymentRefund
          .deleteMany({ where: { paymentId: { in: paymentIds } } })
          .catch(() => undefined);
        await prisma.payment
          .deleteMany({ where: { id: { in: paymentIds } } })
          .catch(() => undefined);
      }
      await prisma.paymentWebhookEvent
        .deleteMany({ where: { providerEventId: { contains: RUN } } })
        .catch(() => undefined);
      if (customerProfileId) {
        await prisma.paymentMethod
          .deleteMany({ where: { customerId: customerProfileId } })
          .catch(() => undefined);
        await prisma.auditLog
          .deleteMany({
            where: {
              action: 'PAYMENT_METHOD_REMOVED',
              ...(customerUserId ? { actorId: customerUserId } : {}),
            },
          })
          .catch(() => undefined);
      }
      if (rideId) {
        await prisma.rideFare.deleteMany({ where: { rideId } }).catch(() => undefined);
        await prisma.ride.deleteMany({ where: { id: rideId } }).catch(() => undefined);
      }
      if (customerProfileId) {
        await prisma.customerProfile
          .deleteMany({ where: { id: customerProfileId } })
          .catch(() => undefined);
      }
      if (customerUserId) {
        await prisma.user.deleteMany({ where: { id: customerUserId } }).catch(() => undefined);
      }
    } catch (cleanupError) {
      console.warn('Part 17 Postman cleanup warning:', cleanupError);
    }
    fs.rmSync(TEMP_DIR, { recursive: true, force: true });
    server.close();
    await prisma.$disconnect();
    redis.disconnect();
  }
  if (exitCode !== 0) process.exit(exitCode);
  console.log('Part 17 Postman collection passed');
  process.exit(0);
}

void main().catch((err: unknown) => {
  console.error('Part 17 Postman runner failed:', err);
  process.exit(1);
});
