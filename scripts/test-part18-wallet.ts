import './helpers/isolated-redis-db';
import './helpers/without-step-up';
import './helpers/local-only-env';

// Part 18 feature flags default to off; this suite turns them on for its own process only.
process.env.WALLET_TOP_UP_ENABLED = 'true';
process.env.WALLET_PAYMENT_ENABLED = 'true';
process.env.WALLET_SPLIT_PAYMENT_ENABLED = 'true';
process.env.WALLET_TOP_UP_MIN_AMOUNT = '5';
process.env.WALLET_TOP_UP_MAX_AMOUNT = '500';
process.env.WALLET_MAX_BALANCE = '1000';

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import jwt from 'jsonwebtoken';
import type { AddressInfo } from 'node:net';
import { Prisma, type User as UserRow, type UserRole, type Ride } from '@prisma/client';
import { grantAdminPermissions } from './helpers/admin-permissions';
import { withoutAuditedUsers } from './helpers/audited-users';
import { purgeCancellations } from './helpers/purge-cancellations';
import { purgeWalletData } from './helpers/purge-wallet-ledger';

/** A user row as the app's Prisma client returns it: `fid` is omitted unless selected. */
type User = Omit<UserRow, 'fid'>;

/* eslint-disable @typescript-eslint/no-require-imports -- the app must load after the test env */
const { RidePrepaymentService } =
  require('../src/modules/ride/ride.prepayment.service') as typeof import('../src/modules/ride/ride.prepayment.service');
const { EndedRideSettlementService } =
  require('../src/modules/cancellation-refund/settlement.service') as typeof import('../src/modules/cancellation-refund/settlement.service');
const { registerDomainEventSubscribers } =
  require('../src/modules/events/subscribers') as typeof import('../src/modules/events/subscribers');
const { relayOutboxEvents } =
  require('../src/modules/events/outbox.relay') as typeof import('../src/modules/events/outbox.relay');
const { publishPaymentDomainEvent } =
  require('../src/modules/payment/payment.events') as typeof import('../src/modules/payment/payment.events');
const { createApp } = require('../src/app') as typeof import('../src/app');
const prisma = (require('../src/config/db') as typeof import('../src/config/db')).default;
const { config } = require('../src/config') as typeof import('../src/config');
const { redis } = require('../src/utils/redis') as typeof import('../src/utils/redis');
const { mockPaymentGateway } =
  require('../src/modules/payment/gateway/mock-payment.gateway') as typeof import('../src/modules/payment/gateway/mock-payment.gateway');
const { setPaymentGatewayOverride } =
  require('../src/modules/payment/gateway/payment.gateway.registry') as typeof import('../src/modules/payment/gateway/payment.gateway.registry');
const { WalletIntegrationService } =
  require('../src/modules/wallet/wallet.integration.service') as typeof import('../src/modules/wallet/wallet.integration.service');
const { WalletReservationService } =
  require('../src/modules/wallet/wallet.reservation.service') as typeof import('../src/modules/wallet/wallet.reservation.service');
const { WalletReconciliationService } =
  require('../src/modules/wallet/wallet.reconciliation.service') as typeof import('../src/modules/wallet/wallet.reconciliation.service');
const { WalletMaintenanceService } =
  require('../src/modules/wallet/wallet.maintenance.service') as typeof import('../src/modules/wallet/wallet.maintenance.service');
const { WalletReportService } =
  require('../src/modules/wallet/wallet.report.service') as typeof import('../src/modules/wallet/wallet.report.service');
const { WalletRefundService } =
  require('../src/modules/wallet/wallet.refund.service') as typeof import('../src/modules/wallet/wallet.refund.service');
const { LedgerService } =
  require('../src/modules/wallet/ledger.service') as typeof import('../src/modules/wallet/ledger.service');
const { WalletService } =
  require('../src/modules/wallet/wallet.service') as typeof import('../src/modules/wallet/wallet.service');
/* eslint-enable @typescript-eslint/no-require-imports */

const RUN = crypto.randomBytes(4).toString('hex');
let passed = 0;
let base = '';
const rideIds: string[] = [];
const customerProfileIds: string[] = [];
const customerUserIds: string[] = [];
const adminUserIds: string[] = [];
let admin: { user: User; token: string };
let checker: { user: User; token: string };
let adminNoPerm: { user: User; token: string };
let customerA: { user: User; profileId: string; token: string };
let customerB: { user: User; profileId: string; token: string };
let pricingConfigId = '';
let driverUser: { user: User; token: string };

interface ApiResult {
  status: number;
  body: any;
  text: string;
  headers: Headers;
}

const test = async (name: string, body: () => Promise<void>): Promise<void> => {
  try {
    await body();
  } catch (err) {
    console.error(`✗ ${name}`);
    throw err;
  }
  passed += 1;
  console.log(`- ${name}`);
};

const call = async (
  method: string,
  path: string,
  token?: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<ApiResult> => {
  const keys = await redis.keys('rl:*');
  if (keys.length > 0) await redis.del(...keys);
  const response = await fetch(`${base}/api/v1${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let parsed: any;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  return { status: response.status, body: parsed, text, headers: response.headers };
};

const expectStatus = (result: ApiResult, status: number): void =>
  assert.equal(result.status, status, `HTTP ${result.status}: ${result.text}`);
const expectCode = (result: ApiResult, code: string): void =>
  assert.equal(result.body?.code, code, result.text);

const expectInvalid = (result: ApiResult): void =>
  assert.ok([400, 422].includes(result.status), `HTTP ${result.status}: ${result.text}`);

const key = (): Record<string, string> => ({ 'Idempotency-Key': `k-${crypto.randomUUID()}` });

const tokenFor = async (user: { id: string; role: UserRole }): Promise<string> => {
  const session = await prisma.session.create({
    data: {
      userId: user.id,
      tokenHash: crypto.randomBytes(24).toString('hex'),
      expiresAt: new Date(Date.now() + 3_600_000),
      mfaVerifiedAt: new Date(),
    },
  });
  return jwt.sign(
    { sub: user.id, role: user.role, sessionId: session.id, jti: crypto.randomUUID(), iatMs: Date.now() },
    config.jwt.accessSecret,
    { algorithm: 'HS256', expiresIn: 3600 },
  );
};

const makeUser = async (role: UserRole, label: string): Promise<User> => {
  const user = await prisma.user.create({
    data: {
      email: `part18.${RUN}.${label}@deligo.test`,
      phone: `+3519${crypto.randomInt(10_000_000, 99_999_999)}`,
      firstName: 'Part18',
      lastName: label,
      role,
      status: 'ACTIVE',
      isEmailVerified: true,
      referralCode: `P18${crypto.randomBytes(5).toString('hex')}`.toUpperCase(),
    },
  });
  if (role === 'ADMIN' || role === 'SUPER_ADMIN') adminUserIds.push(user.id);
  return user;
};

const makeCustomer = async (label: string) => {
  const user = await makeUser('CUSTOMER', label);
  const profile = await prisma.customerProfile.create({
    data: { userId: user.id, accountStatus: 'ACTIVE' },
  });
  customerUserIds.push(user.id);
  customerProfileIds.push(profile.id);
  return { user, profileId: profile.id, token: await tokenFor(user) };
};

const makeAdmin = async (label: string, codes: string[]) => {
  const user = await makeUser('ADMIN', label);
  if (codes.length > 0) await grantAdminPermissions(user.id, codes);
  return { user, token: await tokenFor(user) };
};

const makeRide = async (
  customerProfileId: string,
  fare: number,
  paymentMethod: 'WALLET' | 'CARD' = 'WALLET',
): Promise<Ride> => {
  const ride = await prisma.ride.create({
    data: {
      rideReference: `RIDE-P18-${RUN}-${crypto.randomBytes(4).toString('hex')}`.toUpperCase(),
      customerId: customerProfileId,
      pickupAddress: 'Aeroporto de Lisboa',
      pickupLatitude: 38.7742,
      pickupLongitude: -9.1342,
      dropoffAddress: 'Gare do Oriente',
      dropoffLatitude: 38.7678,
      dropoffLongitude: -9.099,
      estimatedFare: fare,
      currency: 'EUR',
      paymentMethod,
      status: 'COMPLETED',
      startedAt: new Date(Date.now() - 3_600_000),
      completedAt: new Date(),
    },
  });
  rideIds.push(ride.id);
  await prisma.rideFare.create({
    data: {
      rideId: ride.id,
      customerId: customerProfileId,
      pricingConfigId,
      pricingConfigVersion: 1,
      distance: new Prisma.Decimal('5.00'),
      duration: 12,
      waitingDuration: 0,
      distanceSource: 'VERIFIED_TRACKING',
      durationSource: 'RIDE_TIMESTAMPS',
      fareBreakdown: { finalPayableAmount: fare, currency: 'EUR' },
      pricingSnapshot: { calculationVersion: '16.1', finalPayableAmount: fare },
      subtotal: new Prisma.Decimal(fare.toFixed(2)),
      discountAmount: new Prisma.Decimal('0.00'),
      taxAmount: new Prisma.Decimal('0.00'),
      finalPayableAmount: new Prisma.Decimal(fare.toFixed(2)),
      currency: 'EUR',
      calculationVersion: '16.1',
      calculatedAt: new Date(),
    },
  });
  return ride;
};

const walletOf = (userId: string) => prisma.wallet.findUniqueOrThrow({ where: { userId } });
const balanceOf = async (userId: string): Promise<string> =>
  (await walletOf(userId)).balance.toFixed(2);

/** Gives a wallet money through the ledger, standing in for an approved adjustment. */
const fund = async (userId: string, amount: string): Promise<void> => {
  await prisma.$transaction((tx) =>
    WalletService.postEntry(tx, {
      userId,
      amount,
      type: 'ADJUSTMENT',
      idempotencyKey: `fund:${crypto.randomUUID()}`,
      description: 'Test funding',
    }),
  );
};

const approve = (approvalId: string, payloadHash: string, token = checker.token) =>
  call('POST', `/admin/approvals/${approvalId}/approve`, token, { expectedPayloadHash: payloadHash });

const requestAdjustment = (
  walletId: string,
  body: Record<string, unknown>,
  token = admin.token,
  headers: Record<string, string> = key(),
) => call('POST', `/admin/wallets/${walletId}/adjustments`, token, body, headers);

const topUp = async (customer: { token: string }, amount: string): Promise<ApiResult> => {
  mockPaymentGateway.reset();
  return call('POST', '/wallet/top-up', customer.token, { amount }, key());
};

const deliverCaptured = async (result: ApiResult): Promise<void> => {
  const payment = result.body.data.payment;
  await WalletIntegrationService.onPaymentConfirmed({
    paymentId: payment.id,
    purpose: 'WALLET_TOP_UP',
    provider: payment.provider,
    paymentReference: payment.paymentReference,
  });
};

/** A paid booking that ends before the trip starts. */
const endWithoutTrip = (rideId: string, status: 'CANCELLED' | 'NO_DRIVER_FOUND' | 'EXPIRED') =>
  prisma.ride.update({ where: { id: rideId }, data: { status, startedAt: null, completedAt: null } });

const refundsOf = async (rideId: string) => {
  const payment = await prisma.payment.findUniqueOrThrow({
    where: { rideId },
    include: { refunds: true },
  });
  return {
    status: payment.status,
    refunds: payment.refunds.map((refund) => `${refund.status} ${refund.amount.toFixed(2)}`),
  };
};

const payByCard = async (token: string, rideId: string, paymentType = 'IMMEDIATE') => {
  mockPaymentGateway.reset();
  expectStatus(
    await call('POST', '/payments', token, { rideId, method: 'CARD', paymentType }, key()),
    201,
  );
};

async function run(): Promise<void> {
  const server = http.createServer(createApp());
  await new Promise<void>((resolve) => server.listen(0, resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    admin = await makeAdmin('admin', [
      'admin:wallet:view',
      'admin:financial-adjustment:create',
      'admin:wallet:status-change',
      'admin:wallet-ledger:view',
      'admin:wallet-reconciliation:view',
    ]);
    checker = await makeAdmin('checker', [
      'admin:financial-adjustment:approve',
      'admin:approval:view',
    ]);
    adminNoPerm = await makeAdmin('noperm', []);
    const pricingConfig = await prisma.pricingConfig.create({
      data: {
        name: `part18-${RUN}`,
        version: 1,
        baseFare: new Prisma.Decimal('2.00'),
        pricePerKm: new Prisma.Decimal('1.00'),
        pricePerMinute: new Prisma.Decimal('0.50'),
        minimumFare: new Prisma.Decimal('5.00'),
        waitingChargePerMinute: new Prisma.Decimal('0.20'),
        freeWaitingMinutes: 3,
        bookingFee: new Prisma.Decimal('0.50'),
        surgeMultiplier: new Prisma.Decimal('1.00'),
        surgeEnabled: false,
        surgeEligibleComponents: [],
        currency: 'EUR',
        status: 'ACTIVE',
        effectiveFrom: new Date(Date.now() - 86_400_000),
        createdBy: admin.user.id,
      },
    });
    pricingConfigId = pricingConfig.id;
    customerA = await makeCustomer('a');
    customerB = await makeCustomer('b');
    driverUser = { user: await makeUser('DRIVER', 'driver'), token: '' };
    driverUser.token = await tokenFor(driverUser.user);

    // ------------------------------------------------------------ wallet creation and view
    await test('a customer wallet is created on first use, owned by the customer profile, in EUR', async () => {
      const result = await call('GET', '/wallet', customerA.token);
      expectStatus(result, 200);
      const wallet = result.body.data.wallet;
      assert.equal(wallet.currency, 'EUR');
      assert.equal(wallet.status, 'ACTIVE');
      assert.equal(wallet.balance, '0.00');
      assert.match(wallet.walletReference, /^WLT-/);
      const row = await walletOf(customerA.user.id);
      assert.equal(row.ownerType, 'CUSTOMER');
      assert.equal(row.ownerId, customerA.profileId);
      assert.equal(row.walletType, 'CUSTOMER_WALLET');
    });

    await test('balance endpoint reports the available balance; the wallet view the full breakdown', async () => {
      const result = await call('GET', '/wallet/balance', customerA.token);
      expectStatus(result, 200);
      assert.equal(result.body.data.balance.availableBalance, '0.00');
      assert.equal(result.body.data.balance.currency, 'EUR');
      const wallet = (await call('GET', '/wallet', customerA.token)).body.data.wallet;
      for (const field of ['balance', 'reservedBalance', 'pendingBalance', 'availableBalance']) {
        assert.equal(wallet[field], '0.00', field);
      }
    });

    await test('only a customer reaches the customer wallet; no token is 401', async () => {
      expectStatus(await call('GET', '/wallet'), 401);
      expectStatus(await call('GET', '/wallet', driverUser.token), 403);
      expectStatus(await call('GET', '/wallet', admin.token), 403);
    });

    // ------------------------------------------------------------ top-up
    await test('top-up needs an idempotency key and a valid amount', async () => {
      const noKey = await call('POST', '/wallet/top-up', customerA.token, { amount: '10.00' });
      expectStatus(noKey, 400);
      expectCode(noKey, 'WALLET_IDEMPOTENCY_KEY_REQUIRED');
      const tooLow = await call('POST', '/wallet/top-up', customerA.token, { amount: '4.99' }, key());
      expectStatus(tooLow, 400);
      expectCode(tooLow, 'WALLET_TOP_UP_AMOUNT_OUT_OF_RANGE');
      const tooHigh = await call('POST', '/wallet/top-up', customerA.token, { amount: '500.01' }, key());
      expectCode(tooHigh, 'WALLET_TOP_UP_AMOUNT_OUT_OF_RANGE');
      expectInvalid(await call('POST', '/wallet/top-up', customerA.token, { amount: '-5' }, key()));
      expectInvalid(await call('POST', '/wallet/top-up', customerA.token, { amount: '10.00', currency: 'USD' }, key()));
    });

    await test('a top-up credits the wallet only after Part 17 reports the capture, and only once', async () => {
      const before = await balanceOf(customerA.user.id);
      const headers = key();
      mockPaymentGateway.reset();
      const created = await call('POST', '/wallet/top-up', customerA.token, { amount: '40.00' }, headers);
      expectStatus(created, 201);
      assert.equal(created.body.data.transaction.type, 'TOP_UP');
      const payment = await prisma.payment.findUniqueOrThrow({ where: { id: created.body.data.payment.id } });
      assert.equal(payment.purpose, 'WALLET_TOP_UP');
      assert.equal(payment.rideId, null);
      assert.equal(await balanceOf(customerA.user.id), before, 'nothing credited by the request itself');

      const replay = await call('POST', '/wallet/top-up', customerA.token, { amount: '40.00' }, headers);
      expectStatus(replay, 200);
      assert.equal(replay.headers.get('idempotent-replay'), 'true');
      assert.equal(replay.body.data.transaction.id, created.body.data.transaction.id);
      const conflict = await call('POST', '/wallet/top-up', customerA.token, { amount: '41.00' }, headers);
      expectStatus(conflict, 409);
      expectCode(conflict, 'WALLET_IDEMPOTENCY_CONFLICT');

      await deliverCaptured(created);
      await deliverCaptured(created);
      assert.equal(await balanceOf(customerA.user.id), (Number(before) + 40).toFixed(2));
      const row = await prisma.walletTransaction.findUniqueOrThrow({
        where: { id: created.body.data.transaction.id },
      });
      assert.equal(row.status, 'COMPLETED');
      assert.ok(row.ledgerTransactionId);
      assert.equal((await walletOf(customerA.user.id)).pendingBalance.toFixed(2), '0.00');
    });

    await test('a cancelled top-up payment cancels the pending top-up and credits nothing', async () => {
      const before = await balanceOf(customerA.user.id);
      const created = await topUp(customerA, '25.00');
      expectStatus(created, 201);
      const paymentId = created.body.data.payment.id;
      // An event alone changes nothing: Part 18 re-reads the payment, which here still succeeded.
      await WalletIntegrationService.onPaymentFailed('payment.cancelled', { paymentId, purpose: 'WALLET_TOP_UP' });
      assert.equal(
        (await prisma.walletTransaction.findUniqueOrThrow({ where: { id: created.body.data.transaction.id } })).status,
        'PENDING',
      );
      await prisma.payment.update({ where: { id: paymentId }, data: { status: 'CANCELLED' } });
      await WalletIntegrationService.onPaymentFailed('payment.cancelled', { paymentId, purpose: 'WALLET_TOP_UP' });
      const row = await prisma.walletTransaction.findUniqueOrThrow({
        where: { id: created.body.data.transaction.id },
      });
      assert.equal(row.status, 'CANCELLED');
      assert.equal(await balanceOf(customerA.user.id), before);
      assert.equal((await walletOf(customerA.user.id)).pendingBalance.toFixed(2), '0.00');
    });

    await test('a top-up past the maximum wallet balance is refused', async () => {
      await fund(customerB.user.id, '990.00');
      const result = await topUp(customerB, '20.00');
      expectStatus(result, 409);
      expectCode(result, 'WALLET_MAX_BALANCE_EXCEEDED');
    });

    // ------------------------------------------------------------ history and isolation
    await test("history is the customer's own, filterable and paginated", async () => {
      const result = await call('GET', '/wallet/transactions?type=TOP_UP&limit=1&page=1', customerA.token);
      expectStatus(result, 200);
      assert.equal(result.body.data.transactions.length, 1);
      assert.equal(result.body.data.transactions[0].type, 'TOP_UP');
      expectInvalid(await call('GET', '/wallet/transactions?type=NOPE', customerA.token));
      const other = await call('GET', '/wallet/transactions', customerB.token);
      const ids = new Set(other.body.data.transactions.map((row: { id: string }) => row.id));
      const mine = await call('GET', '/wallet/transactions', customerA.token);
      for (const row of mine.body.data.transactions) assert.ok(!ids.has(row.id), 'no cross-customer rows');
    });

    // ------------------------------------------------------------ wallet payment
    await test('a booked ride is prepaid from the wallet on its estimate, which starts the search', async () => {
      const ride = await makeRide(customerA.profileId, 12);
      await prisma.rideFare.deleteMany({ where: { rideId: ride.id } });
      await prisma.ride.update({
        where: { id: ride.id },
        data: { status: 'REQUESTED', driverProfileId: null, completedAt: null },
      });
      const before = Number(await balanceOf(customerA.user.id));
      const paid = await call('POST', '/wallet/payments', customerA.token, { rideId: ride.id }, key());
      expectStatus(paid, 201);
      const estimate = Number(ride.estimatedFare);
      assert.equal(await balanceOf(customerA.user.id), (before - estimate).toFixed(2));
      assert.equal(await RidePrepaymentService.startSearchForPaidRide(ride.id), true);
      await prisma.ride.update({ where: { id: ride.id }, data: { status: 'CANCELLED' } });
    });

    await test('a wallet payment debits atomically, records a Part 17 payment and replays', async () => {
      const ride = await makeRide(customerA.profileId, 12);
      const before = Number(await balanceOf(customerA.user.id));
      const headers = key();
      const paid = await call('POST', '/wallet/payments', customerA.token, { rideId: ride.id }, headers);
      expectStatus(paid, 201);
      assert.equal(await balanceOf(customerA.user.id), (before - 12).toFixed(2));
      const payment = await prisma.payment.findUniqueOrThrow({ where: { rideId: ride.id } });
      assert.equal(payment.provider, 'WALLET');
      assert.equal(payment.status, 'SUCCEEDED');
      const replay = await call('POST', '/wallet/payments', customerA.token, { rideId: ride.id }, headers);
      expectStatus(replay, 200);
      assert.equal(await balanceOf(customerA.user.id), (before - 12).toFixed(2));
      const other = await call('POST', '/wallet/payments', customerA.token, { rideId: ride.id }, key());
      assert.ok(other.status >= 400, 'a second payment for the same ride is refused');
      assert.equal(await balanceOf(customerA.user.id), (before - 12).toFixed(2));
    });

    await test("a wallet payment refuses another customer's ride and insufficient funds", async () => {
      const rideOfB = await makeRide(customerB.profileId, 5);
      const foreign = await call('POST', '/wallet/payments', customerA.token, { rideId: rideOfB.id }, key());
      assert.ok([403, 404].includes(foreign.status), foreign.text);
      const poor = await makeCustomer('poor');
      const ride = await makeRide(poor.profileId, 9);
      const result = await call('POST', '/wallet/payments', poor.token, { rideId: ride.id }, key());
      assert.ok(result.status >= 400, result.text);
      expectCode(result, 'WALLET_INSUFFICIENT_BALANCE');
      const poorWallet = await prisma.wallet.findUnique({ where: { userId: poor.user.id } });
      assert.ok(!poorWallet || poorWallet.balance.toFixed(2) === '0.00');
    });

    await test('concurrent wallet payments cannot overdraw', async () => {
      const racer = await makeCustomer('racer');
      await fund(racer.user.id, '20.00');
      const rides = await Promise.all([1, 2, 3, 4].map(() => makeRide(racer.profileId, 8)));
      const results = await Promise.all(
        rides.map((ride) => call('POST', '/wallet/payments', racer.token, { rideId: ride.id }, key())),
      );
      const ok = results.filter((r) => r.status === 201).length;
      assert.equal(ok, 2, results.map((r) => r.status).join(','));
      assert.equal(await balanceOf(racer.user.id), '4.00');
    });

    // ------------------------------------------------------------ split payment and reservations
    await test('a split payment reserves the wallet part, then consumes it on capture', async () => {
      const split = await makeCustomer('split');
      await fund(split.user.id, '30.00');
      const ride = await makeRide(split.profileId, 50, 'CARD');
      mockPaymentGateway.reset();
      const created = await call(
        'POST',
        '/wallet/payments',
        split.token,
        { rideId: ride.id, walletAmount: '30.00' },
        key(),
      );
      expectStatus(created, 201);
      let wallet = await walletOf(split.user.id);
      assert.equal(wallet.reservedBalance.toFixed(2), '30.00');
      assert.equal(wallet.balance.toFixed(2), '30.00');
      const payment = await prisma.payment.findUniqueOrThrow({ where: { rideId: ride.id } });
      const event = {
        paymentId: payment.id,
        rideId: ride.id,
        provider: payment.provider,
        paymentReference: payment.paymentReference,
      };
      await WalletIntegrationService.onPaymentConfirmed(event);
      await WalletIntegrationService.onPaymentConfirmed(event);
      wallet = await walletOf(split.user.id);
      assert.equal(wallet.reservedBalance.toFixed(2), '0.00');
      assert.equal(wallet.balance.toFixed(2), '0.00');
    });

    await test('a cancelled external part releases the reservation; an expired one is swept', async () => {
      const split = await makeCustomer('split2');
      await fund(split.user.id, '20.00');
      const ride = await makeRide(split.profileId, 35, 'CARD');
      mockPaymentGateway.reset();
      expectStatus(
        await call('POST', '/wallet/payments', split.token, { rideId: ride.id, walletAmount: '20.00' }, key()),
        201,
      );
      const payment = await prisma.payment.findUniqueOrThrow({ where: { rideId: ride.id } });
      await WalletIntegrationService.onPaymentFailed('payment.cancelled', {
        paymentId: payment.id,
        rideId: ride.id,
        provider: payment.provider,
      });
      let wallet = await walletOf(split.user.id);
      assert.equal(wallet.reservedBalance.toFixed(2), '0.00');
      assert.equal(wallet.balance.toFixed(2), '20.00');

      const second = await makeCustomer('split3');
      await fund(second.user.id, '15.00');
      const ride2 = await makeRide(second.profileId, 30, 'CARD');
      expectStatus(
        await call('POST', '/wallet/payments', second.token, { rideId: ride2.id, walletAmount: '15.00' }, key()),
        201,
      );
      await prisma.walletReservation.updateMany({
        where: { wallet: { userId: second.user.id }, status: 'ACTIVE' },
        data: { expiresAt: new Date(Date.now() - 60_000) },
      });
      assert.ok((await WalletReservationService.expireDue()) >= 1);
      wallet = await walletOf(second.user.id);
      assert.equal(wallet.reservedBalance.toFixed(2), '0.00');
      assert.equal(await WalletReservationService.expireDue(), 0, 'running the sweep twice is safe');
    });

    await test('reserved funds are not available to a second payment', async () => {
      const split = await makeCustomer('split4');
      await fund(split.user.id, '25.00');
      const ride = await makeRide(split.profileId, 40, 'CARD');
      expectStatus(
        await call('POST', '/wallet/payments', split.token, { rideId: ride.id, walletAmount: '25.00' }, key()),
        201,
      );
      const another = await makeRide(split.profileId, 5);
      const result = await call('POST', '/wallet/payments', split.token, { rideId: another.id }, key());
      expectCode(result, 'WALLET_INSUFFICIENT_BALANCE');
    });

    // ------------------------------------------------------------ refunds and reversal
    await test('a refund to the wallet credits once and never exceeds the original', async () => {
      const refundee = await makeCustomer('refundee');
      await fund(refundee.user.id, '30.00');
      const ride = await makeRide(refundee.profileId, 18);
      expectStatus(await call('POST', '/wallet/payments', refundee.token, { rideId: ride.id }, key()), 201);
      assert.equal(await balanceOf(refundee.user.id), '12.00');
      const payload = {
        destination: 'WALLET',
        customerId: refundee.profileId,
        refundId: `RF-${RUN}-1`,
        amount: '10.00',
        currency: 'EUR',
        rideId: ride.id,
      };
      await WalletIntegrationService.onRefundRequested('evt-1', payload);
      await WalletIntegrationService.onRefundRequested('evt-1', payload);
      assert.equal(await balanceOf(refundee.user.id), '22.00');
      await assert.rejects(() =>
        WalletIntegrationService.onRefundRequested('evt-2', {
          ...payload,
          refundId: `RF-${RUN}-2`,
          amount: '9.00',
        }),
      );
      assert.equal(await balanceOf(refundee.user.id), '22.00');
      await WalletIntegrationService.onRefundRequested('evt-3', {
        ...payload,
        destination: 'ORIGINAL_PAYMENT_METHOD',
        refundId: `RF-${RUN}-3`,
      });
      assert.equal(await balanceOf(refundee.user.id), '22.00', "only wallet refunds are Part 18's");
    });

    await test('a reversal mirrors the ledger and links the original', async () => {
      const rev = await makeCustomer('rev');
      await fund(rev.user.id, '10.00');
      const original = await prisma.walletTransaction.findFirstOrThrow({
        where: { wallet: { userId: rev.user.id }, type: 'ADJUSTMENT' },
      });
      const result = await WalletRefundService.reverse(original.id, {
        reason: 'test reversal',
        idempotencyKey: `rev:${RUN}`,
      });
      assert.equal(result.applied, true);
      assert.equal(await balanceOf(rev.user.id), '0.00');
      const reloaded = await prisma.walletTransaction.findUniqueOrThrow({ where: { id: original.id } });
      assert.equal(reloaded.status, 'REVERSED');
      const reversal = await prisma.walletTransaction.findFirstOrThrow({
        where: { originalTransactionId: original.id },
      });
      assert.equal(reversal.type, 'REVERSAL');
      const again = await WalletRefundService.reverse(original.id, {
        reason: 'test reversal',
        idempotencyKey: `rev:${RUN}`,
      });
      assert.equal(again.applied, false);
      assert.equal(await balanceOf(rev.user.id), '0.00');
    });

    // ------------------------------------------------------------ admin and adjustments
    await test('admin endpoints enforce permissions and customers cannot reach them', async () => {
      expectStatus(await call('GET', '/admin/wallets', customerA.token), 403);
      expectStatus(await call('GET', '/admin/wallets', adminNoPerm.token), 403);
      expectStatus(await call('GET', '/admin/ledger/transactions', adminNoPerm.token), 403);
      expectStatus(await call('GET', '/admin/ledger/reconciliation', adminNoPerm.token), 403);
      expectStatus(await call('GET', '/admin/wallets'), 401);
      const list = await call('GET', '/admin/wallets?limit=5', admin.token);
      expectStatus(list, 200);
      assert.ok(list.body.data.wallets.length > 0);
    });

    await test('a manual adjustment needs a second admin, cannot self-approve, and applies once', async () => {
      const target = await walletOf(customerA.user.id);
      const before = Number(target.balance);
      const headers = key();
      const body = { adjustmentType: 'CREDIT', amount: '7.50', reason: 'Goodwill credit', evidenceReference: 'CASE-1' };
      const requested = await requestAdjustment(target.id, body, admin.token, headers);
      expectStatus(requested, 202);
      assert.equal(await balanceOf(customerA.user.id), before.toFixed(2), 'not applied until approved');
      const { approvalId, payloadHash } = requested.body.data;
      const replay = await requestAdjustment(target.id, body, admin.token, headers);
      assert.equal(replay.body.data.approvalId, approvalId);
      const self = await approve(approvalId, payloadHash, admin.token);
      assert.ok(self.status >= 400, 'self approval is refused');
      expectStatus(await approve(approvalId, payloadHash), 200);
      assert.equal(await balanceOf(customerA.user.id), (before + 7.5).toFixed(2));
      const again = await approve(approvalId, payloadHash);
      assert.ok(again.status >= 400);
      assert.equal(await balanceOf(customerA.user.id), (before + 7.5).toFixed(2));
    });

    await test('a debit adjustment cannot overdraw and invalid input is refused', async () => {
      const target = await walletOf(customerA.user.id);
      const before = await balanceOf(customerA.user.id);
      const huge = await requestAdjustment(target.id, {
        adjustmentType: 'DEBIT',
        amount: '99999.00',
        reason: 'too much',
      });
      if (huge.status === 202) {
        const result = await approve(huge.body.data.approvalId, huge.body.data.payloadHash);
        assert.ok(result.status >= 400, 'approval of an overdraft fails');
      } else {
        assert.ok(huge.status >= 400);
      }
      assert.equal(await balanceOf(customerA.user.id), before);
      expectInvalid(await requestAdjustment(target.id, { adjustmentType: 'CREDIT', amount: '0', reason: 'zero' }));
      expectInvalid(await requestAdjustment(target.id, { adjustmentType: 'CREDIT', amount: '5.00', reason: 'x' }));
      expectInvalid(await requestAdjustment(target.id, { adjustmentType: 'CREDIT', amount: '5.00', reason: 'no key' }, admin.token, {}));
    });

    await test('status changes follow the policy: frozen blocks spending, close needs an empty wallet', async () => {
      const subject = await makeCustomer('status');
      await fund(subject.user.id, '10.00');
      const wallet = await walletOf(subject.user.id);
      const ride = await makeRide(subject.profileId, 3);
      expectStatus(
        await call('PATCH', `/admin/wallets/${wallet.id}/status`, admin.token, { status: 'FROZEN', reason: 'fraud review' }),
        200,
      );
      const blocked = await call('POST', '/wallet/payments', subject.token, { rideId: ride.id }, key());
      assert.ok(blocked.status >= 400);
      expectCode(blocked, 'WALLET_NOT_ACTIVE');
      expectStatus(
        await call('PATCH', `/admin/wallets/${wallet.id}/status`, admin.token, { status: 'ACTIVE', reason: 'cleared' }),
        200,
      );
      const close = await call('PATCH', `/admin/wallets/${wallet.id}/status`, admin.token, {
        status: 'CLOSED',
        reason: 'closing account',
      });
      assert.ok(close.status >= 400, 'a wallet with funds cannot be closed');
      expectStatus(
        await call('PATCH', `/admin/wallets/${wallet.id}/status`, adminNoPerm.token, { status: 'FROZEN', reason: 'nope nope' }),
        403,
      );
      expectInvalid(await call('PATCH', `/admin/wallets/${wallet.id}/status`, admin.token, { status: 'FROZEN' }));
    });

    await test('the admin ledger and wallet views list rows with filters', async () => {
      const ledger = await call('GET', '/admin/ledger/transactions?limit=5', admin.token);
      expectStatus(ledger, 200);
      assert.ok(ledger.body.data.transactions.length > 0);
      const wallet = await walletOf(customerA.user.id);
      expectStatus(await call('GET', `/admin/wallets/${wallet.id}/transactions`, admin.token), 200);
      expectStatus(await call('GET', `/admin/wallets/${wallet.id}`, admin.token), 200);
      expectStatus(await call('GET', '/admin/wallets/does-not-exist', admin.token), 404);
    });

    // ------------------------------------------------------------ ledger rules
    await test('journals must balance and posting is idempotent', async () => {
      await assert.rejects(
        prisma.$transaction((tx) =>
          LedgerService.postJournal(tx, {
            idempotencyKey: `unbal:${RUN}`,
            sourceType: 'TEST',
            sourceId: RUN,
            description: 'unbalanced',
            lines: [
              { accountCode: 'FINANCIAL_ADJUSTMENT', debit: '5.00' },
              { accountCode: 'PLATFORM_REVENUE', credit: '4.00' },
            ],
          }),
        ),
      );
      const post = () =>
        prisma.$transaction((tx) =>
          LedgerService.postJournal(tx, {
            idempotencyKey: `bal:${RUN}`,
            sourceType: 'TEST',
            sourceId: RUN,
            description: 'balanced',
            lines: [
              { accountCode: 'FINANCIAL_ADJUSTMENT', debit: '5.00' },
              { accountCode: 'PLATFORM_REVENUE', credit: '5.00' },
            ],
          }),
        );
      const first = await post();
      const second = await post();
      assert.equal(first.applied, true);
      assert.equal(second.applied, false);
      assert.equal(first.ledgerTransactionId, second.ledgerTransactionId);
      assert.equal(await prisma.ledgerTransaction.count({ where: { idempotencyKey: `bal:${RUN}` } }), 1);
    });

    await test('ledger entries are immutable at the database', async () => {
      const entry = await prisma.ledgerEntry.findFirstOrThrow();
      await assert.rejects(() =>
        prisma.ledgerEntry.update({ where: { id: entry.id }, data: { debitAmount: new Prisma.Decimal(1) } }),
      );
      await assert.rejects(() => prisma.ledgerEntry.delete({ where: { id: entry.id } }));
    });

    // ------------------------------------------------------------ reconciliation, maintenance, report
    await test('reconciliation detects a tampered balance, updates repeats and resolves a fixed one', async () => {
      await prisma.walletReconciliationRecord.deleteMany({});
      const first = await WalletReconciliationService.run('TEST');
      assert.equal(first.skipped, false);
      const wallet = await walletOf(customerA.user.id);
      await prisma.$executeRaw`UPDATE "wallets" SET "balance" = "balance" + 1 WHERE "id" = ${wallet.id}`;
      const second = await WalletReconciliationService.run('TEST');
      assert.ok(second.discrepancies >= 1);
      await WalletReconciliationService.run('TEST');
      const records = await prisma.walletReconciliationRecord.findMany({
        where: { walletId: wallet.id, check: 'BALANCE_MISMATCH', status: { in: ['OPEN', 'ESCALATED'] } },
      });
      assert.ok(records.length >= 1);
      assert.ok(records.every((record) => record.occurrences >= 2), 'a repeat updates the finding');
      await prisma.$executeRaw`UPDATE "wallets" SET "balance" = "balance" - 1 WHERE "id" = ${wallet.id}`;
      await WalletReconciliationService.run('TEST');
      assert.equal(
        await prisma.walletReconciliationRecord.count({
          where: { walletId: wallet.id, status: { in: ['OPEN', 'ESCALATED'] } },
        }),
        0,
      );
      expectStatus(await call('GET', '/admin/ledger/reconciliation?status=RESOLVED', admin.token), 200);
    });

    await test('maintenance and the report run safely, repeatedly', async () => {
      await WalletMaintenanceService.run();
      await WalletMaintenanceService.run();
      const to = new Date();
      const report = await WalletReportService.summary(new Date(to.getTime() - 86_400_000), to);
      assert.ok(report.customerWalletLiabilities.total);
      assert.ok(Array.isArray(report.ledgerAccounts));
    });

    // ------------------------------------------------------------ refunds of rides that never ran
    await test('a cancelled wallet ride is credited back once, and only if it never started', async () => {
      const rider = await makeCustomer('refund1');
      await fund(rider.user.id, '50.00');
      const ride = await makeRide(rider.profileId, 18);
      expectStatus(await call('POST', '/wallet/payments', rider.token, { rideId: ride.id }, key()), 201);
      await prisma.ride.update({ where: { id: ride.id }, data: { status: 'CANCELLED' } });
      assert.equal(await EndedRideSettlementService.settleEndedRide(ride.id), 'MANUAL', 'the trip had started');

      await endWithoutTrip(ride.id, 'CANCELLED');
      await Promise.all([
        EndedRideSettlementService.settleEndedRide(ride.id),
        EndedRideSettlementService.settleEndedRide(ride.id),
      ]);
      await EndedRideSettlementService.settleEndedRide(ride.id);
      assert.equal(await balanceOf(rider.user.id), '50.00');
      assert.deepEqual(await refundsOf(ride.id), { status: 'REFUNDED', refunds: ['SUCCEEDED 18.00'] });
    });

    await test('a split ride gives each part back where it came from', async () => {
      const rider = await makeCustomer('refund2');
      await fund(rider.user.id, '30.00');
      const ride = await makeRide(rider.profileId, 50, 'CARD');
      mockPaymentGateway.reset();
      expectStatus(
        await call('POST', '/wallet/payments', rider.token, { rideId: ride.id, walletAmount: '30.00' }, key()),
        201,
      );
      const payment = await prisma.payment.findUniqueOrThrow({ where: { rideId: ride.id } });
      await WalletIntegrationService.onPaymentConfirmed({
        paymentId: payment.id,
        rideId: ride.id,
        provider: payment.provider,
      });
      assert.equal(await balanceOf(rider.user.id), '0.00');
      await endWithoutTrip(ride.id, 'EXPIRED');
      await EndedRideSettlementService.settleEndedRide(ride.id);
      await EndedRideSettlementService.settleEndedRide(ride.id);
      assert.equal(await balanceOf(rider.user.id), '30.00');
      assert.deepEqual(await refundsOf(ride.id), { status: 'REFUNDED', refunds: ['SUCCEEDED 20.00'] });
    });

    await test('a split ride whose card part is only authorized is released and voided', async () => {
      const rider = await makeCustomer('refund3');
      await fund(rider.user.id, '10.00');
      const ride = await makeRide(rider.profileId, 40, 'CARD');
      mockPaymentGateway.reset();
      expectStatus(
        await call('POST', '/wallet/payments', rider.token, { rideId: ride.id, walletAmount: '10.00' }, key()),
        201,
      );
      await prisma.payment.update({
        where: { rideId: ride.id },
        data: { status: 'AUTHORIZED', paymentType: 'AUTHORIZATION' },
      });
      await endWithoutTrip(ride.id, 'NO_DRIVER_FOUND');
      assert.equal(await EndedRideSettlementService.settleEndedRide(ride.id), 'VOIDED');
      const wallet = await walletOf(rider.user.id);
      assert.equal(wallet.balance.toFixed(2), '10.00');
      assert.equal(wallet.reservedBalance.toFixed(2), '0.00');
      assert.deepEqual(await refundsOf(ride.id), { status: 'CANCELLED', refunds: [] });
    });

    await test('a card ride is refunded through the provider when the cancel event arrives', async () => {
      const rider = await makeCustomer('refund4');
      const ride = await makeRide(rider.profileId, 22, 'CARD');
      await payByCard(rider.token, ride.id);
      await prisma.ride.update({
        where: { id: ride.id },
        data: { status: 'REQUESTED', driverProfileId: null, startedAt: null, completedAt: null },
      });
      registerDomainEventSubscribers();
      expectStatus(await call('POST', `/rides/${ride.id}/cancel`, rider.token, { reason: 'Changed plans' }), 200);
      await relayOutboxEvents(1000);
      assert.deepEqual(await refundsOf(ride.id), { status: 'REFUNDED', refunds: ['SUCCEEDED 22.00'] });
    });

    await test('money already returned to the wallet is not refunded to the card as well', async () => {
      const rider = await makeCustomer('refund5');
      const ride = await makeRide(rider.profileId, 25, 'CARD');
      await payByCard(rider.token, ride.id);
      await WalletRefundService.credit({
        customerId: rider.profileId,
        rideId: ride.id,
        amount: '10.00',
        currency: 'EUR',
        refundReference: `GOODWILL-${ride.id}`,
        idempotencyKey: `goodwill-${ride.id}`,
      }).catch(async () => {
        // The rider has no wallet until money first reaches it.
        await fund(rider.user.id, '1.00');
        await WalletRefundService.credit({
          customerId: rider.profileId,
          rideId: ride.id,
          amount: '10.00',
          currency: 'EUR',
          refundReference: `GOODWILL-${ride.id}`,
          idempotencyKey: `goodwill-${ride.id}`,
        });
      });
      await endWithoutTrip(ride.id, 'CANCELLED');
      // The sweep picks up what no event delivered.
      assert.ok((await EndedRideSettlementService.settleEndedRides()).includes(ride.id));
      await EndedRideSettlementService.settleEndedRides();
      assert.deepEqual(await refundsOf(ride.id), {
        status: 'PARTIALLY_REFUNDED',
        refunds: ['SUCCEEDED 15.00'],
      });
    });

    await test('a payment confirmed after the ride was cancelled is refunded', async () => {
      const rider = await makeCustomer('refund6');
      const ride = await makeRide(rider.profileId, 14, 'CARD');
      await payByCard(rider.token, ride.id);
      await endWithoutTrip(ride.id, 'CANCELLED');
      const payment = await prisma.payment.findUniqueOrThrow({ where: { rideId: ride.id } });
      await publishPaymentDomainEvent(prisma, payment, 'payment.succeeded');
      await relayOutboxEvents(1000);
      assert.deepEqual(await refundsOf(ride.id), { status: 'REFUNDED', refunds: ['SUCCEEDED 14.00'] });
    });

    console.log(`\nPart 18 wallet test passed (${passed} checks)`);
  } finally {
    try {
      await purgeCancellations(prisma, rideIds);
      await prisma.paymentRefund
        .deleteMany({ where: { payment: { customerId: { in: customerProfileIds } } } })
        .catch(() => undefined);
      await prisma.payment
        .deleteMany({ where: { OR: [{ rideId: { in: rideIds } }, { customerId: { in: customerProfileIds } }] } })
        .catch(() => undefined);
      await purgeWalletData(prisma, customerUserIds).catch((e: unknown) => console.warn('purge warning', e));
      if (rideIds.length > 0) {
        await prisma.rideFare.deleteMany({ where: { rideId: { in: rideIds } } }).catch(() => undefined);
        await prisma.ride.deleteMany({ where: { id: { in: rideIds } } }).catch(() => undefined);
      }
      if (pricingConfigId) await prisma.pricingConfig.deleteMany({ where: { id: pricingConfigId } }).catch(() => undefined);
      for (const id of customerProfileIds) {
        await prisma.customerProfile.deleteMany({ where: { id } }).catch(() => undefined);
      }
      const everyone = [...customerUserIds, ...adminUserIds];
      if (driverUser?.user) everyone.push(driverUser.user.id);
      // Audit entries are append-only and keep the accounts they name.
      for (const id of await withoutAuditedUsers(prisma, everyone)) await prisma.user.deleteMany({ where: { id } }).catch(() => undefined);
    } catch (cleanupError) {
      console.warn('Part 18 cleanup warning:', cleanupError);
    }
    setPaymentGatewayOverride(null);
    server.close();
    await prisma.$disconnect();
    redis.disconnect();
  }
}

run()
  .then(() => process.exit(0))
  .catch((err: unknown) => {
    console.error('\nPart 18 wallet test failed:', err);
    process.exit(1);
  });
