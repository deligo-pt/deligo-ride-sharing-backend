import './part19-env';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import jwt from 'jsonwebtoken';
import type { AddressInfo } from 'node:net';
import type { FleetManagerPermission, PaymentStatus, Prisma, User, UserRole } from '@prisma/client';
import { createApp } from '../../src/app';
import { config } from '../../src/config';
import prisma from '../../src/config/db';
import { EarningIntegrationService } from '../../src/modules/earning/earning.integration.service';
import { EarningService } from '../../src/modules/earning/earning.service';
import { redis } from '../../src/utils/redis';
import { grantAdminPermissions } from './admin-permissions';
import { withoutAuditedUsers } from './audited-users';

/** Shared by the Part 19 suites: the HTTP client, accounts, completed Rides and cleanup. */

export const RUN = crypto.randomBytes(4).toString('hex');

export interface ApiResult {
  status: number;
  body: any;
  text: string;
}
export interface Account {
  user: User;
  token: string;
}
export interface TestDriver extends Account {
  driverId: string;
}
export interface TestOperator extends Account {
  operatorId: string;
}

let server: http.Server;
let base = '';

export const serverUrl = (): string => base;

let passed = 0;
let failed = 0;
let customerId = '';
let pricingConfigId = '';
const userIds: string[] = [];

export const test = async (name: string, body: () => Promise<void>): Promise<void> => {
  try {
    await body();
    passed += 1;
    console.log(`- ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`✗ ${name}\n`, err);
  }
};

export const call = async (
  method: string,
  path: string,
  token?: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<ApiResult> => {
  const limits = await redis.keys('rl:*');
  if (limits.length > 0) await redis.del(...limits);
  const response = await fetch(`${base}/api/v1${path}`, {
    method,
    headers: {
      ...(body !== undefined && { 'content-type': 'application/json' }),
      ...(token && { authorization: `Bearer ${token}` }),
      ...headers,
    },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null, text };
};

export const expectStatus = (result: ApiResult, status: number, code?: string): void => {
  assert.equal(result.status, status, `HTTP ${result.status}: ${result.text}`);
  if (code) assert.equal(result.body.code, code, result.text);
};

export const key = (): Record<string, string> => ({
  'Idempotency-Key': `k-${crypto.randomUUID()}`,
});

const tokenFor = async (user: User): Promise<string> => {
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

const makeAccount = async (role: UserRole, label: string): Promise<Account> => {
  const user = await prisma.user.create({
    data: {
      email: `part19.${RUN}.${label}.${crypto.randomBytes(3).toString('hex')}@deligo.test`,
      phone: `+3519${crypto.randomInt(10_000_000, 99_999_999)}`,
      firstName: 'Part19',
      lastName: label,
      role,
      status: 'ACTIVE',
      isEmailVerified: true,
      referralCode: `P19${crypto.randomBytes(5).toString('hex')}`.toUpperCase(),
    },
    omit: { fid: false },
  });
  userIds.push(user.id);
  return { user, token: await tokenFor(user) };
};

export const makeAdmin = async (label: string, codes: string[]): Promise<Account> => {
  const account = await makeAccount('ADMIN', label);
  if (codes.length > 0) await grantAdminPermissions(account.user.id, codes);
  return account;
};

export const makeSuperAdmin = (label: string): Promise<Account> =>
  makeAccount('SUPER_ADMIN', label);

export const makeCustomer = (label: string): Promise<Account> => makeAccount('CUSTOMER', label);

export const makeOperator = async (label: string): Promise<TestOperator> => {
  const account = await makeAccount('TVDE_OPERATOR', label);
  const operator = await prisma.tvdeOperator.create({
    data: { userId: account.user.id, tradingName: `P19 ${label}`, status: 'APPROVED' },
  });
  return { ...account, operatorId: operator.id };
};

export const makeManager = async (
  label: string,
  operatorId: string,
  permissions: FleetManagerPermission[],
): Promise<Account> => {
  const account = await makeAccount('FLEET_MANAGER', label);
  await prisma.operatorMember.create({
    data: {
      userId: account.user.id,
      tvdeOperatorId: operatorId,
      status: 'ACTIVE',
      permissions,
      activatedAt: new Date(),
    },
  });
  return account;
};

export const associate = (driverId: string, operatorId: string): Promise<unknown> =>
  prisma.driverOperatorAssociation.create({
    data: {
      driverProfileId: driverId,
      tvdeOperatorId: operatorId,
      status: 'ACTIVE',
      initiatedBy: 'OPERATOR',
      activatedAt: new Date(Date.now() - 30 * 86_400_000),
      driverConsentAt: new Date(Date.now() - 31 * 86_400_000),
      operatorApprovedAt: new Date(Date.now() - 31 * 86_400_000),
      contractType: 'SERVICE_PROVISION',
    },
  });

export const makeDriver = async (label: string, operatorId?: string): Promise<TestDriver> => {
  const account = await makeAccount('DRIVER', label);
  const profile = await prisma.driverProfile.create({
    data: { userId: account.user.id, accountStatus: 'ACTIVE' },
  });
  if (operatorId) await associate(profile.id, operatorId);
  return { ...account, driverId: profile.id };
};

const component = (type: string, amount: number, extra: object = {}): object => ({
  componentType: type,
  label: type,
  amount,
  direction: 'CHARGE',
  taxable: false,
  ...extra,
});

export interface RideOptions {
  driverId: string | null;
  operatorId: string | null;
  fare?: number;
  completedAt?: Date;
  withFare?: boolean;
  payment?: PaymentStatus | null;
  components?: object[];
  breakdown?: object;
  rideType?: string;
}

/** A completed Ride with its final fare. By default BASE_FARE is the whole fare. */
export const makeRide = async (options: RideOptions): Promise<string> => {
  const fare = options.fare ?? 100;
  const completedAt = options.completedAt ?? new Date();
  const ride = await prisma.ride.create({
    data: {
      rideReference: `RIDE-P19-${RUN}-${crypto.randomBytes(4).toString('hex')}`.toUpperCase(),
      customerId,
      driverProfileId: options.driverId,
      operatorId: options.operatorId,
      rideType: options.rideType ?? 'STANDARD',
      pickupAddress: 'Aeroporto de Lisboa',
      pickupLatitude: 38.7742,
      pickupLongitude: -9.1342,
      dropoffAddress: 'Gare do Oriente',
      dropoffLatitude: 38.7678,
      dropoffLongitude: -9.099,
      estimatedFare: fare,
      paymentMethod: 'CARD',
      status: 'COMPLETED',
      assignedAt: new Date(completedAt.getTime() - 3_600_000),
      startedAt: new Date(completedAt.getTime() - 1_800_000),
      completedAt,
    },
  });
  if (options.withFare !== false) await addFare(ride.id, options);
  if (options.payment !== null) {
    await prisma.payment.create({
      data: {
        paymentReference: `P19-${crypto.randomBytes(8).toString('hex')}`,
        customerId,
        rideId: ride.id,
        amount: fare,
        status: options.payment ?? 'SUCCEEDED',
        provider: 'MOCK',
      },
    });
  }
  return ride.id;
};

export const addFare = async (rideId: string, options: RideOptions): Promise<void> => {
  const fare = options.fare ?? 100;
  await prisma.rideFare.create({
    data: {
      rideId,
      customerId,
      driverId: options.driverId,
      pricingConfigId,
      pricingConfigVersion: 1,
      distance: '10.00',
      duration: 20,
      distanceSource: 'VERIFIED_TRACKING',
      durationSource: 'RIDE_TIMESTAMPS',
      fareBreakdown: {
        components: options.components ?? [component('BASE_FARE', fare)],
        ...options.breakdown,
      } as Prisma.InputJsonObject,
      pricingSnapshot: { calculationVersion: '16.1' },
      subtotal: fare,
      finalPayableAmount: fare,
      currency: 'EUR',
      calculationVersion: '16.1',
      calculatedAt: new Date(),
    },
  });
};

export { component };

/**
 * A successful Part 17 refund and the event it publishes. Part 17 sends the whole Payment as
 * `amount`; the refunded sum is `refundAmount`.
 */
export const refundRide = async (
  rideId: string,
  refundId: string,
  amount: string,
): Promise<void> => {
  const payment = await prisma.payment.findUnique({ where: { rideId } });
  if (payment) {
    await prisma.paymentRefund.createMany({
      skipDuplicates: true,
      data: {
        paymentId: payment.id,
        provider: payment.provider,
        amount,
        currency: 'EUR',
        status: 'SUCCEEDED',
        idempotencyKey: refundId,
      },
    });
  }
  await EarningIntegrationService.onRefundSucceeded({
    rideId,
    refundId,
    amount: payment?.amount.toNumber() ?? 100,
    currency: 'EUR',
    refundAmount: Number(amount),
    refundCurrency: 'EUR',
  });
};

export const policyBody = (overrides: object = {}): object => ({
  name: `Policy ${RUN}`,
  earningType: 'PERCENTAGE',
  percentageRate: '100',
  commissionType: 'PERCENTAGE',
  commissionValue: '20',
  eligibleFareComponents: ['BASE_FARE'],
  effectiveFrom: new Date(Date.now() - 60_000).toISOString(),
  ...overrides,
});

/** An active policy that already applied when the test's Rides completed. */
export const seedPolicy = (
  operatorId: string,
  data: Partial<Prisma.DriverEarningPolicyUncheckedCreateInput> = {},
) =>
  prisma.driverEarningPolicy.create({
    data: {
      policyKey: crypto.randomUUID(),
      name: `Seed ${RUN}`,
      version: 1,
      status: 'ACTIVE',
      earningType: 'PERCENTAGE',
      percentageRate: '100',
      commissionType: 'PERCENTAGE',
      commissionValue: '20',
      eligibleFareComponents: ['BASE_FARE'],
      applicableOperators: [operatorId],
      effectiveFrom: new Date(Date.now() - 20 * 86_400_000),
      createdById: userIds[0],
      updatedById: userIds[0],
      ...data,
    },
  });

/** A Ride that already produced an available earning of `net`. */
export const availableEarning = async (
  driverId: string,
  operatorId: string,
  net: number,
  completedAt?: Date,
) => {
  const rideId = await makeRide({ driverId, operatorId, fare: net / 0.8, completedAt });
  const earning = await EarningService.generateForRide(rideId);
  assert.ok(earning, 'the earning was generated');
  assert.equal(await EarningService.makeAvailable(earning.id), true);
  return prisma.driverEarning.findUniqueOrThrow({ where: { id: earning.id } });
};

export const approveRequest = async (result: ApiResult, checker: Account): Promise<ApiResult> => {
  expectStatus(result, 202);
  const { approvalId, payloadHash } = result.body.data.approval;
  return call('POST', `/admin/approvals/${approvalId}/approve`, checker.token, {
    expectedPayloadHash: payloadHash,
  });
};

/** Net credit on an account for the given ledger sources. */
export const ledgerBalance = async (accountCode: string, sourceIds: string[]): Promise<string> => {
  const sums = await prisma.ledgerEntry.aggregate({
    where: { account: { accountCode }, ledgerTransaction: { sourceId: { in: sourceIds } } },
    _sum: { creditAmount: true, debitAmount: true },
  });
  return (sums._sum.creditAmount?.minus(sums._sum.debitAmount ?? 0) ?? 0).toString();
};

export const start = async (): Promise<void> => {
  server = http.createServer(createApp());
  await new Promise<void>((resolve) => server.listen(0, resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const customer = await makeAccount('CUSTOMER', 'rider');
  customerId = (
    await prisma.customerProfile.create({
      data: { userId: customer.user.id, accountStatus: 'ACTIVE' },
    })
  ).id;
  pricingConfigId = (
    await prisma.pricingConfig.create({
      data: {
        name: `part19-${RUN}`,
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
        createdBy: customer.user.id,
      },
    })
  ).id;
};

/** The finance records are append-only; `app.ledger_purge` is the switch their triggers honour. */
export const cleanup = async (): Promise<void> => {
  const drivers = await prisma.driverProfile.findMany({
    where: { userId: { in: userIds } },
    select: { id: true },
  });
  const byDriver = { driverId: { in: drivers.map((driver) => driver.id) } };
  const operators = await prisma.tvdeOperator.findMany({
    where: { userId: { in: userIds } },
    select: { id: true },
  });
  const operatorIds = operators.map((operator) => operator.id);
  await prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.ledger_purge', 'on', true)`;
      const sources = [
        ...(await tx.driverEarning.findMany({ where: byDriver, select: { id: true } })),
        ...(await tx.driverEarningAdjustment.findMany({ where: byDriver, select: { id: true } })),
        ...(await tx.driverPayout.findMany({ where: byDriver, select: { id: true } })),
      ].map((row) => row.id);
      const payout = { payout: byDriver };
      await tx.driverPayoutAllocation.deleteMany({ where: payout });
      await tx.driverPayoutAttempt.deleteMany({ where: payout });
      await tx.driverPayoutHistory.deleteMany({ where: payout });
      await tx.driverPayout.deleteMany({ where: byDriver });
      await tx.driverPayoutDestinationHistory.deleteMany({ where: { destination: byDriver } });
      await tx.driverPayoutDestination.deleteMany({ where: byDriver });
      await tx.driverEarningAdjustment.deleteMany({ where: byDriver });
      await tx.driverEarningHistory.deleteMany({ where: { earning: byDriver } });
      await tx.driverEarning.deleteMany({ where: byDriver });
      await tx.driverEarningPolicy.deleteMany({
        where: {
          OR: [{ applicableOperators: { hasSome: operatorIds } }, { name: { contains: RUN } }],
        },
      });
      const posted = { sourceId: { in: sources } };
      const journals = { OR: [posted, { reversalOf: posted }] };
      await tx.ledgerEntry.deleteMany({ where: { ledgerTransaction: journals } });
      await tx.ledgerTransaction.deleteMany({ where: { reversalOf: posted } });
      await tx.ledgerTransaction.deleteMany({ where: posted });
    },
    { timeout: 60_000 },
  );
  const rides = { ride: { customerId } };
  await prisma.fareAdjustment.deleteMany({ where: rides });
  await prisma.paymentRefund.deleteMany({ where: { payment: rides } });
  await prisma.payment.deleteMany({ where: rides });
  await prisma.rideFare.deleteMany({ where: rides });
  await prisma.ride.deleteMany({ where: { customerId } });
  await prisma.fareQuote.deleteMany({ where: { pricingConfigId } });
  await prisma.pricingConfig.deleteMany({ where: { id: pricingConfigId } });
  await prisma.driverOperatorAssociation.deleteMany({
    where: { tvdeOperatorId: { in: operatorIds } },
  });
  await prisma.operatorMember.deleteMany({ where: { tvdeOperatorId: { in: operatorIds } } });
  await prisma.operatorAuditLog.deleteMany({ where: { tvdeOperatorId: { in: operatorIds } } });
  await prisma.tvdeOperator.deleteMany({ where: { id: { in: operatorIds } } });
  await prisma.driverProfile.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.customerProfile.deleteMany({ where: { id: customerId } });
  for (const id of await withoutAuditedUsers(prisma, userIds)) {
    await prisma.user.deleteMany({ where: { id } }).catch(() => undefined);
  }
};

export const runSuite = (
  name: string,
  suite: () => Promise<void>,
  beforeCleanup: () => Promise<void> = () => Promise.resolve(),
): void => {
  start()
    .then(suite)
    .then(
      () => {
        if (failed > 0) process.exitCode = 1;
        console.log(`\n${name}: ${passed} passed, ${failed} failed`);
      },
      (err: unknown) => {
        console.error(`\n${name} failed:`, err);
        process.exitCode = 1;
      },
    )
    .then(beforeCleanup)
    .then(() => cleanup())
    .catch((err: unknown) => {
      console.error(`${name} cleanup failed:`, err);
      process.exitCode = 1;
    })
    .finally(() => process.exit());
};
