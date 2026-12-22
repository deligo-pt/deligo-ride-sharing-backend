/**
 * Runs the Part 18 Wallet & Transaction Management folder of the unified Postman collection with Newman
 * against an in-process API using local throwaway infrastructure and the mock payment provider.
 *
 * Run: `npm run test:postman:part18`
 */
import './helpers/isolated-redis-db';
import './helpers/local-only-env';
import './helpers/without-step-up';

// Part 18 feature flags default to off; the runner enables them for this process only.
process.env.WALLET_TOP_UP_ENABLED = 'true';
process.env.WALLET_PAYMENT_ENABLED = 'true';
process.env.WALLET_SPLIT_PAYMENT_ENABLED = 'true';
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
const { purgeWalletData } =
  require('./helpers/purge-wallet-ledger') as typeof import('./helpers/purge-wallet-ledger');
const { withoutAuditedUsers } =
  require('./helpers/audited-users') as typeof import('./helpers/audited-users');
const { grantAdminPermissions } =
  require('./helpers/admin-permissions') as typeof import('./helpers/admin-permissions');

const ROOT = path.resolve(__dirname, '..');
const COLLECTION = path.join(ROOT, 'postman', 'DeliGo Ride-Sharing API.postman_collection.json');
const ENVIRONMENT = path.join(ROOT, 'postman', 'DeliGo-TVDE-Local.postman_environment.json');
const FOLDER = '18 - Part 18 Wallet & Transaction Management';
const RUN = crypto.randomBytes(4).toString('hex');
const TEMP_DIR = path.join(os.tmpdir(), `deligo-part18-postman-${RUN}`);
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
  let pricingConfigId: string | null = null;
  const adminIds: string[] = [];
  let exitCode: number;

  const makeAdmin = async (label: string, codes: string[]) => {
    const user = await prisma.user.create({
      data: {
        email: `part18.postman.${RUN}.${label}@deligo.test`,
        role: 'ADMIN',
        status: 'ACTIVE',
        isEmailVerified: true,
        referralCode: `P18${label[0].toUpperCase()}${crypto.randomBytes(4).toString('hex')}`.toUpperCase(),
      },
    });
    adminIds.push(user.id);
    await grantAdminPermissions(user.id, codes);
    return user;
  };

  try {
    const admin = await makeAdmin('admin', [
      'admin:wallet:view',
      'admin:financial-adjustment:create',
      'admin:wallet:status-change',
      'admin:wallet-ledger:view',
      'admin:wallet-reconciliation:view',
    ]);
    // Maker-checker: the adjustment the first admin asks for is approved by a different administrator.
    const checker = await makeAdmin('checker', [
      'admin:financial-adjustment:approve',
      'admin:approval:view',
    ]);

    const customer = await prisma.user.create({
      data: {
        email: `part18.postman.${RUN}.customer@deligo.test`,
        role: 'CUSTOMER',
        status: 'ACTIVE',
        isEmailVerified: true,
        referralCode: `P18C${crypto.randomBytes(4).toString('hex')}`.toUpperCase(),
      },
    });
    customerUserId = customer.id;
    const profile = await prisma.customerProfile.create({
      data: { userId: customer.id, accountStatus: 'ACTIVE' },
    });
    customerProfileId = profile.id;

    const pricingConfig = await prisma.pricingConfig.create({
      data: {
        name: `part18-postman-${RUN}`,
        version: 1,
        baseFare: 2,
        pricePerKm: 1,
        pricePerMinute: 0.5,
        minimumFare: 5,
        waitingChargePerMinute: 0.2,
        freeWaitingMinutes: 3,
        bookingFee: 0.5,
        surgeMultiplier: 1,
        surgeEnabled: false,
        surgeEligibleComponents: [],
        currency: 'EUR',
        status: 'ACTIVE',
        effectiveFrom: new Date(Date.now() - 86_400_000),
        createdBy: admin.id,
      },
    });
    pricingConfigId = pricingConfig.id;

    const ride = await prisma.ride.create({
      data: {
        rideReference: `RIDE-P18-PM-${RUN}`.toUpperCase(),
        customerId: profile.id,
        pickupAddress: 'Aeroporto de Lisboa',
        pickupLatitude: 38.7742,
        pickupLongitude: -9.1342,
        dropoffAddress: 'Gare do Oriente',
        dropoffLatitude: 38.7678,
        dropoffLongitude: -9.099,
        estimatedFare: 12,
        currency: 'EUR',
        paymentMethod: 'WALLET',
        status: 'COMPLETED',
        startedAt: new Date(Date.now() - 3_600_000),
        completedAt: new Date(),
      },
    });
    rideId = ride.id;
    await prisma.rideFare.create({
      data: {
        rideId: ride.id,
        customerId: profile.id,
        pricingConfigId: pricingConfig.id,
        pricingConfigVersion: 1,
        distance: 5,
        duration: 12,
        waitingDuration: 0,
        distanceSource: 'VERIFIED_TRACKING',
        durationSource: 'RIDE_TIMESTAMPS',
        fareBreakdown: { finalPayableAmount: 12, currency: 'EUR' },
        pricingSnapshot: { calculationVersion: '16.1', finalPayableAmount: 12 },
        subtotal: 12,
        discountAmount: 0,
        taxAmount: 0,
        finalPayableAmount: 12,
        currency: 'EUR',
        calculationVersion: '16.1',
        calculatedAt: new Date(),
      },
    });

    setEnv('part18Run', RUN);
    setEnv('part18CustomerToken', await tokenFor(customer as never));
    setEnv('part18AdminToken', await tokenFor(admin as never));
    setEnv('part18CheckerToken', await tokenFor(checker as never));
    setEnv('part18RideId', ride.id);
    setEnv('part18TopUpKey', `part18-topup-${RUN}`);
    setEnv('part18AdjustmentKey', `part18-adjust-${RUN}`);
    setEnv('part18PaymentKey', `part18-pay-${RUN}`);

    fs.mkdirSync(TEMP_DIR, { recursive: true });
    fs.writeFileSync(TEMP_ENVIRONMENT, JSON.stringify({ ...template, values }, null, 2), 'utf8');
    exitCode = await runNewman();
  } finally {
    try {
      if (customerProfileId) {
        await prisma.payment
          .deleteMany({ where: { customerId: customerProfileId } })
          .catch(() => undefined);
      }
      if (customerUserId) await purgeWalletData(prisma, [customerUserId]).catch(() => undefined);
      if (rideId) {
        await prisma.rideFare.deleteMany({ where: { rideId } }).catch(() => undefined);
        await prisma.ride.deleteMany({ where: { id: rideId } }).catch(() => undefined);
      }
      if (pricingConfigId) {
        await prisma.pricingConfig.deleteMany({ where: { id: pricingConfigId } }).catch(() => undefined);
      }
      if (customerProfileId) {
        await prisma.customerProfile.deleteMany({ where: { id: customerProfileId } }).catch(() => undefined);
      }
      // Audit entries are append-only and keep the accounts they name.
      const removable = await withoutAuditedUsers(
        prisma,
        [...(customerUserId ? [customerUserId] : []), ...adminIds],
      );
      for (const id of removable) await prisma.user.deleteMany({ where: { id } }).catch(() => undefined);
    } catch (cleanupError) {
      console.warn('Part 18 Postman cleanup warning:', cleanupError);
    }
    fs.rmSync(TEMP_DIR, { recursive: true, force: true });
    server.close();
    await prisma.$disconnect();
    redis.disconnect();
  }
  if (exitCode !== 0) process.exit(exitCode);
  console.log('Part 18 Postman collection passed');
  process.exit(0);
}

void main().catch((err: unknown) => {
  console.error('Part 18 Postman runner failed:', err);
  process.exit(1);
});
