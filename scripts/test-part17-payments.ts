import './helpers/isolated-redis-db';
import './helpers/without-step-up';
import './helpers/local-only-env';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import jwt from 'jsonwebtoken';
import type { AddressInfo } from 'node:net';
import { Prisma, type User as UserRow, type UserRole, type Ride } from '@prisma/client';
import { grantAdminPermissions } from './helpers/admin-permissions';

/** A user row as the app's Prisma client returns it: `fid` is omitted unless selected. */
type User = Omit<UserRow, 'fid'>;

/* eslint-disable @typescript-eslint/no-require-imports -- the app must load after the test env */
const { createApp } = require('../src/app') as typeof import('../src/app');
const prisma = (require('../src/config/db') as typeof import('../src/config/db')).default;
const { config } = require('../src/config') as typeof import('../src/config');
const { redis } = require('../src/utils/redis') as typeof import('../src/utils/redis');
const { PaymentService } =
  require('../src/modules/payment/payment.service') as typeof import('../src/modules/payment/payment.service');
const { PaymentReconciliationService } =
  require('../src/modules/payment/reconciliation.service') as typeof import('../src/modules/payment/reconciliation.service');
const { PaymentRefundService } =
  require('../src/modules/payment/refund.service') as typeof import('../src/modules/payment/refund.service');
const { prepareRefund, reserveRefundInTx } =
  require('../src/modules/payment/refund.service') as typeof import('../src/modules/payment/refund.service');
const { PaymentMetrics } =
  require('../src/modules/payment/payment.observability') as typeof import('../src/modules/payment/payment.observability');
const { runPaymentMaintenance } =
  require('../src/modules/payment/payment.maintenance.service') as typeof import('../src/modules/payment/payment.maintenance.service');
const { mockPaymentGateway } =
  require('../src/modules/payment/gateway/mock-payment.gateway') as typeof import('../src/modules/payment/gateway/mock-payment.gateway');
const { reduniqAdapter } =
  require('../src/modules/payment/gateway/reduniq/reduniq.adapter') as typeof import('../src/modules/payment/gateway/reduniq/reduniq.adapter');
const { setPaymentGatewayOverride } =
  require('../src/modules/payment/gateway/payment.gateway.registry') as typeof import('../src/modules/payment/gateway/payment.gateway.registry');

const RUN = crypto.randomBytes(4).toString('hex');
const FUTURE = new Date(Date.now() + 2 * 86_400_000);

let passed = 0;
let base = '';
const rideIds: string[] = [];
const customerProfileIds: string[] = [];
const customerUserIds: string[] = [];
const driverProfileIds: string[] = [];
const driverUserIds: string[] = [];
const operatorIds: string[] = [];
const operatorUserIds: string[] = [];
const fleetMemberIds: string[] = [];
const fleetUserIds: string[] = [];
const paymentMethodIds: string[] = [];
const adminUserIds: string[] = [];
let pricingConfigId = '';
let admin: { user: User; token: string };
let checker: { user: User; token: string };
let adminNoPerm: { user: User; token: string };
let customerA: { user: User; profileId: string; token: string };
let customerB: { user: User; profileId: string; token: string };
let driver1: { user: User; profileId: string; token: string };
let driver2: { user: User; profileId: string; token: string };
let operator1: { id: string; user: User; token: string };
let operator2: { id: string; user: User; token: string };
let fleet1: { user: User; memberId: string; token: string };

const step = (name: string): void => {
  passed += 1;
  console.log(`- ${name}`);
};

const test = async (name: string, body: () => Promise<void>): Promise<void> => {
  await body();
  step(name);
};

interface ApiResult {
  status: number;
  body: any;
  text: string;
  headers: Headers;
}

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

const expectStatus = (result: ApiResult, status: number): void => {
  assert.equal(
    result.status,
    status,
    `HTTP ${result.status}: ${result.text ?? JSON.stringify(result.body)}`,
  );
};
const expectCode = (result: ApiResult, code: string): void => {
  assert.equal(result.body?.code, code, result.text ?? JSON.stringify(result.body));
};

const fresh = (): void => {
  mockPaymentGateway.reset();
  setPaymentGatewayOverride(null);
};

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

const makeUser = async (role: UserRole, label: string): Promise<User> => {
  const user = await prisma.user.create({
    data: {
      email: `part17.${RUN}.${label}@deligo.test`,
      phone: `+3519${crypto.randomInt(10_000_000, 99_999_999)}`,
      firstName: 'Part17',
      lastName: label,
      role,
      status: 'ACTIVE',
      isEmailVerified: true,
      referralCode: `P17${crypto.randomBytes(5).toString('hex')}`.toUpperCase(),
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

const makeDriver = async (label: string) => {
  const user = await makeUser('DRIVER', label);
  const profile = await prisma.driverProfile.create({
    data: { userId: user.id, kycStatus: 'APPROVED', isAvailable: true },
  });
  driverUserIds.push(user.id);
  driverProfileIds.push(profile.id);
  return { user, profileId: profile.id, token: await tokenFor(user) };
};

const makeRide = async (
  customerProfileId: string,
  options: {
    estimatedFare?: number;
    currency?: string;
    driverProfileId?: string | null;
    operatorId?: string | null;
    status?: 'REQUESTED' | 'COMPLETED';
  } = {},
): Promise<Ride> => {
  const status = options.status ?? 'COMPLETED';
  const ride = await prisma.ride.create({
    data: {
      rideReference: `RIDE-P17-${RUN}-${crypto.randomBytes(4).toString('hex')}`.toUpperCase(),
      customerId: customerProfileId,
      driverProfileId: options.driverProfileId ?? null,
      operatorId: options.operatorId ?? null,
      pickupAddress: 'Aeroporto de Lisboa',
      pickupLatitude: 38.7742,
      pickupLongitude: -9.1342,
      dropoffAddress: 'Gare do Oriente',
      dropoffLatitude: 38.7678,
      dropoffLongitude: -9.099,
      estimatedFare: options.estimatedFare ?? 20,
      currency: options.currency ?? 'EUR',
      status,
      ...(status === 'COMPLETED'
        ? { startedAt: new Date(Date.now() - 3_600_000), completedAt: new Date() }
        : {}),
    },
  });
  rideIds.push(ride.id);
  return ride;
};

const createRideFare = async (ride: Ride, amount: number, currency = 'EUR') => {
  await prisma.ride.update({
    where: { id: ride.id },
    data: {
      status: 'COMPLETED',
      completedAt: new Date(),
      startedAt: new Date(Date.now() - 3_600_000),
    },
  });
  return prisma.rideFare.create({
    data: {
      rideId: ride.id,
      customerId: ride.customerId,
      driverId: ride.driverProfileId,
      operatorId: ride.operatorId,
      pricingConfigId,
      pricingConfigVersion: 1,
      distance: new Prisma.Decimal('5.00'),
      duration: 12,
      waitingDuration: 0,
      distanceSource: 'VERIFIED_TRACKING',
      durationSource: 'RIDE_TIMESTAMPS',
      fareBreakdown: { finalPayableAmount: amount, currency },
      pricingSnapshot: { calculationVersion: '16.1', finalPayableAmount: amount },
      subtotal: new Prisma.Decimal(amount.toFixed(2)),
      discountAmount: new Prisma.Decimal('0.00'),
      taxAmount: new Prisma.Decimal('0.00'),
      finalPayableAmount: new Prisma.Decimal(amount.toFixed(2)),
      currency,
      calculationVersion: '16.1',
      calculatedAt: new Date(),
    },
  });
};

const registerMethod = async (
  customer: { token: string },
  token: string,
  overrides: Record<string, unknown> = {},
) => {
  const result = await call('POST', '/payment-methods', customer.token, {
    providerMethodId: token,
    type: 'CARD',
    brand: 'VISA',
    lastFourDigits: '4242',
    expiryMonth: 12,
    expiryYear: new Date().getFullYear() + 2,
    ...overrides,
  });
  if (result.body?.data?.paymentMethod?.id) {
    paymentMethodIds.push(result.body.data.paymentMethod.id);
  }
  return result;
};

const signedWebhook = async (
  provider: string,
  payload: Record<string, unknown>,
  options: {
    signature?: string;
    timestamp?: number;
    rawBody?: string;
  } = {},
): Promise<ApiResult> => {
  const raw = options.rawBody ?? JSON.stringify(payload);
  const timestamp = options.timestamp;
  const signature =
    options.signature ??
    mockPaymentGateway.signWebhook(raw, timestamp !== undefined ? String(timestamp) : undefined);
  const keys = await redis.keys('rl:*');
  if (keys.length > 0) await redis.del(...keys);
  const response = await fetch(`${base}/api/v1/webhooks/payments/${provider}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-mock-signature': signature,
      ...(timestamp !== undefined ? { 'x-mock-timestamp': String(timestamp) } : {}),
    },
    body: raw,
  });
  const text = await response.text();
  let body: any;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  return { status: response.status, body, text, headers: response.headers };
};

const outboxCount = async (paymentId: string, eventName: string): Promise<number> =>
  prisma.outboxEvent.count({
    where: { aggregateType: 'PAYMENT', aggregateId: paymentId, eventName },
  });

/** The maker's half: asks for a refund. Nothing is reserved or sent until a second admin approves. */
const adminRequestRefund = async (
  paymentId: string,
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
  token = admin.token,
): Promise<ApiResult> => {
  // Admin refunds require a caller-supplied idempotency key; tests that do not care get a fresh one.
  const hasKey =
    typeof body.idempotencyKey === 'string' ||
    Object.keys(headers).some((name) => name.toLowerCase() === 'idempotency-key');
  const effective = hasKey
    ? headers
    : { ...headers, 'Idempotency-Key': `auto-${crypto.randomUUID()}` };
  return call('POST', `/admin/payments/${paymentId}/refund`, token, body, effective);
};

const approveRefund = (
  approvalId: string,
  payloadHash: string,
  token = checker.token,
): Promise<ApiResult> =>
  call('POST', `/admin/approvals/${approvalId}/approve`, token, {
    expectedPayloadHash: payloadHash,
  });

/**
 * Asks, has the second admin approve, and answers in the shape the endpoint had before maker-checker
 * (201 with the refund, 200 and `replayed` for a repeat), so tests of the refund itself read as before.
 * A refusal at the request or approval step is returned as it is.
 */
const adminCreateRefund = async (
  paymentId: string,
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
  token = admin.token,
): Promise<ApiResult> => {
  const requested = await adminRequestRefund(paymentId, body, headers, token);
  if (requested.status !== 202) return requested;
  const { approvalId, status, payloadHash } = requested.body.data;
  const replayed = requested.headers.get('idempotent-replay') === 'true';
  if (status === 'PENDING') {
    const approved = await approveRefund(approvalId, payloadHash);
    if (approved.status !== 200) return approved;
  }
  const approval = await prisma.makerCheckerRequest.findUniqueOrThrow({
    where: { id: approvalId },
  });
  const refund = await prisma.paymentRefund.findUniqueOrThrow({
    where: { id: (approval.executionRef as { refundId: string }).refundId },
  });
  return {
    status: replayed ? 200 : 201,
    body: { data: { refund: PaymentRefundService.presentRefund(refund, replayed), replayed } },
    text: '',
    headers: requested.headers,
  };
};

async function run(): Promise<void> {
  const server = http.createServer(createApp());
  await new Promise<void>((resolve) => server.listen(0, resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    admin = await makeCustomerlessAdmin('admin', [
      'admin:payment:view',
      'admin:payment-reconciliation:view',
      'admin:refund:initiate',
      'admin:refund:approve',
      'admin:refund:view',
    ]);
    // A second administrator: maker-checker refuses a request decided by the one who made it.
    checker = await makeCustomerlessAdmin('checker', [
      'admin:refund:approve',
      'admin:approval:view',
    ]);
    adminNoPerm = await makeCustomerlessAdmin('admin-no-perm', []);
    customerA = await makeCustomer('customerA');
    customerB = await makeCustomer('customerB');
    driver1 = await makeDriver('driver1');
    driver2 = await makeDriver('driver2');

    const operator1User = await makeUser('TVDE_OPERATOR', 'operator1');
    const operator1Row = await prisma.tvdeOperator.create({
      data: {
        userId: operator1User.id,
        tradingName: `Part17 Operator 1 ${RUN}`,
        imtLicenceNumber: `P17-IMT1-${RUN}`,
        licenceIssuedAt: new Date('2020-01-01T00:00:00Z'),
        licenceExpiresAt: FUTURE,
        status: 'APPROVED',
      },
    });
    operatorUserIds.push(operator1User.id);
    operatorIds.push(operator1Row.id);
    operator1 = { id: operator1Row.id, user: operator1User, token: await tokenFor(operator1User) };

    const operator2User = await makeUser('TVDE_OPERATOR', 'operator2');
    const operator2Row = await prisma.tvdeOperator.create({
      data: {
        userId: operator2User.id,
        tradingName: `Part17 Operator 2 ${RUN}`,
        imtLicenceNumber: `P17-IMT2-${RUN}`,
        licenceIssuedAt: new Date('2020-01-01T00:00:00Z'),
        licenceExpiresAt: FUTURE,
        status: 'APPROVED',
      },
    });
    operatorUserIds.push(operator2User.id);
    operatorIds.push(operator2Row.id);
    operator2 = { id: operator2Row.id, user: operator2User, token: await tokenFor(operator2User) };

    const fleetUser = await makeUser('FLEET_MANAGER', 'fleet1');
    fleetUserIds.push(fleetUser.id);
    const fleetMember = await prisma.operatorMember.create({
      data: {
        userId: fleetUser.id,
        tvdeOperatorId: operator1.id,
        status: 'ACTIVE',
        permissions: [],
        activatedAt: new Date(),
      },
    });
    fleetMemberIds.push(fleetMember.id);
    fleet1 = { user: fleetUser, memberId: fleetMember.id, token: await tokenFor(fleetUser) };

    const pricingConfig = await prisma.pricingConfig.create({
      data: {
        name: `part17-${RUN}`,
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

    // ------------------------------------------------------------------ A. Creation
    await test('payment creation success and events/history', async () => {
      fresh();
      const ride = await makeRide(customerA.profileId);
      const result = await call(
        'POST',
        '/payments',
        customerA.token,
        { rideId: ride.id },
        { 'idempotency-key': `create-${RUN}-1` },
      );
      expectStatus(result, 201);
      const payment = result.body.data.payment;
      assert.equal(payment.status, 'SUCCEEDED');
      assert.equal(payment.amount, 20);
      assert.equal(payment.currency, 'EUR');
      assert.equal(payment.provider, 'MOCK');
      assert.equal(payment.rideId, ride.id);
      assert.equal(mockPaymentGateway.getCalls('createPayment').length, 1);
      const history = await prisma.paymentStatusHistory.findMany({
        where: { paymentId: payment.id },
        orderBy: { createdAt: 'asc' },
      });
      assert.ok(history.length >= 3);
      assert.equal(history[0].newStatus, 'PENDING');
      assert.ok(history.some((row) => row.newStatus === 'SUCCEEDED'));
      assert.equal(await outboxCount(payment.id, 'payment.initiated'), 1);
      assert.equal(await outboxCount(payment.id, 'payment.succeeded'), 1);
    });

    await test('duplicate payment request returns replay without duplicate charge', async () => {
      fresh();
      const ride = await makeRide(customerA.profileId);
      const body = { rideId: ride.id };
      const headers = { 'idempotency-key': `create-${RUN}-dup` };
      const first = await call('POST', '/payments', customerA.token, body, headers);
      expectStatus(first, 201);
      const second = await call('POST', '/payments', customerA.token, body, headers);
      expectStatus(second, 200);
      assert.equal(second.body.data.replayed, true);
      assert.equal(second.body.data.payment.id, first.body.data.payment.id);
      assert.equal(second.headers.get('idempotent-replay'), 'true');
      assert.equal(mockPaymentGateway.getCalls('createPayment').length, 1);
      const count = await prisma.payment.count({ where: { rideId: ride.id } });
      assert.equal(count, 1);
    });

    await test('repeated request with different key for same ride retrieves existing', async () => {
      fresh();
      const ride = await makeRide(customerA.profileId);
      const first = await call('POST', '/payments', customerA.token, { rideId: ride.id });
      expectStatus(first, 201);
      const second = await call(
        'POST',
        '/payments',
        customerA.token,
        { rideId: ride.id },
        { 'idempotency-key': `other-${RUN}` },
      );
      expectStatus(second, 200);
      assert.equal(second.body.data.payment.id, first.body.data.payment.id);
      assert.equal(mockPaymentGateway.getCalls('createPayment').length, 1);
    });

    await test('incorrect/manipulated payment amount rejected', async () => {
      fresh();
      const ride = await makeRide(customerA.profileId, { estimatedFare: 20 });
      const result = await call('POST', '/payments', customerA.token, {
        rideId: ride.id,
        amount: '19.99',
      });
      expectStatus(result, 400);
      expectCode(result, 'PAYMENT_AMOUNT_MISMATCH');
      const count = await prisma.payment.count({ where: { rideId: ride.id } });
      assert.equal(count, 0);
    });

    await test('invalid customer profile rejected', async () => {
      fresh();
      const user = await makeUser('CUSTOMER', 'noprofile');
      customerUserIds.push(user.id);
      const token = await tokenFor(user);
      const ride = await makeRide(customerA.profileId);
      const result = await call('POST', '/payments', token, { rideId: ride.id });
      expectStatus(result, 403);
      expectCode(result, 'PAYMENT_CUSTOMER_INVALID');
    });

    await test('invalid ride rejected', async () => {
      fresh();
      const result = await call('POST', '/payments', customerA.token, {
        rideId: crypto.randomUUID(),
      });
      expectStatus(result, 404);
      expectCode(result, 'PAYMENT_RIDE_NOT_FOUND');
    });

    await test('invalid payment method rejected', async () => {
      fresh();
      const ride = await makeRide(customerA.profileId);
      const missing = await call('POST', '/payments', customerA.token, {
        rideId: ride.id,
        paymentMethodId: crypto.randomUUID(),
      });
      expectStatus(missing, 404);
      expectCode(missing, 'PAYMENT_METHOD_NOT_FOUND');
      const unsupported = await call('POST', '/payments', customerA.token, {
        rideId: ride.id,
        method: 'CASH',
      });
      expectStatus(unsupported, 422);
      expectCode(unsupported, 'PAYMENT_METHOD_UNSUPPORTED');
    });

    await test('payment method belonging to another customer rejected', async () => {
      fresh();
      const method = await registerMethod(customerB, `tok-${RUN}-other`);
      expectStatus(method, 201);
      const ride = await makeRide(customerA.profileId);
      const result = await call('POST', '/payments', customerA.token, {
        rideId: ride.id,
        paymentMethodId: method.body.data.paymentMethod.id,
      });
      expectStatus(result, 404);
      expectCode(result, 'PAYMENT_METHOD_NOT_FOUND');
    });

    await test('existing pending session is retrieved/resumed and confirmed via webhook', async () => {
      fresh();
      const ride = await makeRide(customerA.profileId);
      const expiresAt = new Date(Date.now() + 1_800_000).toISOString();
      mockPaymentGateway.queueResponse('createPayment', {
        ok: true,
        data: {
          providerStatus: 'REQUIRES_ACTION',
          status: 'REQUIRES_ACTION',
          providerTransactionId: `txn-pending-${RUN}`,
          providerSessionId: `sess-pending-${RUN}`,
          hostedPaymentUrl: 'https://mock.pay/session/pending',
          expiresAt,
          requiredAction: 'AUTHENTICATE',
          amount: '20.00',
          currency: 'EUR',
        },
      });
      const first = await call('POST', '/payments', customerA.token, { rideId: ride.id });
      expectStatus(first, 201);
      assert.equal(first.body.data.payment.status, 'REQUIRES_ACTION');
      assert.equal(
        first.body.data.payment.session.hostedPaymentUrl,
        'https://mock.pay/session/pending',
      );
      assert.equal(first.body.data.payment.session.canResume, true);
      const second = await call('POST', '/payments', customerA.token, { rideId: ride.id });
      expectStatus(second, 200);
      assert.equal(second.body.data.payment.id, first.body.data.payment.id);
      assert.equal(mockPaymentGateway.getCalls('createPayment').length, 1);
      const confirm = await call(
        'POST',
        `/payments/${first.body.data.payment.id}/confirm`,
        customerA.token,
      );
      expectStatus(confirm, 200);
      assert.equal(confirm.body.data.payment.status, 'REQUIRES_ACTION');
      const eventId = `evt-${RUN}-pending-success`;
      const webhook = await signedWebhook('mock', {
        providerEventId: eventId,
        eventType: 'payment.succeeded',
        paymentReference: first.body.data.payment.paymentReference,
        amount: '20.00',
        currency: 'EUR',
      });
      expectStatus(webhook, 200);
      assert.equal(webhook.body.data.processingStatus, 'PROCESSED');
      const status = await call(
        'GET',
        `/payments/${first.body.data.payment.id}/status`,
        customerA.token,
      );
      expectStatus(status, 200);
      assert.equal(status.body.data.payment.status, 'SUCCEEDED');
    });

    await test('invalid provider response fails payment safely', async () => {
      fresh();
      const ride = await makeRide(customerA.profileId);
      mockPaymentGateway.queueResponse('createPayment', {
        ok: true,
        data: {
          providerStatus: 'WEIRD',
          status: 'BOGUS',
          amount: '20.00',
          currency: 'EUR',
        },
      });
      const result = await call('POST', '/payments', customerA.token, { rideId: ride.id });
      expectStatus(result, 201);
      assert.equal(result.body.data.payment.status, 'FAILED');
      assert.equal(result.body.data.payment.failureCode, 'INVALID_RESPONSE');
    });

    await test('gateway timeout stays uncertain, retry blocked until confirm recovers success', async () => {
      fresh();
      const ride = await makeRide(customerA.profileId);
      mockPaymentGateway.queueResponse('createPayment', {
        ok: false,
        error: { code: 'TIMEOUT', message: 'Gateway timeout', retryable: false },
      });
      const created = await call('POST', '/payments', customerA.token, { rideId: ride.id });
      expectStatus(created, 201);
      const payment = created.body.data.payment;
      assert.equal(payment.status, 'PROCESSING');
      const retry = await call('POST', `/payments/${payment.id}/retry`, customerA.token, {});
      expectStatus(retry, 409);
      expectCode(retry, 'PAYMENT_PROCESSING_UNCERTAIN');
      mockPaymentGateway.setProviderPayment(payment.paymentReference, {
        status: 'SUCCEEDED',
        providerStatus: 'SUCCEEDED',
        amount: '20.00',
        capturedAmount: '20.00',
        currency: 'EUR',
        providerTransactionId: `txn-late-${RUN}`,
      });
      const confirm = await call('POST', `/payments/${payment.id}/confirm`, customerA.token);
      expectStatus(confirm, 200);
      assert.equal(confirm.body.data.payment.status, 'SUCCEEDED');
    });

    await test('failed payment requires new method or retryable classification', async () => {
      fresh();
      const method = await registerMethod(customerA, `tok-${RUN}-retry`);
      expectStatus(method, 201);
      const ride = await makeRide(customerA.profileId);
      mockPaymentGateway.queueResponse('createPayment', {
        ok: false,
        error: { code: 'PAYMENT_DECLINED', message: 'Card declined', retryable: false },
      });
      const created = await call('POST', '/payments', customerA.token, { rideId: ride.id });
      expectStatus(created, 201);
      const payment = created.body.data.payment;
      assert.equal(payment.status, 'FAILED');
      assert.equal(payment.failureCode, 'PAYMENT_DECLINED');
      const blocked = await call('POST', `/payments/${payment.id}/retry`, customerA.token, {});
      expectStatus(blocked, 409);
      expectCode(blocked, 'PAYMENT_NOT_RETRYABLE');
      const retried = await call('POST', `/payments/${payment.id}/retry`, customerA.token, {
        paymentMethodId: method.body.data.paymentMethod.id,
      });
      expectStatus(retried, 200);
      assert.equal(retried.body.data.payment.status, 'SUCCEEDED');
      const attempts = await prisma.paymentAttempt.findMany({
        where: { paymentId: payment.id },
        orderBy: { attemptNumber: 'asc' },
      });
      assert.equal(attempts.length, 2);
      assert.equal(mockPaymentGateway.getCalls('createPayment').length, 2);
      const history = await prisma.paymentStatusHistory.findMany({
        where: { paymentId: payment.id, operationType: 'RETRY' },
      });
      assert.ok(history.length >= 1);
    });

    await test('provider unavailable failure is retried automatically with same idempotency key', async () => {
      fresh();
      const ride = await makeRide(customerA.profileId);
      mockPaymentGateway.queueResponse('createPayment', {
        ok: false,
        error: { code: 'PROVIDER_UNAVAILABLE', message: 'Provider down', retryable: true },
      });
      const created = await call('POST', '/payments', customerA.token, { rideId: ride.id });
      expectStatus(created, 201);
      const payment = created.body.data.payment;
      assert.equal(payment.status, 'FAILED');
      assert.equal(payment.failureCode, 'PROVIDER_UNAVAILABLE');
      const attemptBefore = await prisma.paymentAttempt.findFirstOrThrow({
        where: { paymentId: payment.id },
      });
      assert.equal(attemptBefore.failureRetryable, true);
      const now = new Date(Date.now() + 120_000);
      const result = await runPaymentMaintenance({ now });
      assert.ok(result.retriesAttempted >= 1);
      const detail = await PaymentService.getAdminPaymentDetail(payment.id);
      assert.equal(detail.status, 'SUCCEEDED');
      const attemptAfter = await prisma.paymentAttempt.findUniqueOrThrow({
        where: { id: attemptBefore.id },
      });
      assert.equal(attemptAfter.retryCount, 1);
      assert.equal(mockPaymentGateway.getCalls('createPayment').length, 2);
    });

    await test('unsupported gateway operation returns controlled capability error', async () => {
      fresh();
      const ride = await makeRide(customerA.profileId);
      setPaymentGatewayOverride(reduniqAdapter);
      const result = await call('POST', '/payments', customerA.token, { rideId: ride.id });
      expectStatus(result, 422);
      expectCode(result, 'PAYMENT_CAPABILITY_UNSUPPORTED');
      const direct = await reduniqAdapter.createPayment({
        paymentReference: 'PAY-X',
        rideId: ride.id,
        customerId: customerA.profileId,
        amount: '20.00',
        currency: 'EUR',
        method: 'CARD',
        idempotencyKey: 'k',
      });
      assert.equal(direct.ok, false);
      if (!direct.ok) assert.equal(direct.error.code, 'CAPABILITY_UNSUPPORTED');
      setPaymentGatewayOverride(null);
      const webhook = await signedWebhook('reduniq', {
        providerEventId: 'x',
        eventType: 'payment.succeeded',
      });
      expectStatus(webhook, 422);
      expectCode(webhook, 'PAYMENT_WEBHOOK_UNSUPPORTED');
    });

    await test('concurrent payment creation produces one payment and one charge', async () => {
      fresh();
      const ride = await makeRide(customerA.profileId);
      const results = await Promise.all([
        call(
          'POST',
          '/payments',
          customerA.token,
          { rideId: ride.id },
          { 'idempotency-key': `c1-${RUN}` },
        ),
        call(
          'POST',
          '/payments',
          customerA.token,
          { rideId: ride.id },
          { 'idempotency-key': `c2-${RUN}` },
        ),
        call(
          'POST',
          '/payments',
          customerA.token,
          { rideId: ride.id },
          { 'idempotency-key': `c3-${RUN}` },
        ),
      ]);
      for (const result of results) {
        assert.ok([200, 201].includes(result.status), result.text);
      }
      assert.equal(await prisma.payment.count({ where: { rideId: ride.id } }), 1);
      const payment = await prisma.payment.findUniqueOrThrow({ where: { rideId: ride.id } });
      assert.equal(payment.status, 'SUCCEEDED');
      assert.equal(mockPaymentGateway.getCalls('createPayment').length, 1);
    });

    // ------------------------------------------------------------------ B. Saved methods
    await test('saved method register/list/default/remove and raw card rejection', async () => {
      fresh();
      const methodsCustomer = await makeCustomer('methods');
      const m1 = await registerMethod(methodsCustomer, `tok-${RUN}-m1`);
      expectStatus(m1, 201);
      assert.equal(m1.body.data.paymentMethod.isDefault, true);
      assert.equal(m1.text.includes(`tok-${RUN}-m1`), false);
      const m2 = await registerMethod(methodsCustomer, `tok-${RUN}-m2`);
      expectStatus(m2, 201);
      assert.equal(m2.body.data.paymentMethod.isDefault, false);
      const m3 = await registerMethod(methodsCustomer, `tok-${RUN}-m3`, { isDefault: true });
      expectStatus(m3, 201);
      assert.equal(m3.body.data.paymentMethod.isDefault, true);
      const list = await call('GET', '/payment-methods', methodsCustomer.token);
      expectStatus(list, 200);
      assert.ok(list.body.data.paymentMethods.length >= 3);
      const defaultIds = list.body.data.paymentMethods
        .filter((m: any) => m.isDefault)
        .map((m: any) => m.id);
      assert.deepEqual(defaultIds, [m3.body.data.paymentMethod.id]);
      assert.equal(list.text.includes('tok-'), false);
      const removed = await call(
        'DELETE',
        `/payment-methods/${m1.body.data.paymentMethod.id}`,
        methodsCustomer.token,
      );
      expectStatus(removed, 200);
      assert.equal(removed.body.data.paymentMethod.status, 'REMOVED');
      const listAfter = await call('GET', '/payment-methods', methodsCustomer.token);
      assert.ok(
        !listAfter.body.data.paymentMethods.some(
          (m: any) => m.id === m1.body.data.paymentMethod.id,
        ),
      );
      const audit = await prisma.auditLog.findFirst({
        where: {
          action: 'PAYMENT_METHOD_REMOVED',
          resourceId: m1.body.data.paymentMethod.id,
        },
      });
      assert.ok(audit);
      const rawCard = await call('POST', '/payment-methods', methodsCustomer.token, {
        providerMethodId: `tok-${RUN}-raw`,
        cardNumber: '4111111111111111',
        cvv: '123',
      });
      expectStatus(rawCard, 400);
      expectCode(rawCard, 'PAYMENT_SENSITIVE_CARD_DATA_FORBIDDEN');
    });

    await test('saved method used for payment without exposing token', async () => {
      fresh();
      const method = await registerMethod(customerA, `tok-${RUN}-used`);
      expectStatus(method, 201);
      const methodId = method.body.data.paymentMethod.id;
      const ride = await makeRide(customerA.profileId);
      const result = await call('POST', '/payments', customerA.token, {
        rideId: ride.id,
        paymentMethodId: methodId,
      });
      expectStatus(result, 201);
      assert.equal(result.body.data.payment.status, 'SUCCEEDED');
      assert.equal(result.body.data.payment.paymentMethodId, methodId);
      assert.equal(result.text.includes(`tok-${RUN}-used`), false);
      const callInput = mockPaymentGateway.getCalls('createPayment')[0]?.input as {
        providerMethodId?: string;
      };
      assert.equal(callInput.providerMethodId, `tok-${RUN}-used`);
      const detail = await call('GET', `/payments/${result.body.data.payment.id}`, customerA.token);
      expectStatus(detail, 200);
      assert.equal(detail.text.includes(`tok-${RUN}-used`), false);
    });

    await test('saved methods require provider capability', async () => {
      fresh();
      setPaymentGatewayOverride(reduniqAdapter);
      const result = await registerMethod(customerA, `tok-${RUN}-nope`);
      expectStatus(result, 422);
      expectCode(result, 'PAYMENT_CAPABILITY_UNSUPPORTED');
      setPaymentGatewayOverride(null);
    });

    await test('removed saved method cannot be used for payment', async () => {
      fresh();
      const method = await registerMethod(customerA, `tok-${RUN}-removed`);
      expectStatus(method, 201);
      const methodId = method.body.data.paymentMethod.id;
      const removed = await call('DELETE', `/payment-methods/${methodId}`, customerA.token);
      expectStatus(removed, 200);
      const ride = await makeRide(customerA.profileId);
      const result = await call('POST', '/payments', customerA.token, {
        rideId: ride.id,
        paymentMethodId: methodId,
      });
      expectStatus(result, 409);
      expectCode(result, 'PAYMENT_METHOD_INACTIVE');
    });

    // ------------------------------------------------------------------ C. Authorization & capture
    await test('authorization and capture of lower final fare', async () => {
      fresh();
      const ride = await makeRide(customerA.profileId, { estimatedFare: 20 });
      const created = await call('POST', '/payments', customerA.token, {
        rideId: ride.id,
        paymentType: 'AUTHORIZATION',
      });
      expectStatus(created, 201);
      const payment = created.body.data.payment;
      assert.equal(payment.status, 'AUTHORIZED');
      assert.ok(payment.authorizedAt);
      assert.ok(payment.authorizationExpiresAt);
      await createRideFare(ride, 15);
      const capture = await PaymentService.capturePayment(payment.id);
      assert.equal(capture.captured, true);
      assert.equal(capture.payment.status, 'CAPTURED');
      assert.equal(capture.payment.amount, 15);
      assert.ok(capture.payment.paidAt);
      assert.ok(capture.payment.capturedAt);
      assert.equal(mockPaymentGateway.getCalls('capturePayment').length, 1);
      assert.equal(await outboxCount(payment.id, 'payment.authorized'), 1);
      assert.equal(await outboxCount(payment.id, 'payment.captured'), 1);
      const again = await PaymentService.capturePayment(payment.id);
      assert.equal(again.captured, true);
      assert.equal(mockPaymentGateway.getCalls('capturePayment').length, 1);
    });

    await test('failed authorization recorded as FAILED', async () => {
      fresh();
      const ride = await makeRide(customerA.profileId);
      mockPaymentGateway.queueResponse('authorizePayment', {
        ok: false,
        error: {
          code: 'AUTHENTICATION_FAILED',
          message: 'Authentication failed',
          retryable: false,
        },
      });
      const result = await call('POST', '/payments', customerA.token, {
        rideId: ride.id,
        paymentType: 'AUTHORIZATION',
      });
      expectStatus(result, 201);
      assert.equal(result.body.data.payment.status, 'FAILED');
      assert.equal(result.body.data.payment.failureCode, 'AUTHENTICATION_FAILED');
    });

    await test('expired authorization is not captured', async () => {
      fresh();
      const ride = await makeRide(customerA.profileId);
      const created = await call('POST', '/payments', customerA.token, {
        rideId: ride.id,
        paymentType: 'AUTHORIZATION',
      });
      expectStatus(created, 201);
      const payment = created.body.data.payment;
      await prisma.payment.update({
        where: { id: payment.id },
        data: { authorizationExpiresAt: new Date(Date.now() - 60_000) },
      });
      await createRideFare(ride, 15);
      const capture = await PaymentService.capturePayment(payment.id);
      assert.equal(capture.captured, false);
      assert.equal(capture.reasonCode, 'AUTHORIZATION_EXPIRED');
      assert.equal(capture.payment.status, 'EXPIRED');
      assert.equal(mockPaymentGateway.getCalls('capturePayment').length, 0);
      const history = await prisma.paymentStatusHistory.findFirst({
        where: { paymentId: payment.id, reasonCode: 'AUTHORIZATION_EXPIRED' },
      });
      assert.ok(history);
      assert.equal(await outboxCount(payment.id, 'payment.failed'), 1);
    });

    await test('final fare above authorized amount is escalated without over-capture', async () => {
      fresh();
      const ride = await makeRide(customerA.profileId, { estimatedFare: 20 });
      const created = await call('POST', '/payments', customerA.token, {
        rideId: ride.id,
        paymentType: 'AUTHORIZATION',
      });
      expectStatus(created, 201);
      const payment = created.body.data.payment;
      const fare = await createRideFare(ride, 25);
      const capture = await PaymentService.capturePayment(payment.id);
      assert.equal(capture.captured, false);
      assert.equal(capture.reasonCode, 'CAPTURE_EXCEEDS_AUTHORIZATION');
      assert.equal(capture.payment.status, 'AUTHORIZED');
      assert.equal(capture.payment.amount, 20);
      assert.equal(mockPaymentGateway.getCalls('capturePayment').length, 0);
      const refreshedFare = await prisma.rideFare.findUniqueOrThrow({ where: { id: fare.id } });
      assert.equal(Number(refreshedFare.finalPayableAmount), 25);
      const discrepancy = await prisma.paymentReconciliationRecord.findFirst({
        where: { paymentId: payment.id, discrepancyType: 'CAPTURE_EXCEEDS_AUTHORIZATION' },
      });
      assert.ok(discrepancy);
    });

    await test('capture failure is recoverable by a later capture', async () => {
      fresh();
      const ride = await makeRide(customerA.profileId);
      const created = await call('POST', '/payments', customerA.token, {
        rideId: ride.id,
        paymentType: 'AUTHORIZATION',
      });
      expectStatus(created, 201);
      const payment = created.body.data.payment;
      await createRideFare(ride, 15);
      mockPaymentGateway.queueResponse('capturePayment', {
        ok: false,
        error: { code: 'PAYMENT_DECLINED', message: 'Capture declined', retryable: false },
      });
      const failed = await PaymentService.capturePayment(payment.id);
      assert.equal(failed.captured, false);
      assert.equal(failed.payment.status, 'AUTHORIZED');
      const failedAttempt = await prisma.paymentAttempt.findFirstOrThrow({
        where: { paymentId: payment.id, operationType: 'CAPTURE' },
      });
      assert.equal(failedAttempt.status, 'FAILED');
      const recovered = await PaymentService.capturePayment(payment.id);
      assert.equal(recovered.captured, true);
      assert.equal(recovered.payment.status, 'CAPTURED');
      assert.equal(mockPaymentGateway.getCalls('capturePayment').length, 2);
    });

    await test('repeated Ride completion and final fare events capture once', async () => {
      fresh();
      const ride = await makeRide(customerA.profileId);
      const created = await call('POST', '/payments', customerA.token, {
        rideId: ride.id,
        paymentType: 'AUTHORIZATION',
      });
      expectStatus(created, 201);
      const payment = created.body.data.payment;
      await createRideFare(ride, 15);
      await PaymentService.handleRideCompletedEvent(ride.id);
      await PaymentService.handleFinalFareEvent({ rideId: ride.id });
      await PaymentService.handleRideCompletedEvent(ride.id);
      const detail = await PaymentService.getAdminPaymentDetail(payment.id);
      assert.equal(detail.status, 'CAPTURED');
      assert.equal(mockPaymentGateway.getCalls('capturePayment').length, 1);
      assert.equal(await outboxCount(payment.id, 'payment.captured'), 1);
    });

    await test('cancel authorized payment and publish cancelled event', async () => {
      fresh();
      const ride = await makeRide(customerA.profileId);
      const created = await call('POST', '/payments', customerA.token, {
        rideId: ride.id,
        paymentType: 'AUTHORIZATION',
      });
      expectStatus(created, 201);
      const payment = created.body.data.payment;
      const cancelled = await PaymentService.cancelPayment(
        payment.id,
        'Customer requested cancellation',
      );
      assert.equal(cancelled.status, 'CANCELLED');
      assert.equal(mockPaymentGateway.getCalls('cancelPayment').length, 1);
      assert.equal(await outboxCount(payment.id, 'payment.cancelled'), 1);
    });

    // ------------------------------------------------------------------ D. Webhooks
    const makeActionablePayment = async (
      customer: { token: string; profileId: string },
      amount = 20,
    ): Promise<{ payment: any; ride: Ride }> => {
      const ride = await makeRide(customer.profileId, { estimatedFare: amount });
      mockPaymentGateway.queueResponse('createPayment', {
        ok: true,
        data: {
          providerStatus: 'REQUIRES_ACTION',
          status: 'REQUIRES_ACTION',
          providerTransactionId: `txn-wh-${crypto.randomBytes(3).toString('hex')}`,
          providerSessionId: `sess-wh-${crypto.randomBytes(3).toString('hex')}`,
          hostedPaymentUrl: 'https://mock.pay/session/action',
          expiresAt: new Date(Date.now() + 1_800_000).toISOString(),
          requiredAction: 'AUTHENTICATE',
          amount: amount.toFixed(2),
          currency: 'EUR',
        },
      });
      const result = await call('POST', '/payments', customer.token, { rideId: ride.id });
      expectStatus(result, 201);
      assert.equal(result.body.data.payment.status, 'REQUIRES_ACTION');
      return { payment: result.body.data.payment, ride };
    };

    await test('valid signed webhook transitions payment and stores sanitized event', async () => {
      fresh();
      const { payment } = await makeActionablePayment(customerA);
      const eventId = `evt-${RUN}-valid`;
      const result = await signedWebhook('mock', {
        providerEventId: eventId,
        eventType: 'payment.succeeded',
        paymentReference: payment.paymentReference,
        amount: '20.00',
        currency: 'EUR',
        savedCardToken: 'tok-should-not-store',
      });
      expectStatus(result, 200);
      assert.equal(result.body.data.processingStatus, 'PROCESSED');
      const stored = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
      assert.equal(stored.status, 'SUCCEEDED');
      const eventRow = await prisma.paymentWebhookEvent.findFirstOrThrow({
        where: { provider: 'MOCK', providerEventId: eventId },
      });
      assert.equal(eventRow.signatureVerified, true);
      assert.equal(eventRow.processingStatus, 'PROCESSED');
      assert.equal(
        JSON.stringify(eventRow.sanitizedPayload).includes('tok-should-not-store'),
        false,
      );
      assert.equal(await outboxCount(payment.id, 'payment.succeeded'), 1);
      const history = await prisma.paymentStatusHistory.findFirst({
        where: { paymentId: payment.id, operationType: 'VERIFY_WEBHOOK' },
      });
      assert.ok(history);
    });

    await test('invalid webhook signature rejected with 401', async () => {
      fresh();
      const { payment } = await makeActionablePayment(customerA);
      const result = await signedWebhook(
        'mock',
        {
          providerEventId: `evt-${RUN}-badsig`,
          eventType: 'payment.succeeded',
          paymentReference: payment.paymentReference,
          amount: '20.00',
          currency: 'EUR',
        },
        { signature: 'deadbeef' },
      );
      expectStatus(result, 401);
      expectCode(result, 'PAYMENT_WEBHOOK_INVALID_SIGNATURE');
      const eventRow = await prisma.paymentWebhookEvent.findFirst({
        where: { providerEventId: `evt-${RUN}-badsig` },
      });
      assert.equal(eventRow, null);
    });

    await test('malformed webhook payload rejected with 400', async () => {
      fresh();
      const result = await signedWebhook('mock', { foo: 'bar' });
      expectStatus(result, 400);
      expectCode(result, 'PAYMENT_WEBHOOK_INVALID_PAYLOAD');
    });

    await test('webhook for a payment of another provider is rejected and changes nothing', async () => {
      fresh();
      const { payment } = await makeActionablePayment(customerA);
      await prisma.payment.update({ where: { id: payment.id }, data: { provider: 'STRIPE' } });
      const result = await signedWebhook('mock', {
        providerEventId: `evt-${RUN}-provider-mismatch`,
        eventType: 'payment.succeeded',
        paymentReference: payment.paymentReference,
        amount: '20.00',
        currency: 'EUR',
      });
      expectStatus(result, 200);
      assert.equal(result.body.data.processingStatus, 'FAILED');
      assert.equal(result.body.data.failureReason, 'PROVIDER_MISMATCH');
      const stored = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
      assert.equal(stored.status, 'REQUIRES_ACTION');
    });

    await test('a paid transition without amount and currency is rejected', async () => {
      fresh();
      const { payment } = await makeActionablePayment(customerA);
      for (const [suffix, extra] of [
        ['no-amount', { currency: 'EUR' }],
        ['no-currency', { amount: '20.00' }],
        ['neither', {}],
      ] as const) {
        const result = await signedWebhook('mock', {
          providerEventId: `evt-${RUN}-${suffix}`,
          eventType: 'payment.succeeded',
          paymentReference: payment.paymentReference,
          ...extra,
        });
        expectStatus(result, 200);
        assert.equal(result.body.data.processingStatus, 'FAILED');
        assert.equal(result.body.data.failureReason, 'AMOUNT_OR_CURRENCY_MISSING');
      }
      const stored = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
      assert.equal(stored.status, 'REQUIRES_ACTION');
    });

    await test('a client cannot choose the provider of a saved payment method', async () => {
      fresh();
      const result = await call('POST', '/payment-methods', customerA.token, {
        provider: 'MOCK',
        providerMethodId: `tok-${RUN}-provider-choice`,
        type: 'CARD',
      });
      expectStatus(result, 422);
      const stored = await prisma.paymentMethod.count({
        where: { providerMethodId: `tok-${RUN}-provider-choice` },
      });
      assert.equal(stored, 0);
    });

    await test('an admin refund without an idempotency key is rejected before any refund exists', async () => {
      fresh();
      const { payment } = await makeActionablePayment(customerA);
      const result = await call('POST', `/admin/payments/${payment.id}/refund`, admin.token, {
        reason: 'missing idempotency key',
      });
      expectStatus(result, 400);
      expectCode(result, 'PAYMENT_REFUND_IDEMPOTENCY_KEY_REQUIRED');
      assert.equal(await prisma.paymentRefund.count({ where: { paymentId: payment.id } }), 0);
    });

    await test('duplicate webhook is idempotent and performs no second operation', async () => {
      fresh();
      const { payment } = await makeActionablePayment(customerA);
      const payload = {
        providerEventId: `evt-${RUN}-dupwh`,
        eventType: 'payment.succeeded',
        paymentReference: payment.paymentReference,
        amount: '20.00',
        currency: 'EUR',
      };
      const first = await signedWebhook('mock', payload);
      expectStatus(first, 200);
      assert.equal(first.body.data.processingStatus, 'PROCESSED');
      const historyBefore = await prisma.paymentStatusHistory.count({
        where: { paymentId: payment.id },
      });
      const second = await signedWebhook('mock', payload);
      expectStatus(second, 200);
      assert.equal(second.body.data.duplicate, true);
      const historyAfter = await prisma.paymentStatusHistory.count({
        where: { paymentId: payment.id },
      });
      assert.equal(historyAfter, historyBefore);
      assert.equal(await outboxCount(payment.id, 'payment.succeeded'), 1);
    });

    await test('concurrent duplicate webhook processed once', async () => {
      fresh();
      const { payment } = await makeActionablePayment(customerA);
      const payload = {
        providerEventId: `evt-${RUN}-concwh`,
        eventType: 'payment.succeeded',
        paymentReference: payment.paymentReference,
        amount: '20.00',
        currency: 'EUR',
      };
      const results = await Promise.all([
        signedWebhook('mock', payload),
        signedWebhook('mock', payload),
      ]);
      for (const result of results) expectStatus(result, 200);
      assert.ok(results.some((result) => result.body.data.duplicate === true));
      const stored = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
      assert.equal(stored.status, 'SUCCEEDED');
      assert.equal(await outboxCount(payment.id, 'payment.succeeded'), 1);
      assert.equal(
        await prisma.paymentWebhookEvent.count({
          where: { providerEventId: `evt-${RUN}-concwh` },
        }),
        1,
      );
    });

    await test('out-of-order and delayed webhook cannot downgrade verified state', async () => {
      fresh();
      const ride = await makeRide(customerA.profileId);
      const created = await call('POST', '/payments', customerA.token, {
        rideId: ride.id,
        paymentType: 'AUTHORIZATION',
      });
      expectStatus(created, 201);
      const payment = created.body.data.payment;
      const succeeded = await signedWebhook('mock', {
        providerEventId: `evt-${RUN}-ooo-1`,
        eventType: 'payment.captured',
        paymentReference: payment.paymentReference,
        amount: '20.00',
        currency: 'EUR',
      });
      expectStatus(succeeded, 200);
      assert.equal(succeeded.body.data.processingStatus, 'PROCESSED');
      const delayed = await signedWebhook('mock', {
        providerEventId: `evt-${RUN}-ooo-2`,
        eventType: 'payment.authorized',
        paymentReference: payment.paymentReference,
        amount: '20.00',
        currency: 'EUR',
      });
      expectStatus(delayed, 200);
      assert.equal(delayed.body.data.processingStatus, 'SKIPPED');
      const stored = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
      assert.equal(stored.status, 'CAPTURED');
    });

    await test('unknown payment reference, amount mismatch and currency mismatch fail safely', async () => {
      fresh();
      const unknown = await signedWebhook('mock', {
        providerEventId: `evt-${RUN}-unknown`,
        eventType: 'payment.succeeded',
        paymentReference: `PAY-DOES-NOT-EXIST-${RUN}`,
        amount: '20.00',
        currency: 'EUR',
      });
      expectStatus(unknown, 200);
      assert.equal(unknown.body.data.processingStatus, 'FAILED');
      assert.equal(unknown.body.data.failureReason, 'PAYMENT_NOT_FOUND');

      const { payment } = await makeActionablePayment(customerA);
      const amountMismatch = await signedWebhook('mock', {
        providerEventId: `evt-${RUN}-amt`,
        eventType: 'payment.succeeded',
        paymentReference: payment.paymentReference,
        amount: '19.00',
        currency: 'EUR',
      });
      expectStatus(amountMismatch, 200);
      assert.equal(amountMismatch.body.data.processingStatus, 'FAILED');
      assert.equal(amountMismatch.body.data.failureReason, 'AMOUNT_MISMATCH');
      const currencyMismatch = await signedWebhook('mock', {
        providerEventId: `evt-${RUN}-cur`,
        eventType: 'payment.succeeded',
        paymentReference: payment.paymentReference,
        amount: '20.00',
        currency: 'USD',
      });
      expectStatus(currencyMismatch, 200);
      assert.equal(currencyMismatch.body.data.processingStatus, 'FAILED');
      assert.equal(currencyMismatch.body.data.failureReason, 'CURRENCY_MISMATCH');
      const stored = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
      assert.equal(stored.status, 'REQUIRES_ACTION');
      const discrepancies = await prisma.paymentReconciliationRecord.findMany({
        where: { paymentId: payment.id },
      });
      assert.ok(discrepancies.some((row) => row.discrepancyType === 'AMOUNT_MISMATCH'));
      assert.ok(discrepancies.some((row) => row.discrepancyType === 'CURRENCY_MISMATCH'));
    });

    await test('webhook replay timestamp outside tolerance rejected', async () => {
      fresh();
      const { payment } = await makeActionablePayment(customerA);
      const oldTimestamp = Math.floor((Date.now() - 3_600_000) / 1000);
      const result = await signedWebhook(
        'mock',
        {
          providerEventId: `evt-${RUN}-oldts`,
          eventType: 'payment.succeeded',
          paymentReference: payment.paymentReference,
          amount: '20.00',
          currency: 'EUR',
        },
        { timestamp: oldTimestamp },
      );
      expectStatus(result, 401);
      expectCode(result, 'PAYMENT_WEBHOOK_INVALID_SIGNATURE');
    });

    await test('disputed webhook transitions payment and publishes payment.disputed', async () => {
      fresh();
      const ride = await makeRide(customerA.profileId);
      const created = await call('POST', '/payments', customerA.token, { rideId: ride.id });
      expectStatus(created, 201);
      const payment = created.body.data.payment;
      const result = await signedWebhook('mock', {
        providerEventId: `evt-${RUN}-dispute`,
        eventType: 'payment.disputed',
        paymentReference: payment.paymentReference,
        amount: '20.00',
        currency: 'EUR',
      });
      expectStatus(result, 200);
      assert.equal(result.body.data.processingStatus, 'PROCESSED');
      const stored = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
      assert.equal(stored.status, 'DISPUTED');
      assert.equal(await outboxCount(payment.id, 'payment.disputed'), 1);
    });

    await test('failed verified webhook is recovered by maintenance job', async () => {
      fresh();
      const { payment } = await makeActionablePayment(customerA);
      const eventId = `evt-${RUN}-recover`;
      const event = await prisma.paymentWebhookEvent.create({
        data: {
          provider: 'MOCK',
          providerEventId: eventId,
          paymentId: payment.id,
          eventType: 'payment.succeeded',
          sanitizedPayload: {
            providerEventId: eventId,
            eventType: 'payment.succeeded',
            paymentReference: payment.paymentReference,
            amount: '20.00',
            currency: 'EUR',
          },
          signatureVerified: true,
          processingStatus: 'FAILED',
          failureReason: 'PROCESSING_ERROR:temporary',
          attempts: 1,
          nextAttemptAt: new Date(Date.now() - 60_000),
        },
      });
      const result = await runPaymentMaintenance({ now: new Date(), limit: 500 });
      assert.ok(result.webhooksRecovered >= 1);
      const recovered = await prisma.paymentWebhookEvent.findUniqueOrThrow({
        where: { id: event.id },
      });
      assert.equal(recovered.processingStatus, 'PROCESSED');
      const stored = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
      assert.equal(stored.status, 'SUCCEEDED');
    });

    await test('exhausted failed webhook is not retried again', async () => {
      fresh();
      const { payment } = await makeActionablePayment(customerA);
      const eventId = `evt-${RUN}-exhausted`;
      const event = await prisma.paymentWebhookEvent.create({
        data: {
          provider: 'MOCK',
          providerEventId: eventId,
          paymentId: payment.id,
          eventType: 'payment.succeeded',
          sanitizedPayload: {
            providerEventId: eventId,
            eventType: 'payment.succeeded',
            paymentReference: payment.paymentReference,
            amount: '20.00',
            currency: 'EUR',
          },
          signatureVerified: true,
          processingStatus: 'FAILED',
          failureReason: 'PROCESSING_ERROR:temporary',
          attempts: config.payment.maxRetries,
          nextAttemptAt: new Date(Date.now() - 60_000),
        },
      });
      await runPaymentMaintenance({ now: new Date(), limit: 500 });
      const after = await prisma.paymentWebhookEvent.findUniqueOrThrow({ where: { id: event.id } });
      assert.equal(after.processingStatus, 'FAILED');
      const stored = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
      assert.equal(stored.status, 'REQUIRES_ACTION');
    });

    // ------------------------------------------------------------------ E. Refunds
    await test('admin full refund executes, audits and publishes events', async () => {
      fresh();
      const ride = await makeRide(customerA.profileId, { estimatedFare: 20 });
      const created = await call('POST', '/payments', customerA.token, { rideId: ride.id });
      expectStatus(created, 201);
      const payment = created.body.data.payment;
      const refund = await adminCreateRefund(
        payment.id,
        { reason: 'Customer support resolution', amount: '20.00' },
        { 'idempotency-key': `refund-${RUN}-full` },
      );
      expectStatus(refund, 201);
      assert.equal(refund.body.data.refund.status, 'SUCCEEDED');
      assert.equal(refund.body.data.refund.amount, 20);
      assert.ok(refund.body.data.refund.providerRefundId);
      const stored = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
      assert.equal(stored.status, 'REFUNDED');
      const audit = await prisma.adminAuditLog.findFirst({
        where: {
          module: 'payment',
          eventType: 'payment.refund.initiated',
          resourceId: refund.body.data.refund.id,
        },
      });
      assert.ok(audit);
      assert.equal(await outboxCount(payment.id, 'payment.refund.requested'), 1);
      assert.equal(await outboxCount(payment.id, 'payment.refund.succeeded'), 1);
    });

    await test('partial refunds accumulate and full refund closes refundable balance', async () => {
      fresh();
      const ride = await makeRide(customerA.profileId, { estimatedFare: 20 });
      const created = await call('POST', '/payments', customerA.token, { rideId: ride.id });
      expectStatus(created, 201);
      const payment = created.body.data.payment;
      const first = await adminCreateRefund(payment.id, {
        reason: 'Partial refund one',
        amount: '5.00',
        idempotencyKey: `partial-${RUN}-1`,
      });
      expectStatus(first, 201);
      assert.equal(first.body.data.refund.status, 'SUCCEEDED');
      let stored = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
      assert.equal(stored.status, 'PARTIALLY_REFUNDED');
      const second = await adminCreateRefund(payment.id, {
        reason: 'Partial refund two',
        amount: '10.00',
        idempotencyKey: `partial-${RUN}-2`,
      });
      expectStatus(second, 201);
      stored = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
      assert.equal(stored.status, 'PARTIALLY_REFUNDED');
      const third = await adminCreateRefund(payment.id, {
        reason: 'Final partial refund',
        amount: '5.00',
        idempotencyKey: `partial-${RUN}-3`,
      });
      expectStatus(third, 201);
      stored = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
      assert.equal(stored.status, 'REFUNDED');
      const fourth = await adminCreateRefund(payment.id, {
        reason: 'Too much',
        amount: '1.00',
      });
      expectStatus(fourth, 409);
      expectCode(fourth, 'PAYMENT_REFUND_NOT_ALLOWED');
    });

    await test('refund exceeding refundable balance rejected', async () => {
      fresh();
      const ride = await makeRide(customerA.profileId, { estimatedFare: 20 });
      const created = await call('POST', '/payments', customerA.token, { rideId: ride.id });
      expectStatus(created, 201);
      const payment = created.body.data.payment;
      const result = await adminCreateRefund(payment.id, {
        reason: 'Over refund',
        amount: '25.00',
      });
      expectStatus(result, 409);
      expectCode(result, 'PAYMENT_REFUND_EXCEEDS_REFUNDABLE');
      assert.equal(mockPaymentGateway.getCalls('refundPayment').length, 0);
    });

    await test('duplicate refund request is idempotent and conflicting reuse rejected', async () => {
      fresh();
      const ride = await makeRide(customerA.profileId, { estimatedFare: 20 });
      const created = await call('POST', '/payments', customerA.token, { rideId: ride.id });
      expectStatus(created, 201);
      const payment = created.body.data.payment;
      const body = {
        reason: 'Duplicate refund test',
        amount: '5.00',
        idempotencyKey: `refund-${RUN}-dup`,
      };
      const first = await adminCreateRefund(payment.id, body);
      expectStatus(first, 201);
      const second = await adminCreateRefund(payment.id, body);
      expectStatus(second, 200);
      assert.equal(second.body.data.replayed, true);
      assert.equal(second.body.data.refund.id, first.body.data.refund.id);
      assert.equal(mockPaymentGateway.getCalls('refundPayment').length, 1);
      const conflict = await adminCreateRefund(payment.id, {
        reason: 'Duplicate refund test',
        amount: '6.00',
        idempotencyKey: `refund-${RUN}-dup`,
      });
      expectStatus(conflict, 409);
      expectCode(conflict, 'PAYMENT_REFUND_IDEMPOTENCY_CONFLICT');
      assert.equal(await outboxCount(payment.id, 'payment.refund.requested'), 1);
    });

    await test('only one refund request per payment is open at a time and the balance holds', async () => {
      fresh();
      const ride = await makeRide(customerA.profileId, { estimatedFare: 20 });
      const created = await call('POST', '/payments', customerA.token, { rideId: ride.id });
      expectStatus(created, 201);
      const payment = created.body.data.payment;
      const results = await Promise.all([
        adminRequestRefund(payment.id, {
          reason: 'Concurrent refund one',
          amount: '12.00',
          idempotencyKey: `conc-${RUN}-1`,
        }),
        adminRequestRefund(payment.id, {
          reason: 'Concurrent refund two',
          amount: '12.00',
          idempotencyKey: `conc-${RUN}-2`,
        }),
      ]);
      assert.deepEqual(results.map((result) => result.status).sort(), [202, 409]);
      const rejected = results.find((result) => result.status === 409)!;
      expectCode(rejected, 'ADMIN_APPROVAL_ALREADY_PENDING');
      const open = results.find((result) => result.status === 202)!;
      expectStatus(await approveRefund(open.body.data.approvalId, open.body.data.payloadHash), 200);
      // 12.00 of 20.00 is refunded; a second 12.00 can no longer be asked for.
      const again = await adminRequestRefund(payment.id, {
        reason: 'Concurrent refund three',
        amount: '12.00',
      });
      expectStatus(again, 409);
      expectCode(again, 'PAYMENT_REFUND_EXCEEDS_REFUNDABLE');
      const refunds = await prisma.paymentRefund.findMany({ where: { paymentId: payment.id } });
      assert.equal(refunds.length, 1);
      assert.equal(refunds[0].status, 'SUCCEEDED');
      const stored = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
      assert.equal(stored.status, 'PARTIALLY_REFUNDED');
    });

    await test('an admin refund request only asks: 202, nothing reserved or sent until approved', async () => {
      fresh();
      const ride = await makeRide(customerA.profileId, { estimatedFare: 20 });
      const created = await call('POST', '/payments', customerA.token, { rideId: ride.id });
      expectStatus(created, 201);
      const payment = created.body.data.payment;
      const requested = await adminRequestRefund(payment.id, {
        reason: 'Waiting for a second administrator',
        amount: '8.00',
      });
      expectStatus(requested, 202);
      const data = requested.body.data;
      assert.deepEqual(Object.keys(data).sort(), [
        'approvalId',
        'expiresAt',
        'payloadHash',
        'status',
      ]);
      assert.equal(data.status, 'PENDING');
      assert.equal(await prisma.paymentRefund.count({ where: { paymentId: payment.id } }), 0);
      assert.equal(mockPaymentGateway.getCalls('refundPayment').length, 0);
      const row = await prisma.makerCheckerRequest.findUniqueOrThrow({
        where: { id: data.approvalId },
      });
      assert.equal(row.actionType, 'REFUND_APPROVAL');
      assert.equal(row.checkerRule, 'admin:refund:approve');
      assert.equal(row.subjectId, payment.id);
      assert.equal(row.requestedByUserId, admin.user.id);
      const approved = await approveRefund(data.approvalId, data.payloadHash);
      expectStatus(approved, 200);
      assert.equal(approved.body.data.status, 'APPROVED');
      assert.equal(mockPaymentGateway.getCalls('refundPayment').length, 1);
      const refund = await prisma.paymentRefund.findFirstOrThrow({
        where: { paymentId: payment.id },
      });
      assert.equal(refund.status, 'SUCCEEDED');
      assert.equal(refund.initiatedBy, admin.user.id);
      // The refund is audited under the maker and linked to the approval.
      const audit = await prisma.adminAuditLog.findFirst({
        where: { eventType: 'payment.refund.initiated', resourceId: refund.id },
      });
      assert.equal(audit?.makerCheckerRequestId, data.approvalId);
    });

    await test('the maker cannot approve their own refund; a wrong hash or an admin without the code fails', async () => {
      fresh();
      const ride = await makeRide(customerA.profileId, { estimatedFare: 20 });
      const created = await call('POST', '/payments', customerA.token, { rideId: ride.id });
      expectStatus(created, 201);
      const payment = created.body.data.payment;
      const requested = await adminRequestRefund(payment.id, {
        reason: 'Self approval attempt',
        amount: '5.00',
      });
      expectStatus(requested, 202);
      const { approvalId, payloadHash } = requested.body.data;
      const own = await approveRefund(approvalId, payloadHash, admin.token);
      expectStatus(own, 403);
      expectCode(own, 'ADMIN_APPROVAL_SELF_APPROVAL_FORBIDDEN');
      const noCode = await approveRefund(approvalId, payloadHash, adminNoPerm.token);
      expectStatus(noCode, 403);
      const wrongHash = await approveRefund(approvalId, '0'.repeat(64));
      expectStatus(wrongHash, 409);
      expectCode(wrongHash, 'ADMIN_APPROVAL_PAYLOAD_CHANGED');
      const row = await prisma.makerCheckerRequest.findUniqueOrThrow({ where: { id: approvalId } });
      assert.equal(row.status, 'PENDING');
      assert.equal(await prisma.paymentRefund.count({ where: { paymentId: payment.id } }), 0);
      assert.equal(mockPaymentGateway.getCalls('refundPayment').length, 0);
      const rejected = await call('POST', `/admin/approvals/${approvalId}/reject`, checker.token, {
        note: 'Not warranted',
      });
      expectStatus(rejected, 200);
      const decided = await approveRefund(approvalId, payloadHash);
      expectStatus(decided, 409);
      expectCode(decided, 'ADMIN_APPROVAL_NOT_PENDING');
      assert.equal(await prisma.paymentRefund.count({ where: { paymentId: payment.id } }), 0);
    });

    await test('a repeated refund request returns the same approval and never refunds twice', async () => {
      fresh();
      const ride = await makeRide(customerA.profileId, { estimatedFare: 20 });
      const created = await call('POST', '/payments', customerA.token, { rideId: ride.id });
      expectStatus(created, 201);
      const payment = created.body.data.payment;
      const body = {
        reason: 'Replayed refund request',
        amount: '5.00',
        idempotencyKey: `refund-${RUN}-replay`,
      };
      const first = await adminRequestRefund(payment.id, body);
      expectStatus(first, 202);
      assert.equal(first.headers.get('idempotent-replay'), null);
      const second = await adminRequestRefund(payment.id, body);
      expectStatus(second, 202);
      assert.equal(second.headers.get('idempotent-replay'), 'true');
      assert.equal(second.body.data.approvalId, first.body.data.approvalId);
      assert.equal(await prisma.makerCheckerRequest.count({ where: { subjectId: payment.id } }), 1);
      expectStatus(
        await approveRefund(first.body.data.approvalId, first.body.data.payloadHash),
        200,
      );
      const afterApproval = await adminRequestRefund(payment.id, body);
      expectStatus(afterApproval, 202);
      assert.equal(afterApproval.body.data.approvalId, first.body.data.approvalId);
      assert.equal(afterApproval.body.data.status, 'APPROVED');
      assert.equal(await prisma.paymentRefund.count({ where: { paymentId: payment.id } }), 1);
      assert.equal(mockPaymentGateway.getCalls('refundPayment').length, 1);
      const conflict = await adminRequestRefund(payment.id, { ...body, amount: '6.00' });
      expectStatus(conflict, 409);
      expectCode(conflict, 'PAYMENT_REFUND_IDEMPOTENCY_CONFLICT');
    });

    await test('an approval is stale, not executed, when the payment no longer allows the refund', async () => {
      fresh();
      const ride = await makeRide(customerA.profileId, { estimatedFare: 20 });
      const created = await call('POST', '/payments', customerA.token, { rideId: ride.id });
      expectStatus(created, 201);
      const payment = created.body.data.payment;
      const requested = await adminRequestRefund(payment.id, {
        reason: 'Stale approval test',
        amount: '20.00',
      });
      expectStatus(requested, 202);
      // Part 21 refunds 5.00 first, so 20.00 is no longer left.
      await PaymentRefundService.refundPayment({
        paymentId: payment.id,
        amount: '5.00',
        reasonCode: 'PART21_TEST',
        refundId: `part21-stale-${RUN}`,
      });
      const approved = await approveRefund(
        requested.body.data.approvalId,
        requested.body.data.payloadHash,
      );
      expectStatus(approved, 409);
      expectCode(approved, 'ADMIN_APPROVAL_STALE');
      const row = await prisma.makerCheckerRequest.findUniqueOrThrow({
        where: { id: requested.body.data.approvalId },
      });
      assert.equal(row.status, 'REJECTED');
      assert.equal(row.closeReason, 'EXECUTION_STALE');
      assert.equal(await prisma.paymentRefund.count({ where: { paymentId: payment.id } }), 1);
      assert.equal(mockPaymentGateway.getCalls('refundPayment').length, 1);
    });

    await test('a reserved refund that was never sent is sent by maintenance, once', async () => {
      fresh();
      const ride = await makeRide(customerA.profileId, { estimatedFare: 20 });
      const created = await call('POST', '/payments', customerA.token, { rideId: ride.id });
      expectStatus(created, 201);
      const payment = created.body.data.payment;
      // What an approval leaves behind if the process stops after it commits and before the send.
      const instruction = {
        paymentId: payment.id,
        amount: '7.00',
        idempotencyKey: `unsent-${RUN}`,
        initiatedBy: admin.user.id,
      };
      const prepared = await prepareRefund(instruction);
      const reserved = await prisma.$transaction((tx) =>
        reserveRefundInTx(tx, prepared, instruction),
      );
      assert.equal(reserved.replay, false);
      assert.equal(reserved.refund.status, 'PENDING');
      assert.equal(mockPaymentGateway.getCalls('refundPayment').length, 0);

      // Just reserved: still inside the grace period, so the approval's own send may be in flight.
      const early = await runPaymentMaintenance({ now: new Date() });
      assert.equal(early.refundsDispatched, 0);
      assert.equal(mockPaymentGateway.getCalls('refundPayment').length, 0);

      const later = new Date(Date.now() + 10 * 60_000);
      const swept = await runPaymentMaintenance({ now: later });
      assert.equal(swept.refundsDispatched, 1);
      assert.equal(mockPaymentGateway.getCalls('refundPayment').length, 1);
      const refund = await prisma.paymentRefund.findUniqueOrThrow({
        where: { id: reserved.refund.id },
      });
      assert.equal(refund.status, 'SUCCEEDED');
      assert.ok(refund.providerRefundId);
      // The same maintenance run also reconciles, and the mock provider keeps no refund record, so
      // the payment status is not asserted here; the refund's own success event is.
      assert.equal(await outboxCount(payment.id, 'payment.refund.succeeded'), 1);

      const again = await runPaymentMaintenance({ now: new Date(later.getTime() + 600_000) });
      assert.equal(again.refundsDispatched, 0);
      assert.equal(mockPaymentGateway.getCalls('refundPayment').length, 1);
    });

    await test('failed refund is recorded and later refund succeeds', async () => {
      fresh();
      const ride = await makeRide(customerA.profileId, { estimatedFare: 20 });
      const created = await call('POST', '/payments', customerA.token, { rideId: ride.id });
      expectStatus(created, 201);
      const payment = created.body.data.payment;
      mockPaymentGateway.queueResponse('refundPayment', {
        ok: false,
        error: { code: 'REFUND_DECLINED', message: 'Refund declined', retryable: false },
      });
      const failed = await adminCreateRefund(payment.id, {
        reason: 'Failed refund first',
        amount: '20.00',
      });
      expectStatus(failed, 201);
      assert.equal(failed.body.data.refund.status, 'FAILED');
      let stored = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
      assert.equal(stored.status, 'SUCCEEDED');
      assert.equal(await outboxCount(payment.id, 'payment.refund.failed'), 1);
      const retried = await adminCreateRefund(payment.id, {
        reason: 'Retry refund after failure',
        amount: '20.00',
        idempotencyKey: `refund-${RUN}-after-fail`,
      });
      expectStatus(retried, 201);
      assert.equal(retried.body.data.refund.status, 'SUCCEEDED');
      stored = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
      assert.equal(stored.status, 'REFUNDED');
    });

    await test('refund timeout stays PROCESSING (no REQUIRES_REVIEW) and reconciles to REFUNDED', async () => {
      fresh();
      const ride = await makeRide(customerA.profileId, { estimatedFare: 20 });
      const created = await call('POST', '/payments', customerA.token, { rideId: ride.id });
      expectStatus(created, 201);
      const payment = created.body.data.payment;
      mockPaymentGateway.queueResponse('refundPayment', {
        ok: false,
        error: { code: 'TIMEOUT', message: 'Refund timeout', retryable: false },
      });
      const uncertain = await adminCreateRefund(payment.id, {
        reason: 'Refund timeout test',
        amount: '20.00',
        idempotencyKey: `refund-${RUN}-timeout`,
      });
      expectStatus(uncertain, 201);
      assert.equal(uncertain.body.data.refund.status, 'PROCESSING');
      assert.notEqual(uncertain.body.data.refund.status, 'REQUIRES_REVIEW');
      let stored = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
      assert.equal(stored.status, 'REFUND_PENDING');
      mockPaymentGateway.setProviderPayment(payment.paymentReference, {
        refunds: [
          {
            providerRefundId: `pr-${RUN}-recon`,
            status: 'SUCCEEDED',
            providerStatus: 'SUCCEEDED',
            amount: '20.00',
            currency: 'EUR',
          },
        ],
      });
      const outcome = await PaymentReconciliationService.reconcilePayment(payment.id, {
        trigger: 'TEST',
        recordMatched: false,
      });
      assert.equal(outcome.ok, true);
      assert.equal(outcome.syncedRefunds, 1);
      const refundRow = await prisma.paymentRefund.findUniqueOrThrow({
        where: { id: uncertain.body.data.refund.id },
      });
      assert.equal(refundRow.status, 'SUCCEEDED');
      assert.equal(refundRow.providerRefundId, `pr-${RUN}-recon`);
      stored = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
      assert.equal(stored.status, 'REFUNDED');
      assert.equal(await outboxCount(payment.id, 'payment.refund.succeeded'), 1);
    });

    await test('Part 21 refundId contract is idempotent and stored', async () => {
      fresh();
      const ride = await makeRide(customerA.profileId, { estimatedFare: 20 });
      const created = await call('POST', '/payments', customerA.token, { rideId: ride.id });
      expectStatus(created, 201);
      const payment = created.body.data.payment;
      const refundId = `part21-refund-${RUN}`;
      const first = await PaymentRefundService.refundPayment({
        paymentId: payment.id,
        amount: '5.00',
        reasonCode: 'PART21_TEST',
        refundId,
      });
      assert.equal(first.refund.status, 'SUCCEEDED');
      assert.equal(first.refund.refundId, refundId);
      const second = await PaymentRefundService.refundPayment({
        paymentId: payment.id,
        amount: '5.00',
        reasonCode: 'PART21_TEST',
        refundId,
      });
      assert.equal(second.replayed, true);
      assert.equal(second.refund.id, first.refund.id);
      assert.equal(mockPaymentGateway.getCalls('refundPayment').length, 1);
    });

    await test('refund success webhook reconciles pending refund', async () => {
      fresh();
      const ride = await makeRide(customerA.profileId, { estimatedFare: 20 });
      const created = await call('POST', '/payments', customerA.token, { rideId: ride.id });
      expectStatus(created, 201);
      const payment = created.body.data.payment;
      mockPaymentGateway.queueResponse('refundPayment', {
        ok: false,
        error: { code: 'TIMEOUT', message: 'Refund timeout', retryable: false },
      });
      const uncertain = await adminCreateRefund(payment.id, {
        reason: 'Refund webhook test',
        amount: '20.00',
      });
      expectStatus(uncertain, 201);
      const result = await signedWebhook('mock', {
        providerEventId: `evt-${RUN}-refund-ok`,
        eventType: 'refund.succeeded',
        paymentReference: payment.paymentReference,
        amount: '20.00',
        currency: 'EUR',
        providerRefundId: `pr-${RUN}-webhook`,
      });
      expectStatus(result, 200);
      assert.equal(result.body.data.processingStatus, 'PROCESSED');
      const refundRow = await prisma.paymentRefund.findUniqueOrThrow({
        where: { id: uncertain.body.data.refund.id },
      });
      assert.equal(refundRow.status, 'SUCCEEDED');
      const stored = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
      assert.equal(stored.status, 'REFUNDED');
    });

    // ------------------------------------------------------------------ F. Reconciliation / maintenance / reliability
    await test('stuck payment recovered from provider state', async () => {
      fresh();
      const ride = await makeRide(customerA.profileId, { estimatedFare: 20 });
      mockPaymentGateway.queueResponse('createPayment', {
        ok: false,
        error: { code: 'TIMEOUT', message: 'Gateway timeout', retryable: false },
      });
      const created = await call('POST', '/payments', customerA.token, { rideId: ride.id });
      expectStatus(created, 201);
      const payment = created.body.data.payment;
      assert.equal(payment.status, 'PROCESSING');
      mockPaymentGateway.setProviderPayment(payment.paymentReference, {
        status: 'SUCCEEDED',
        providerStatus: 'SUCCEEDED',
        amount: '20.00',
        capturedAmount: '20.00',
        currency: 'EUR',
        providerTransactionId: `txn-stuck-${RUN}`,
      });
      const now = new Date(Date.now() + 16 * 60_000);
      const result = await runPaymentMaintenance({ now, limit: 500 });
      assert.ok(result.stuckPaymentsChecked >= 1);
      assert.ok(result.paymentsRecovered >= 1);
      const stored = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
      assert.equal(stored.status, 'SUCCEEDED');
    });

    await test('stuck unresolved payment creates discrepancy', async () => {
      fresh();
      const ride = await makeRide(customerA.profileId, { estimatedFare: 20 });
      mockPaymentGateway.queueResponse('createPayment', {
        ok: false,
        error: { code: 'TIMEOUT', message: 'Gateway timeout', retryable: false },
      });
      const created = await call('POST', '/payments', customerA.token, { rideId: ride.id });
      expectStatus(created, 201);
      const payment = created.body.data.payment;
      mockPaymentGateway.setProviderPayment(payment.paymentReference, {
        status: 'PROCESSING',
        providerStatus: 'PROCESSING',
        amount: '20.00',
        currency: 'EUR',
      });
      const now = new Date(Date.now() + 16 * 60_000);
      const result = await runPaymentMaintenance({ now, limit: 500 });
      assert.ok(result.stuckDiscrepanciesCreated >= 1);
      const discrepancy = await prisma.paymentReconciliationRecord.findFirst({
        where: { paymentId: payment.id, discrepancyType: 'STUCK_PAYMENT' },
      });
      assert.ok(discrepancy);
    });

    await test('reconciliation detects mismatches and resolves them idempotently', async () => {
      fresh();
      const ride = await makeRide(customerA.profileId, { estimatedFare: 20 });
      const created = await call('POST', '/payments', customerA.token, { rideId: ride.id });
      expectStatus(created, 201);
      const payment = created.body.data.payment;
      const paymentRow = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
      mockPaymentGateway.setProviderPayment(payment.paymentReference, {
        status: 'SUCCEEDED',
        providerStatus: 'SUCCEEDED',
        amount: '20.00',
        capturedAmount: '18.00',
        currency: 'EUR',
        providerTransactionId: `txn-mismatch-${RUN}`,
      });
      const first = await PaymentReconciliationService.reconcilePayment(payment.id, {
        trigger: 'TEST',
      });
      assert.equal(first.ok, true);
      assert.ok(first.discrepancies.includes('AMOUNT_MISMATCH'));
      assert.ok(first.discrepancies.includes('REFERENCE_MISMATCH'));
      const stored = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
      assert.equal(stored.status, 'SUCCEEDED');
      assert.equal(Number(stored.amount), 20);
      const repeat = await PaymentReconciliationService.reconcilePayment(payment.id, {
        trigger: 'TEST',
      });
      assert.equal(repeat.newDiscrepancies, 0);
      const openCount = await prisma.paymentReconciliationRecord.count({
        where: {
          paymentId: payment.id,
          reconciliationStatus: { in: ['DISCREPANCY', 'ESCALATED'] },
        },
      });
      assert.equal(openCount, 2);
      mockPaymentGateway.setProviderPayment(payment.paymentReference, {
        status: 'SUCCEEDED',
        providerStatus: 'SUCCEEDED',
        amount: '20.00',
        capturedAmount: '20.00',
        currency: 'EUR',
        providerTransactionId: paymentRow.transactionRef,
      });
      const resolved = await PaymentReconciliationService.reconcilePayment(payment.id, {
        trigger: 'TEST',
      });
      assert.equal(resolved.discrepancies.length, 0);
      assert.equal(resolved.resolvedDiscrepancies, 2);
      const stillOpen = await prisma.paymentReconciliationRecord.count({
        where: {
          paymentId: payment.id,
          reconciliationStatus: { in: ['DISCREPANCY', 'ESCALATED'] },
        },
      });
      assert.equal(stillOpen, 0);
    });

    await test('reconciliation detects duplicate provider charges', async () => {
      fresh();
      const ride = await makeRide(customerA.profileId, { estimatedFare: 20 });
      const created = await call('POST', '/payments', customerA.token, { rideId: ride.id });
      expectStatus(created, 201);
      const payment = created.body.data.payment;
      const paymentRow = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
      mockPaymentGateway.setProviderPayment(payment.paymentReference, {
        status: 'SUCCEEDED',
        providerStatus: 'SUCCEEDED',
        amount: '20.00',
        capturedAmount: '20.00',
        currency: 'EUR',
        providerTransactionId: paymentRow.transactionRef,
        transactions: [
          {
            providerReference: paymentRow.transactionRef ?? `txn-a-${RUN}`,
            operationType: 'INITIATE',
            status: 'SUCCEEDED',
            providerStatus: 'SUCCEEDED',
            amount: '20.00',
            currency: 'EUR',
          },
          {
            providerReference: `txn-b-${RUN}`,
            operationType: 'INITIATE',
            status: 'SUCCEEDED',
            providerStatus: 'SUCCEEDED',
            amount: '20.00',
            currency: 'EUR',
          },
        ],
      });
      const outcome = await PaymentReconciliationService.reconcilePayment(payment.id, {
        trigger: 'TEST',
      });
      assert.ok(outcome.discrepancies.includes('DUPLICATE_CHARGE'));
      const discrepancy = await prisma.paymentReconciliationRecord.findFirst({
        where: { paymentId: payment.id, discrepancyType: 'DUPLICATE_CHARGE' },
      });
      assert.ok(discrepancy);
    });

    await test('expired payment session is expired after provider check', async () => {
      fresh();
      const { payment } = await makeActionablePayment(customerA);
      await prisma.paymentAttempt.updateMany({
        where: { paymentId: payment.id },
        data: { expiresAt: new Date(Date.now() - 60_000) },
      });
      mockPaymentGateway.setProviderPayment(payment.paymentReference, {
        status: 'REQUIRES_ACTION',
        providerStatus: 'REQUIRES_ACTION',
        amount: '20.00',
        currency: 'EUR',
      });
      const result = await runPaymentMaintenance({ now: new Date(), limit: 500 });
      assert.ok(result.sessionsExpired >= 1);
      const stored = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
      assert.equal(stored.status, 'EXPIRED');
      const history = await prisma.paymentStatusHistory.findFirst({
        where: { paymentId: payment.id, reasonCode: 'SESSION_EXPIRED' },
      });
      assert.ok(history);
    });

    await test('session expiration with provider success applies success instead of expiry', async () => {
      fresh();
      const { payment } = await makeActionablePayment(customerA);
      await prisma.paymentAttempt.updateMany({
        where: { paymentId: payment.id },
        data: { expiresAt: new Date(Date.now() - 60_000) },
      });
      mockPaymentGateway.setProviderPayment(payment.paymentReference, {
        status: 'SUCCEEDED',
        providerStatus: 'SUCCEEDED',
        amount: '20.00',
        capturedAmount: '20.00',
        currency: 'EUR',
      });
      await runPaymentMaintenance({ now: new Date(), limit: 500 });
      const stored = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
      assert.equal(stored.status, 'SUCCEEDED');
    });

    await test('retry exhaustion stops automatic retry', async () => {
      fresh();
      const ride = await makeRide(customerA.profileId);
      mockPaymentGateway.queueResponse('createPayment', {
        ok: false,
        error: { code: 'PROVIDER_UNAVAILABLE', message: 'Down', retryable: true },
      });
      const created = await call('POST', '/payments', customerA.token, { rideId: ride.id });
      expectStatus(created, 201);
      const payment = created.body.data.payment;
      const paymentRow = await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
      void paymentRow;
      const attempt = await prisma.paymentAttempt.findFirstOrThrow({
        where: { paymentId: payment.id },
      });
      await prisma.paymentAttempt.update({
        where: { id: attempt.id },
        data: { retryCount: config.payment.maxRetries },
      });
      const result = await runPaymentMaintenance({
        now: new Date(Date.now() + 120_000),
        limit: 500,
      });
      assert.equal(result.retriesAttempted, 0);
      const after = await prisma.paymentAttempt.findUniqueOrThrow({ where: { id: attempt.id } });
      assert.equal(after.status, 'FAILED');
      assert.equal(after.retryCount, config.payment.maxRetries);
    });

    await test('outbox events use ADR-004 lowercase dotted names', async () => {
      fresh();
      const ride = await makeRide(customerA.profileId);
      const created = await call('POST', '/payments', customerA.token, { rideId: ride.id });
      expectStatus(created, 201);
      const payment = created.body.data.payment;
      const events = await prisma.outboxEvent.findMany({
        where: { aggregateType: 'PAYMENT', aggregateId: payment.id },
      });
      assert.ok(events.length >= 2);
      for (const event of events) {
        assert.match(event.eventName, /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/);
      }
      assert.ok(events.some((event) => event.eventName === 'payment.initiated'));
      assert.ok(events.some((event) => event.eventName === 'payment.succeeded'));
    });

    // ------------------------------------------------------------------ G. Security / RBAC / ownership
    await test('customer cannot access or operate another customer payment', async () => {
      fresh();
      const ride = await makeRide(customerA.profileId, { estimatedFare: 20 });
      const created = await call('POST', '/payments', customerA.token, { rideId: ride.id });
      expectStatus(created, 201);
      const payment = created.body.data.payment;
      const detail = await call('GET', `/payments/${payment.id}`, customerB.token);
      expectStatus(detail, 404);
      expectCode(detail, 'PAYMENT_NOT_FOUND');
      const status = await call('GET', `/payments/${payment.id}/status`, customerB.token);
      expectStatus(status, 404);
      const confirm = await call('POST', `/payments/${payment.id}/confirm`, customerB.token);
      expectStatus(confirm, 404);
      const retry = await call('POST', `/payments/${payment.id}/retry`, customerB.token, {});
      expectStatus(retry, 404);
      const history = await call('GET', `/payments/${payment.id}/history`, customerA.token);
      expectStatus(history, 404);
    });

    await test('driver sees scoped payment summary for own ride only', async () => {
      fresh();
      const ownRide = await makeRide(customerA.profileId, { driverProfileId: driver1.profileId });
      const otherRide = await makeRide(customerA.profileId, { driverProfileId: driver2.profileId });
      const ownCreated = await call('POST', '/payments', customerA.token, {
        rideId: ownRide.id,
      });
      const otherCreated = await call('POST', '/payments', customerA.token, {
        rideId: otherRide.id,
      });
      expectStatus(ownCreated, 201);
      expectStatus(otherCreated, 201);
      const own = await call(
        'GET',
        `/payments/${ownCreated.body.data.payment.id}/status`,
        driver1.token,
      );
      expectStatus(own, 200);
      assert.equal(own.body.data.payment.status, 'SUCCEEDED');
      assert.equal(own.body.data.payment.customerId, undefined);
      assert.equal(own.body.data.payment.session, undefined);
      assert.equal(own.body.data.payment.attempts, undefined);
      assert.equal(own.body.data.payment.transactions, undefined);
      assert.equal(own.body.data.payment.paymentMethodId, undefined);
      const cross = await call(
        'GET',
        `/payments/${otherCreated.body.data.payment.id}/status`,
        driver1.token,
      );
      expectStatus(cross, 403);
      expectCode(cross, 'PAYMENT_ACCESS_DENIED');
      const createAttempt = await call('POST', '/payments', driver1.token, {
        rideId: ownRide.id,
      });
      expectStatus(createAttempt, 403);
    });

    await test('operator and fleet manager scope and permission enforcement', async () => {
      fresh();
      const ride = await makeRide(customerA.profileId, { operatorId: operator1.id });
      const created = await call('POST', '/payments', customerA.token, { rideId: ride.id });
      expectStatus(created, 201);
      const payment = created.body.data.payment;
      const operatorView = await call('GET', `/payments/${payment.id}/status`, operator1.token);
      expectStatus(operatorView, 200);
      assert.equal(operatorView.body.data.payment.customerId, undefined);
      const otherOperator = await call('GET', `/payments/${payment.id}/status`, operator2.token);
      expectStatus(otherOperator, 403);
      expectCode(otherOperator, 'PAYMENT_ACCESS_DENIED');
      const fleetNoPerm = await call(
        'GET',
        `/payments/${payment.id}/status`,
        fleet1.token,
        undefined,
        {
          'x-operator-id': operator1.id,
        },
      );
      expectStatus(fleetNoPerm, 403);
      await prisma.operatorMember.update({
        where: { id: fleet1.memberId },
        data: { permissions: ['DRIVER_VIEW'] },
      });
      const fleetView = await call(
        'GET',
        `/payments/${payment.id}/status`,
        fleet1.token,
        undefined,
        {
          'x-operator-id': operator1.id,
        },
      );
      expectStatus(fleetView, 200);
      const fleetCross = await call(
        'GET',
        `/payments/${payment.id}/status`,
        fleet1.token,
        undefined,
        {
          'x-operator-id': operator2.id,
        },
      );
      expectStatus(fleetCross, 403);
    });

    await test('admin without permission cannot view payments or initiate refunds', async () => {
      fresh();
      const ride = await makeRide(customerA.profileId, { estimatedFare: 20 });
      const created = await call('POST', '/payments', customerA.token, { rideId: ride.id });
      expectStatus(created, 201);
      const payment = created.body.data.payment;
      const list = await call('GET', '/admin/payments', adminNoPerm.token);
      expectStatus(list, 403);
      const detail = await call('GET', `/admin/payments/${payment.id}`, adminNoPerm.token);
      expectStatus(detail, 403);
      const refund = await adminCreateRefund(
        payment.id,
        { reason: 'Unauthorized refund', amount: '5.00' },
        {},
        adminNoPerm.token,
      );
      expectStatus(refund, 403);
    });

    await test('admin refund validation requires a valid reason', async () => {
      fresh();
      const ride = await makeRide(customerA.profileId, { estimatedFare: 20 });
      const created = await call('POST', '/payments', customerA.token, { rideId: ride.id });
      expectStatus(created, 201);
      const payment = created.body.data.payment;
      const missing = await adminCreateRefund(payment.id, { amount: '5.00' });
      expectStatus(missing, 422);
      const tooShort = await adminCreateRefund(payment.id, { amount: '5.00', reason: 'x' });
      expectStatus(tooShort, 422);
      const personal = await adminCreateRefund(payment.id, {
        amount: '5.00',
        reason: 'refund to test@example.com',
      });
      expectStatus(personal, 400);
    });

    await test('admin payment, history and reconciliation endpoints work', async () => {
      fresh();
      const ride = await makeRide(customerA.profileId, { estimatedFare: 20 });
      const created = await call('POST', '/payments', customerA.token, { rideId: ride.id });
      expectStatus(created, 201);
      const payment = created.body.data.payment;
      const list = await call(
        'GET',
        `/admin/payments?paymentReference=${encodeURIComponent(payment.paymentReference)}`,
        admin.token,
      );
      expectStatus(list, 200);
      assert.ok(list.body.data.payments.some((row: any) => row.id === payment.id));
      const detail = await call('GET', `/admin/payments/${payment.id}`, admin.token);
      expectStatus(detail, 200);
      assert.equal(detail.body.data.payment.id, payment.id);
      const history = await call('GET', `/admin/payments/${payment.id}/history`, admin.token);
      expectStatus(history, 200);
      assert.ok(Array.isArray(history.body.data.history));
      assert.ok(history.body.data.history.length >= 3);
      const reconciliation = await call(
        'GET',
        '/admin/payments/reconciliation?limit=50',
        admin.token,
      );
      expectStatus(reconciliation, 200);
      assert.ok(Array.isArray(reconciliation.body.data.records));
      const discrepancies = await call(
        'GET',
        '/admin/payments/discrepancies?limit=50',
        admin.token,
      );
      expectStatus(discrepancies, 200);
      assert.ok(Array.isArray(discrepancies.body.data.discrepancies));
    });

    await test('payment history exposes no saved token or raw card data', async () => {
      fresh();
      const method = await registerMethod(customerA, `tok-${RUN}-detail`);
      expectStatus(method, 201);
      const ride = await makeRide(customerA.profileId);
      const created = await call('POST', '/payments', customerA.token, {
        rideId: ride.id,
        paymentMethodId: method.body.data.paymentMethod.id,
      });
      expectStatus(created, 201);
      const payment = created.body.data.payment;
      const detail = await call('GET', `/payments/${payment.id}`, customerA.token);
      expectStatus(detail, 200);
      assert.equal(detail.text.includes(`tok-${RUN}-detail`), false);
      const methods = await call('GET', '/payment-methods', customerA.token);
      expectStatus(methods, 200);
      assert.equal(methods.text.includes(`tok-${RUN}-detail`), false);
    });

    await test('observability snapshot records payment counter metrics', async () => {
      const snapshot = PaymentMetrics.snapshot();
      const counters = snapshot.counters as Record<string, number>;
      assert.ok(Object.keys(counters).length > 0);
      assert.ok((counters.attempts ?? 0) > 0);
      assert.ok((counters.gatewayRequests ?? 0) > 0);
      assert.ok(counters.paymentsCreated === undefined || counters.paymentsCreated >= 0);
    });

    await test('payment validation rejects invalid idempotency and empty confirm body fields', async () => {
      fresh();
      const ride = await makeRide(customerA.profileId);
      const badAmount = await call('POST', '/payments', customerA.token, {
        rideId: ride.id,
        amount: '-5',
      });
      expectStatus(badAmount, 422);
      const created = await call('POST', '/payments', customerA.token, { rideId: ride.id });
      expectStatus(created, 201);
      const confirm = await call(
        'POST',
        `/payments/${created.body.data.payment.id}/confirm`,
        customerA.token,
        { success: true },
      );
      expectStatus(confirm, 422);
    });

    console.log(`\n${passed} Part 17 checks passed`);
  } finally {
    try {
      const payments = await prisma.payment.findMany({
        where: {
          OR: [{ rideId: { in: rideIds } }, { customerId: { in: customerProfileIds } }],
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
      if (paymentMethodIds.length > 0) {
        await prisma.paymentMethod
          .deleteMany({ where: { id: { in: paymentMethodIds } } })
          .catch(() => undefined);
      }
      await prisma.paymentMethod
        .deleteMany({ where: { providerMethodId: { contains: RUN } } })
        .catch(() => undefined);
      await prisma.auditLog
        .deleteMany({
          where: { action: 'PAYMENT_METHOD_REMOVED', actorId: { in: customerUserIds } },
        })
        .catch(() => undefined);
      if (rideIds.length > 0) {
        await prisma.rideFare
          .deleteMany({ where: { rideId: { in: rideIds } } })
          .catch(() => undefined);
        await prisma.ride.deleteMany({ where: { id: { in: rideIds } } }).catch(() => undefined);
      }
      if (pricingConfigId) {
        await prisma.pricingConfig
          .deleteMany({ where: { id: pricingConfigId } })
          .catch(() => undefined);
      }
      for (const id of customerProfileIds) {
        await prisma.customerProfile.deleteMany({ where: { id } }).catch(() => undefined);
      }
      for (const id of driverProfileIds) {
        await prisma.driverProfile.deleteMany({ where: { id } }).catch(() => undefined);
      }
      for (const id of fleetMemberIds) {
        await prisma.operatorMember.deleteMany({ where: { id } }).catch(() => undefined);
      }
      for (const id of operatorIds) {
        await prisma.tvdeOperator.deleteMany({ where: { id } }).catch(() => undefined);
      }
      for (const id of [
        ...customerUserIds,
        ...driverUserIds,
        ...operatorUserIds,
        ...fleetUserIds,
      ]) {
        await prisma.user.deleteMany({ where: { id } }).catch(() => undefined);
      }
    } catch (cleanupError) {
      console.warn('Part 17 cleanup warning:', cleanupError);
    }
    server.close();
    await prisma.$disconnect();
    redis.disconnect();
  }
}

async function makeCustomerlessAdmin(
  label: string,
  codes: string[],
): Promise<{ user: User; token: string }> {
  const user = await makeUser('ADMIN', label);
  if (codes.length > 0) await grantAdminPermissions(user.id, codes);
  return { user, token: await tokenFor(user) };
}

run()
  .then(() => {
    process.exit(0);
  })
  .catch((err: unknown) => {
    console.error('\nPart 17 payment test failed:', err);
    process.exit(1);
  });
