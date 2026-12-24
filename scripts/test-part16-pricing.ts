/**
 * Part 16 — Fare Calculation & Pricing regression suite.
 *
 * Covers pricing foundation (16A), configuration management/activation (16B), estimates and quotes
 * (16C), final fare resolution and snapshots (16D), fare adjustments (16E), financial event
 * integration (16F) and reliability/monitoring jobs (16G).
 *
 * Needs a LOCAL throwaway PostgreSQL database and local Redis (see scripts/helpers/local-only-env).
 * Run with: npm run test:part16
 */
import './helpers/isolated-redis-db';
import './helpers/without-step-up';
import './helpers/local-only-env';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import jwt from 'jsonwebtoken';
import type { AddressInfo } from 'node:net';
import type { User as UserRow, UserRole } from '@prisma/client';
import { grantAdminPermissions } from './helpers/admin-permissions';
import { purgeCancellations } from './helpers/purge-cancellations';

/** A user row as the app's Prisma client returns it: `fid` is omitted unless selected. */
type User = Omit<UserRow, 'fid'>;

/* eslint-disable @typescript-eslint/no-require-imports -- the app must load after the test env */
const { createApp } = require('../src/app') as typeof import('../src/app');
const prisma = (require('../src/config/db') as typeof import('../src/config/db')).default;
const { config } = require('../src/config') as typeof import('../src/config');
const { redis } = require('../src/utils/redis') as typeof import('../src/utils/redis');
const { calculateFare } =
  require('../src/modules/pricing/pricing.calculator') as typeof import('../src/modules/pricing/pricing.calculator');
const { PricingFinalFareService } =
  require('../src/modules/pricing/pricing.final.service') as typeof import('../src/modules/pricing/pricing.final.service');
const { LocationTripDataService } =
  require('../src/modules/location/location.trip-data.service') as typeof import('../src/modules/location/location.trip-data.service');
const { runPricingMaintenance } =
  require('../src/modules/pricing/pricing.maintenance.service') as typeof import('../src/modules/pricing/pricing.maintenance.service');
const { ConfigProvider } =
  require('../src/modules/settings/config.provider') as typeof import('../src/modules/settings/config.provider');

const DAY = 86_400_000;
const FUTURE = new Date(Date.now() + 2 * DAY);
const AIRPORT = { lat: 38.7742, lng: -9.1342 };
const ORIENTE = { lat: 38.7678, lng: -9.099 };
const ROUTE = {
  pickupLat: AIRPORT.lat,
  pickupLng: AIRPORT.lng,
  dropoffLat: ORIENTE.lat,
  dropoffLng: ORIENTE.lng,
};

const RUN = crypto.randomBytes(4).toString('hex');
const CONFIG_NAME = `part16-${RUN}`;
let passed = 0;
let base = '';
const rideIds: string[] = [];
const customerUserIds: string[] = [];
const driverUserIds: string[] = [];
const adminUserIds: string[] = [];
const operatorUserIds: string[] = [];
const quoteIds: string[] = [];
const configIds: string[] = [];

const step = (name: string): void => {
  passed += 1;
  console.log(`✓ ${name}`);
};
const test = async (name: string, body: () => Promise<void>): Promise<void> => {
  await body();
  step(name);
};
const expectStatus = (
  result: { status: number; body: any; text?: string },
  status: number,
): void => {
  assert.equal(
    result.status,
    status,
    `HTTP ${result.status}: ${result.text ?? JSON.stringify(result.body)}`,
  );
};
const expectCode = (result: { body: any }, code: string): void => {
  assert.equal(result.body.code, code, JSON.stringify(result.body));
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
    { algorithm: 'HS256', expiresIn: 600 },
  );
};

const makeUser = async (role: UserRole, label: string): Promise<User> => {
  const user = await prisma.user.create({
    data: {
      email: `part16.${RUN}.${label}@deligo.test`,
      phone: `+3519${crypto.randomInt(10_000_000, 99_999_999)}`,
      firstName: 'Part16',
      lastName: label,
      role,
      status: 'ACTIVE',
      isEmailVerified: true,
      referralCode: `P16${crypto.randomBytes(5).toString('hex')}`.toUpperCase(),
    },
  });
  if (role === 'ADMIN' || role === 'SUPER_ADMIN') adminUserIds.push(user.id);
  if (role === 'DRIVER') driverUserIds.push(user.id);
  if (role === 'TVDE_OPERATOR' || role === 'FLEET_MANAGER') operatorUserIds.push(user.id);
  return user;
};

const makeCustomer = async (label: string) => {
  const user = await makeUser('CUSTOMER', label);
  const profile = await prisma.customerProfile.create({
    data: { userId: user.id, accountStatus: 'ACTIVE' },
  });
  customerUserIds.push(user.id);
  return { user, profile, token: await tokenFor(user) };
};

const makeDriver = async (label: string) => {
  const user = await makeUser('DRIVER', label);
  const profile = await prisma.driverProfile.create({
    data: { userId: user.id, kycStatus: 'APPROVED', isAvailable: true },
  });
  return { user, profile, token: await tokenFor(user) };
};

interface ApiResult {
  status: number;
  body: any;
  text: string;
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
      'content-type': 'application/json',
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
  return { status: response.status, body: parsed, text };
};

const approveApproval = async (
  checkerToken: string,
  approval: { approvalId: string; payloadHash: string },
) => {
  return call('POST', `/admin/approvals/${approval.approvalId}/approve`, checkerToken, {
    expectedPayloadHash: approval.payloadHash,
    note: 'Approved in Part 16 test',
  });
};

const createConfigBody = (overrides: Record<string, unknown> = {}) => ({
  name: CONFIG_NAME,
  vehicleCategory: 'PickupTruck',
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
  taxPolicy: {
    mode: 'EXCLUSIVE',
    rate: 0.1,
    label: 'TEST_TAX',
    taxableComponents: ['ALL'],
  },
  effectiveFrom: new Date().toISOString(),
  additionalCharges: [
    {
      chargeType: 'AIRPORT_SURCHARGE',
      description: 'Airport test surcharge',
      amount: 1.25,
      calculationMethod: 'FLAT',
      applicability: { vehicleTypes: ['PickupTruck'] },
      evidenceRequired: false,
    },
  ],
  reason: 'Part 16 test configuration',
  ...overrides,
});

const createAndActivateConfig = async (
  makerToken: string,
  checkerToken: string,
  overrides: Record<string, unknown> = {},
) => {
  const created = await call(
    'POST',
    '/admin/pricing/configs',
    makerToken,
    createConfigBody(overrides),
  );
  expectStatus(created, 201);
  const configId = created.body.data.config.id as string;
  configIds.push(configId);
  const activated = await call('POST', `/admin/pricing/configs/${configId}/activate`, makerToken, {
    reason: 'Activate test config',
  });
  expectStatus(activated, 202);
  const approval = activated.body.data.approval as { approvalId: string; payloadHash: string };
  const approved = await approveApproval(checkerToken, approval);
  expectStatus(approved, 200);
  return { configId, created: created.body.data.config };
};

const createCompletedRide = async (params: {
  customerProfileId: string;
  quoteId?: string | null;
  vehicleType?: 'PickupTruck' | 'Sedan';
  operatorId?: string | null;
  driverProfileId?: string | null;
  startedAt: Date;
  completedAt: Date;
  arrivedAt?: Date | null;
  promoCodeId?: string | null;
  estimatedDistance?: number | null;
  estimatedDuration?: number | null;
  zoneSurcharges?: unknown;
}) => {
  const ride = await prisma.ride.create({
    data: {
      rideReference: `RIDE-P16-${RUN}-${crypto.randomBytes(4).toString('hex')}`.toUpperCase(),
      customerId: params.customerProfileId,
      driverProfileId: params.driverProfileId ?? null,
      operatorId: params.operatorId ?? null,
      vehicleType: params.vehicleType ?? 'PickupTruck',
      vehicleClass: params.vehicleType === 'Sedan' ? 'COMFORT' : 'ECONOMY',
      pickupAddress: 'Aeroporto de Lisboa',
      pickupLatitude: AIRPORT.lat,
      pickupLongitude: AIRPORT.lng,
      dropoffAddress: 'Gare do Oriente',
      dropoffLatitude: ORIENTE.lat,
      dropoffLongitude: ORIENTE.lng,
      estimatedFare: 10,
      estimatedDistance: params.estimatedDistance ?? null,
      estimatedDuration: params.estimatedDuration ?? null,
      currency: 'EUR',
      status: 'COMPLETED',
      startedAt: params.startedAt,
      arrivedAt: params.arrivedAt ?? null,
      completedAt: params.completedAt,
      fareQuoteId: params.quoteId ?? null,
      promoCodeId: params.promoCodeId ?? null,
      zoneSurcharges: (params.zoneSurcharges as object) ?? [],
    },
  });
  rideIds.push(ride.id);
  return ride;
};

const seedVerifiedHistory = async (ride: {
  id: string;
  driverProfileId: string | null;
  startedAt: Date | null;
  completedAt: Date | null;
}) => {
  assert.ok(ride.driverProfileId && ride.startedAt && ride.completedAt);
  const points = 71;
  const totalMs = ride.completedAt.getTime() - ride.startedAt.getTime();
  for (let i = 0; i < points; i += 1) {
    const fraction = i / (points - 1);
    const recordedAt = new Date(ride.startedAt.getTime() + Math.round(totalMs * fraction));
    await prisma.driverLocationHistory.create({
      data: {
        driverProfileId: ride.driverProfileId,
        rideId: ride.id,
        latitude: AIRPORT.lat + (ORIENTE.lat - AIRPORT.lat) * fraction,
        longitude: AIRPORT.lng + (ORIENTE.lng - AIRPORT.lng) * fraction,
        accuracy: 10,
        recordedAt,
        receivedAt: recordedAt,
        sequence: i + 1,
        source: 'GPS',
        dedupeKey: `part16:${ride.id}:${i}`,
      },
    });
  }
};

async function run(): Promise<void> {
  const server = http.createServer(createApp());
  await new Promise<void>((resolve) => server.listen(0, resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const maker = await makeUser('ADMIN', 'maker');
  const checker = await makeUser('ADMIN', 'checker');
  const adminCodes = [
    'admin:pricing-config:view',
    'admin:pricing-config:manage',
    'admin:pricing-config:approve',
    'admin:fare-adjustment:create',
    'admin:ride:view',
  ];
  await grantAdminPermissions(maker.id, adminCodes);
  await grantAdminPermissions(checker.id, adminCodes);
  const makerToken = await tokenFor(maker);
  const checkerToken = await tokenFor(checker);

  const customerA = await makeCustomer('customerA');
  const customerB = await makeCustomer('customerB');
  const driver = await makeDriver('driver');
  const driver2 = await makeDriver('driver2');

  const operatorUser = await makeUser('TVDE_OPERATOR', 'operator');
  const operator = await prisma.tvdeOperator.create({
    data: {
      userId: operatorUser.id,
      tradingName: `Part16 Operator ${RUN}`,
      imtLicenceNumber: `P16-IMT-${RUN}`,
      licenceIssuedAt: new Date('2020-01-01T00:00:00Z'),
      licenceExpiresAt: FUTURE,
      status: 'APPROVED',
    },
  });
  const operatorToken = await tokenFor(operatorUser);
  const fleetUser = await makeUser('FLEET_MANAGER', 'fleet');
  await prisma.operatorMember.create({
    data: {
      userId: fleetUser.id,
      tvdeOperatorId: operator.id,
      status: 'ACTIVE',
      permissions: ['DRIVER_VIEW'],
      activatedAt: new Date(),
    },
  });
  const fleetToken = await tokenFor(fleetUser);

  try {
    /* ------------------------------------------------------------- 16A foundation */
    await test('16A additional charges honour their configured calculation method', async () => {
      const { configAdditionalChargeLines } =
        require('../src/modules/pricing/pricing.additional-charge.service') as typeof import('../src/modules/pricing/pricing.additional-charge.service');
      const lines = configAdditionalChargeLines(
        {
          id: 'cfg-test',
          currency: 'EUR',
          additionalCharges: [
            {
              id: 'charge-stop',
              chargeType: 'ADDITIONAL_STOP',
              description: 'Stop fee',
              amount: '2.50',
              calculationMethod: 'PER_STOP',
              applicability: null,
              currency: 'EUR',
              taxTreatment: null,
            },
            {
              id: 'charge-km',
              chargeType: 'AIRPORT_SURCHARGE',
              description: 'Per-km charge',
              amount: '0.10',
              calculationMethod: 'PER_KM',
              applicability: null,
              currency: 'EUR',
              taxTreatment: null,
            },
          ],
        },
        { vehicleType: 'Sedan', zoneIds: [], stops: 2, distanceKm: 10, durationMinutes: 20 },
      );
      assert.equal(lines.length, 2);
      assert.equal(lines[0].amount, 5);
      assert.equal(lines[0].inputQuantity, 2);
      assert.equal(lines[0].appliedRate, 2.5);
      assert.equal(lines[1].amount, 1);
      assert.equal(lines[1].inputQuantity, 10);
    });

    await test('16A/16G pure calculator is deterministic, applies minimum fare, waiting, discount and tax in order', async () => {
      const fakeConfig = {
        id: 'cfg-test',
        name: 'unit',
        version: 1,
        serviceType: null,
        vehicleCategory: null,
        serviceAreaId: null,
        baseFare: '2.00',
        pricePerKm: '1.00',
        pricePerMinute: '0.50',
        minimumFare: '5.00',
        waitingChargePerMinute: '0.20',
        freeWaitingMinutes: 3,
        bookingFee: '0.50',
        surgeMultiplier: '1.00',
        surgeEnabled: false,
        surgeEligibleComponents: [],
        currency: 'EUR',
        taxPolicy: { mode: 'EXCLUSIVE', rate: '0.10', taxableComponents: ['ALL'] },
        effectiveFrom: new Date('2026-01-01T00:00:00Z'),
        effectiveUntil: null,
        additionalCharges: [],
      };
      const input = {
        config: fakeConfig,
        vehicleType: 'Sedan',
        vehicleClass: 'COMFORT',
        distanceKm: 1,
        durationMinutes: 2,
        waitingMinutes: 8,
        now: new Date('2026-01-01T00:00:00.000Z'),
      };
      const first = calculateFare(input);
      const second = calculateFare(input);
      assert.deepEqual(first, second);
      assert.equal(first.baseFare, 2);
      assert.equal(first.distanceFare, 1);
      assert.equal(first.timeFare, 1);
      assert.equal(first.minimumFareApplied, true);
      assert.equal(first.minimumFareAdjustment, 1);
      assert.equal(first.subtotal, 5);
      assert.equal(first.billableWaitingMinutes, 5);
      assert.equal(first.waitingCharge, 1);
      assert.equal(first.serviceFee, 0.5);
      assert.equal(first.surgeAmount, 0);
      // pre-discount = 5 (minimum-adjusted core) + 1 waiting + 0.5 booking = 6.50
      assert.equal(first.preDiscountSubtotal, 6.5);
      // tax 10% on all pre-discount addition components = 0.65; final = 7.15
      assert.equal(first.taxAmount, 0.65);
      assert.equal(first.grandTotal, 7.15);
      const componentSum = (first.components ?? []).reduce(
        (sum, component) =>
          sum + (component.direction === 'DEDUCTION' ? -component.amount : component.amount),
        0,
      );
      assert.equal(Math.round(componentSum * 100) / 100, first.grandTotal);

      const discounted = calculateFare({
        ...input,
        promo: {
          code: 'TEST20',
          discountType: 'PERCENTAGE',
          discountValue: 20,
          maxDiscountCap: 5,
          minRideValue: 0,
        },
      });
      assert.equal(discounted.discountAmount, 1.3);
      // tax computed before discount (taxableAmount 6.50 -> 0.65); final 6.50 - 1.30 + 0.65
      assert.equal(discounted.grandTotal, 5.85);
    });

    /* ------------------------------------------------------------- 16B configuration */
    const active = await createAndActivateConfig(makerToken, checkerToken);
    const configId = active.configId;

    await test('16B creates DRAFT, updates DRAFT only and preserves version history', async () => {
      const fetched = await call('GET', `/admin/pricing/configs/${configId}`, makerToken);
      expectStatus(fetched, 200);
      assert.equal(fetched.body.data.config.status, 'ACTIVE');
      assert.equal(Number(fetched.body.data.config.baseFare), 2);
      const updated = await call('PATCH', `/admin/pricing/configs/${configId}`, makerToken, {
        reason: 'Cannot edit an active configuration',
        baseFare: 3,
      });
      expectStatus(updated, 409);
      expectCode(updated, 'PRICING_CONFIG_NOT_EDITABLE');

      const draft = await call('POST', '/admin/pricing/configs', makerToken, {
        ...createConfigBody({
          name: `${CONFIG_NAME}-draft`,
          vehicleCategory: 'Motorcycle',
          baseFare: 1.5,
          effectiveFrom: FUTURE.toISOString(),
        }),
      });
      expectStatus(draft, 201);
      const draftId = draft.body.data.config.id as string;
      configIds.push(draftId);
      assert.equal(draft.body.data.config.status, 'DRAFT');
      const patched = await call('PATCH', `/admin/pricing/configs/${draftId}`, makerToken, {
        baseFare: 1.75,
        reason: 'Draft rate adjustment',
      });
      expectStatus(patched, 200);
      assert.equal(Number(patched.body.data.config.baseFare), 1.75);
      await prisma.pricingConfig.update({ where: { id: draftId }, data: { status: 'ARCHIVED' } });
    });

    await test('16B maker-checker activation, audit trail and history work and reject unauthorized callers', async () => {
      const history = await call(
        'GET',
        `/admin/pricing/history?pricingConfigId=${configId}`,
        makerToken,
      );
      expectStatus(history, 200);
      const actions = (history.body.data.history as Array<{ action: string }>).map(
        (row) => row.action,
      );
      assert.ok(actions.includes('ACTIVATED'));
      const audits = await prisma.adminAuditLog.findMany({
        where: { module: 'pricing', resourceType: 'PRICING_CONFIG', resourceId: configId },
      });
      assert.ok(audits.some((row) => row.eventType === 'pricing.config.activated'));
      const forbidden = await call('GET', '/admin/pricing/configs', customerA.token);
      expectStatus(forbidden, 403);
    });

    await test('16B validation rejects invalid config values and duplicate activation requests', async () => {
      const invalid = await call('POST', '/admin/pricing/configs', makerToken, {
        ...createConfigBody({ name: `${CONFIG_NAME}-invalid`, baseFare: -1 }),
      });
      expectStatus(invalid, 422);
      const tooHighSurge = await call('POST', '/admin/pricing/configs', makerToken, {
        ...createConfigBody({
          name: `${CONFIG_NAME}-surge`,
          vehicleCategory: 'SUV',
          surgeEnabled: true,
          surgeEligibleComponents: ['BASE_FARE'],
          surgeMultiplier: 5,
        }),
      });
      expectStatus(tooHighSurge, 400);
      expectCode(tooHighSurge, 'PRICING_CONFIG_INVALID');
      const alreadyActive = await call(
        'POST',
        `/admin/pricing/configs/${configId}/activate`,
        makerToken,
        { reason: 'Activate again' },
      );
      expectStatus(alreadyActive, 409);
      expectCode(alreadyActive, 'PRICING_CONFIG_ALREADY_ACTIVE');
    });

    /* ------------------------------------------------------------- 16C estimate/quote */
    const estimate = await call('POST', '/pricing/estimate', customerA.token, {
      ...ROUTE,
      pickupAddress: 'Aeroporto de Lisboa',
      dropoffAddress: 'Gare do Oriente',
      vehicleType: 'PickupTruck',
    });
    expectStatus(estimate, 201);
    const quote = estimate.body.data.quotes[0];
    quoteIds.push(quote.id);

    await test('16C estimate persists FareQuote with Customer.id ownership, snapshot, breakdown and event', async () => {
      assert.equal(quote.customerId, customerA.profile.id);
      assert.equal(quote.pricingConfigId, configId);
      assert.equal(quote.pricingConfigVersion, 1);
      assert.equal(quote.status, 'ACTIVE');
      assert.ok(quote.estimatedFare > 0);
      assert.equal(quote.currency, 'EUR');
      assert.equal(quote.fareBreakdown.pricingConfigId, configId);
      assert.ok(Array.isArray(quote.fareBreakdown.components));
      assert.equal(quote.fareBreakdown.baseFare, 2);
      assert.ok(quote.fareBreakdown.zoneSurcharges.length >= 0);
      const stored = await prisma.fareQuote.findUniqueOrThrow({ where: { id: quote.id } });
      assert.equal(stored.customerId, customerA.profile.id);
      assert.ok(stored.pricingSnapshot);
      const outbox = await prisma.outboxEvent.findFirst({
        where: { eventName: 'fare.quote.created', aggregateId: quote.id },
      });
      assert.ok(outbox, 'fare.quote.created outbox event exists');
      assert.equal((outbox.payload as Record<string, unknown>).quoteId, quote.id);
      // Determinism: same estimate input produces same estimate amount.
      const repeat = await call('POST', '/pricing/estimate', customerA.token, {
        ...ROUTE,
        vehicleType: 'PickupTruck',
      });
      expectStatus(repeat, 201);
      assert.equal(repeat.body.data.quotes[0].estimatedFare, quote.estimatedFare);
      quoteIds.push(repeat.body.data.quotes[0].id);
    });

    await test('16C quote ownership, retrieval and acceptance are enforced', async () => {
      const own = await call('GET', `/pricing/quotes/${quote.id}`, customerA.token);
      expectStatus(own, 200);
      assert.equal(own.body.data.quote.id, quote.id);
      const other = await call('GET', `/pricing/quotes/${quote.id}`, customerB.token);
      expectStatus(other, 404);
      const accepted = await call('POST', `/pricing/quotes/${quote.id}/accept`, customerA.token);
      expectStatus(accepted, 200);
      assert.equal(accepted.body.data.quote.status, 'ACCEPTED');
      const acceptedAgain = await call(
        'POST',
        `/pricing/quotes/${quote.id}/accept`,
        customerA.token,
      );
      expectStatus(acceptedAgain, 200);
      const otherAccept = await call('POST', `/pricing/quotes/${quote.id}/accept`, customerB.token);
      expectStatus(otherAccept, 404);
    });

    await test('16C expired quotes are preserved as EXPIRED and cannot be accepted', async () => {
      const second = await call('POST', '/pricing/estimate', customerA.token, {
        ...ROUTE,
        vehicleType: 'PickupTruck',
      });
      expectStatus(second, 201);
      const expiredQuoteId = second.body.data.quotes[0].id as string;
      quoteIds.push(expiredQuoteId);
      const expiresAt = new Date(second.body.data.quotes[0].expiresAt);
      await runPricingMaintenance({ now: new Date(expiresAt.getTime() + 1000), limit: 10 });
      const retrieved = await call('GET', `/pricing/quotes/${expiredQuoteId}`, customerA.token);
      expectStatus(retrieved, 200);
      assert.equal(retrieved.body.data.quote.status, 'EXPIRED');
      const accept = await call(
        'POST',
        `/pricing/quotes/${expiredQuoteId}/accept`,
        customerA.token,
      );
      expectStatus(accept, 409);
      expectCode(accept, 'FARE_QUOTE_EXPIRED');
    });

    await test('16C Ride creation consumes a quote once and links it to the Ride', async () => {
      const third = await call('POST', '/pricing/estimate', customerA.token, {
        ...ROUTE,
        vehicleType: 'PickupTruck',
      });
      expectStatus(third, 201);
      const q = third.body.data.quotes[0];
      quoteIds.push(q.id);
      const created = await call('POST', '/rides', customerA.token, {
        pickupAddress: 'Aeroporto de Lisboa',
        ...ROUTE,
        dropoffAddress: 'Gare do Oriente',
        vehicleType: 'PickupTruck',
        vehicleCategory: 'ECONOMY',
        passengerCount: 1,
        quoteId: q.id,
      });
      expectStatus(created, 201);
      const ride = created.body.data.ride;
      rideIds.push(ride.id);
      assert.equal(ride.fareQuoteId, q.id);
      const consumed = await prisma.fareQuote.findUniqueOrThrow({ where: { id: q.id } });
      assert.ok(consumed.consumedAt);
      assert.equal(consumed.status, 'ACCEPTED');
      // Cancel the ride so a second consumption attempt is not blocked by active-ride rules.
      const cancel = await call('POST', `/rides/${ride.id}/cancel`, customerA.token, {
        reason: 'test cleanup',
      });
      expectStatus(cancel, 200);
      const reuse = await call('POST', '/rides', customerA.token, {
        pickupAddress: 'Aeroporto de Lisboa',
        ...ROUTE,
        dropoffAddress: 'Gare do Oriente',
        vehicleType: 'PickupTruck',
        passengerCount: 1,
        quoteId: q.id,
      });
      expectStatus(reuse, 409);
      expectCode(reuse, 'FARE_QUOTE_ALREADY_CONSUMED');
    });

    /* ------------------------------------------------- audit fixes: pricing scope is server-side */
    await test('16C service area comes from the pickup point; a client area or service type cannot dodge scoped pricing', async () => {
      const ORIENTE_ROUTE = {
        pickupLat: ORIENTE.lat,
        pickupLng: ORIENTE.lng,
        dropoffLat: AIRPORT.lat,
        dropoffLng: AIRPORT.lng,
      };
      const zone = await prisma.zone.create({
        data: {
          name: `part16-${RUN}-area`,
          type: 'RESTRICTED',
          surchargeAmount: 0,
          isActive: true,
          // [lat, lng] vertices around the Airport pickup point only.
          polygon: [
            [38.78, -9.14],
            [38.78, -9.13],
            [38.77, -9.13],
            [38.77, -9.14],
          ],
        },
      });
      let genericId = '';
      let areaId = '';
      try {
        genericId = (
          await createAndActivateConfig(makerToken, checkerToken, {
            name: `${CONFIG_NAME}-suv-generic`,
            vehicleCategory: 'SUV',
            baseFare: 3,
            additionalCharges: [],
          })
        ).configId;
        areaId = (
          await createAndActivateConfig(makerToken, checkerToken, {
            name: `${CONFIG_NAME}-suv-area`,
            vehicleCategory: 'SUV',
            serviceAreaId: zone.id,
            baseFare: 30,
            additionalCharges: [],
          })
        ).configId;

        // Pickup inside the area, no serviceAreaId sent: the area configuration still applies.
        const inside = await call('POST', '/pricing/estimate', customerA.token, {
          ...ROUTE,
          vehicleType: 'SUV',
        });
        expectStatus(inside, 201);
        quoteIds.push(inside.body.data.quotes[0].id);
        assert.equal(inside.body.data.quotes[0].pricingConfigId, areaId);
        assert.equal(inside.body.data.quotes[0].fareBreakdown.baseFare, 30);

        // Pickup outside the area: the generic configuration applies.
        const outside = await call('POST', '/pricing/estimate', customerA.token, {
          ...ORIENTE_ROUTE,
          vehicleType: 'SUV',
        });
        expectStatus(outside, 201);
        quoteIds.push(outside.body.data.quotes[0].id);
        assert.equal(outside.body.data.quotes[0].pricingConfigId, genericId);

        // Claiming an area the pickup is not in is rejected, not honoured.
        const wrongClaim = await call('POST', '/pricing/estimate', customerA.token, {
          ...ORIENTE_ROUTE,
          vehicleType: 'SUV',
          serviceAreaId: zone.id,
        });
        expectStatus(wrongClaim, 400);
        expectCode(wrongClaim, 'FARE_QUOTE_SERVICE_AREA_MISMATCH');
        const unknownClaim = await call('POST', '/pricing/estimate', customerA.token, {
          ...ROUTE,
          vehicleType: 'SUV',
          serviceAreaId: crypto.randomUUID(),
        });
        expectStatus(unknownClaim, 400);
        expectCode(unknownClaim, 'FARE_QUOTE_SERVICE_AREA_MISMATCH');
        // A correct claim is accepted but changes nothing.
        const rightClaim = await call('POST', '/pricing/estimate', customerA.token, {
          ...ROUTE,
          vehicleType: 'SUV',
          serviceAreaId: zone.id,
        });
        expectStatus(rightClaim, 201);
        quoteIds.push(rightClaim.body.data.quotes[0].id);
        assert.equal(rightClaim.body.data.quotes[0].pricingConfigId, areaId);

        // Unknown service types are rejected instead of silently using the generic configuration.
        const badType = await call('POST', '/pricing/estimate', customerA.token, {
          ...ROUTE,
          vehicleType: 'SUV',
          serviceType: 'NO_SUCH_SERVICE',
        });
        expectStatus(badType, 400);
        expectCode(badType, 'FARE_QUOTE_SERVICE_TYPE_INVALID');

        // Without a vehicle type, every category is still priced with the area applied.
        const all = await call('POST', '/pricing/estimate', customerA.token, { ...ROUTE });
        expectStatus(all, 201);
        for (const quoteRow of all.body.data.quotes) quoteIds.push(quoteRow.id);
        const suvQuotes = all.body.data.quotes.filter((row: any) => row.vehicleType === 'SUV');
        assert.ok(
          suvQuotes.some((row: any) => row.pricingConfigId === areaId),
          'SUV quote uses the area configuration',
        );
        assert.ok(
          !suvQuotes.some((row: any) => row.pricingConfigId === genericId),
          'SUV quote never uses the generic configuration inside the area',
        );

        // Empty-scope deactivation guard: the area config is covered by the generic one and may be
        // retired; the generic one is then the last ACTIVE config for its scope and may not.
        const retireArea = await call(
          'POST',
          `/admin/pricing/configs/${areaId}/deactivate`,
          makerToken,
          { reason: 'Retire area pricing' },
        );
        expectStatus(retireArea, 200);
        const retireGeneric = await call(
          'POST',
          `/admin/pricing/configs/${genericId}/deactivate`,
          makerToken,
          { reason: 'Would leave SUV unpriced' },
        );
        expectStatus(retireGeneric, 409);
        expectCode(retireGeneric, 'PRICING_CONFIG_LAST_ACTIVE');
        assert.equal(
          (await prisma.pricingConfig.findUniqueOrThrow({ where: { id: genericId } })).status,
          'ACTIVE',
        );
      } finally {
        await prisma.pricingConfig.updateMany({
          where: { id: { in: [genericId, areaId].filter(Boolean) } },
          data: { status: 'INACTIVE' },
        });
        await prisma.zone.delete({ where: { id: zone.id } }).catch(() => undefined);
      }
    });

    await test('16C a quote is bound to its stops: a no-stop quote cannot be reused for a multi-stop Ride', async () => {
      const { PricingQuoteService } =
        require('../src/modules/pricing/pricing.quote.service') as typeof import('../src/modules/pricing/pricing.quote.service');
      const stopA = { lat: 38.77, lng: -9.12 };
      const stopB = { lat: 38.769, lng: -9.11 };
      const noStops = await call('POST', '/pricing/estimate', customerA.token, {
        ...ROUTE,
        vehicleType: 'PickupTruck',
      });
      expectStatus(noStops, 201);
      const noStopsQuote = noStops.body.data.quotes[0];
      quoteIds.push(noStopsQuote.id);
      const withStops = await call('POST', '/pricing/estimate', customerA.token, {
        ...ROUTE,
        vehicleType: 'PickupTruck',
        stops: [stopA, stopB],
      });
      expectStatus(withStops, 201);
      const withStopsQuote = withStops.body.data.quotes[0];
      quoteIds.push(withStopsQuote.id);

      const route = (stops?: Array<{ lat: number; lng: number }>) => ({
        pickupLat: ROUTE.pickupLat,
        pickupLng: ROUTE.pickupLng,
        dropoffLat: ROUTE.dropoffLat,
        dropoffLng: ROUTE.dropoffLng,
        stops,
      });
      const consume = (quoteId: string, stops?: Array<{ lat: number; lng: number }>) =>
        PricingQuoteService.getConsumableQuote(customerA.profile.id, {
          quoteId,
          vehicleType: 'PickupTruck',
          route: route(stops),
        });
      const mismatch = (error: unknown) =>
        (error as { code?: string }).code === 'FARE_QUOTE_ROUTE_MISMATCH';

      assert.equal((await consume(noStopsQuote.id)).id, noStopsQuote.id);
      assert.equal((await consume(noStopsQuote.id, [])).id, noStopsQuote.id);
      await assert.rejects(consume(noStopsQuote.id, [stopA]), mismatch);
      await assert.rejects(consume(noStopsQuote.id, [stopA, stopB]), mismatch);
      assert.equal((await consume(withStopsQuote.id, [stopA, stopB])).id, withStopsQuote.id);
      await assert.rejects(consume(withStopsQuote.id), mismatch);
      await assert.rejects(consume(withStopsQuote.id, [stopA]), mismatch);
      await assert.rejects(consume(withStopsQuote.id, [stopB, stopA]), mismatch);

      // Over HTTP: booking with stops against the no-stop quote is refused and the quote survives.
      const refused = await call('POST', '/rides', customerA.token, {
        pickupAddress: 'Aeroporto de Lisboa',
        ...ROUTE,
        dropoffAddress: 'Gare do Oriente',
        vehicleType: 'PickupTruck',
        vehicleCategory: 'ECONOMY',
        passengerCount: 1,
        quoteId: noStopsQuote.id,
        stops: [{ address: 'Stop A', ...stopA }],
      });
      expectStatus(refused, 400);
      expectCode(refused, 'FARE_QUOTE_ROUTE_MISMATCH');
      const stored = await prisma.fareQuote.findUniqueOrThrow({ where: { id: noStopsQuote.id } });
      assert.equal(stored.consumedAt, null);
    });

    /* ------------------------------------------------------------- 16D final fare */
    await test('16D completion hints are bounded; excessive/invalid driver telemetry is rejected', async () => {
      const baseRide = { estimatedDistance: 7, estimatedDuration: 20 };
      for (const [distance, expected] of [
        [9999, 'FARE_DISTANCE_EXCESSIVE'],
        [100, 'FARE_DISTANCE_DEVIATION'],
        [-1, 'FARE_DISTANCE_INVALID'],
      ] as const) {
        await assert.rejects(
          () =>
            PricingFinalFareService.validateCompletionHints(baseRide, {
              actualDistanceKm: distance,
              actualDurationMinutes: 20,
            }),
          (err: { code?: string }) => err.code === expected,
        );
      }
      await assert.rejects(
        () =>
          PricingFinalFareService.validateCompletionHints(baseRide, {
            actualDistanceKm: 5,
            actualDurationMinutes: 99999,
          }),
        (err: { code?: string }) => err.code === 'FARE_DURATION_EXCESSIVE',
      );
      await assert.rejects(
        () =>
          PricingFinalFareService.validateCompletionHints(baseRide, {
            actualDistanceKm: 5,
            waitingTimeMinutes: -1,
          }),
        (err: { code?: string }) => err.code === 'FARE_WAITING_INVALID',
      );
    });

    const finalQuoteResp = await call('POST', '/pricing/estimate', customerA.token, {
      ...ROUTE,
      vehicleType: 'PickupTruck',
    });
    expectStatus(finalQuoteResp, 201);
    const finalQuote = finalQuoteResp.body.data.quotes[0];
    quoteIds.push(finalQuote.id);

    let verifiedRideId = '';
    await test('16D final fare uses Part 15 verified distance, ride timestamps, waiting separation and immutable snapshot', async () => {
      const startedAt = new Date(Date.now() - 20 * 60_000);
      const completedAt = new Date();
      const arrivedAt = new Date(startedAt.getTime() - 8 * 60_000);
      const ride = await createCompletedRide({
        customerProfileId: customerA.profile.id,
        quoteId: finalQuote.id,
        driverProfileId: driver.profile.id,
        startedAt,
        completedAt,
        arrivedAt,
        estimatedDistance: finalQuote.estimatedDistance,
        estimatedDuration: finalQuote.estimatedDuration,
        zoneSurcharges: finalQuote.fareBreakdown.zoneSurcharges,
      });
      verifiedRideId = ride.id;
      await prisma.ride.update({ where: { id: ride.id }, data: { fareQuoteId: finalQuote.id } });
      await seedVerifiedHistory(ride);
      const trip = await LocationTripDataService.getVerifiedTripData(ride.id);
      assert.equal(trip.verified, true, 'seeded GPS history must be verified');
      assert.ok((trip.distanceKm ?? 0) > 0);

      const result = await PricingFinalFareService.recoverFinalFareForRide(ride.id);
      assert.ok(result && !result.existing);
      const rideFare = result.rideFare;
      assert.equal(rideFare.rideId, ride.id);
      assert.equal(rideFare.quoteId, finalQuote.id);
      assert.equal(rideFare.distanceSource, 'VERIFIED_TRACKING');
      assert.equal(rideFare.duration, 20);
      assert.equal(rideFare.waitingDuration, 8);
      const breakdown = result.breakdown;
      assert.equal(breakdown.distanceKm, trip.distanceKm);
      assert.equal(breakdown.waitingCharge, 1);
      assert.equal(breakdown.minimumFareApplied, false);
      assert.equal(breakdown.serviceFee, 0.5);
      const expectedTax = Math.round((breakdown.preDiscountSubtotal ?? 0) * 0.1 * 100) / 100;
      assert.equal(breakdown.taxAmount, expectedTax);
      const snapshot = rideFare.pricingSnapshot as Record<string, any>;
      assert.equal(snapshot.pricingConfigId, configId);
      assert.equal(snapshot.calculationVersion, '16.1');
      assert.ok(snapshot.inputs.distanceSource);
      assert.ok(snapshot.applied && snapshot.fareBreakdown);
      const waiting = await prisma.fareWaitingCharge.findFirst({
        where: { rideId: ride.id, rideFareId: rideFare.id },
      });
      assert.ok(waiting);
      assert.equal(waiting.billableDurationMinutes, 5);
      assert.equal(waiting.freeWaitingMinutes, 3);
      assert.equal(Number(waiting.appliedRate), 0.2);
      assert.equal(Number(waiting.calculatedAmount), 1);
      assert.ok(waiting.startTimestamp && waiting.endTimestamp);
      const event = await prisma.outboxEvent.findFirst({
        where: { eventName: 'fare.final.calculated', aggregateId: ride.id },
      });
      assert.ok(event);
      const payload = event.payload as Record<string, any>;
      assert.equal(payload.finalPayableAmount, breakdown.grandTotal);
      assert.equal(payload.paymentIdempotencyReference, `fare.final:${ride.id}`);
      assert.equal(payload.customerId, customerA.profile.id);
      const updatedRide = await prisma.ride.findUniqueOrThrow({ where: { id: ride.id } });
      assert.equal(Number(updatedRide.finalFare), breakdown.grandTotal);
      assert.equal(Number(updatedRide.distanceKm), trip.distanceKm);
    });

    await test('16D repeated final fare request returns existing result without recalculation or duplicate records', async () => {
      const first = await prisma.rideFare.findUniqueOrThrow({ where: { rideId: verifiedRideId } });
      const replay = await PricingFinalFareService.recoverFinalFareForRide(verifiedRideId);
      assert.ok(replay?.existing);
      assert.equal(replay?.rideFare.id, first.id);
      assert.equal(await prisma.rideFare.count({ where: { rideId: verifiedRideId } }), 1);
      assert.equal(
        await prisma.outboxEvent.count({
          where: { eventName: 'fare.final.calculated', aggregateId: verifiedRideId },
        }),
        1,
      );
      // Snapshot fields are immutable at the database level.
      await assert.rejects(
        prisma.rideFare.update({
          where: { id: first.id },
          data: { finalPayableAmount: 1 },
        }),
      );
    });

    await test('16D unverified tracking falls back to backend routing and never uses driver-submitted distance', async () => {
      const completedAt = new Date();
      const ride = await createCompletedRide({
        customerProfileId: customerA.profile.id,
        driverProfileId: driver.profile.id,
        startedAt: new Date(completedAt.getTime() - 10 * 60_000),
        completedAt,
        estimatedDistance: null,
        estimatedDuration: null,
      });
      const result = await PricingFinalFareService.recoverFinalFareForRide(ride.id);
      assert.ok(result);
      assert.equal(result.rideFare.distanceSource, 'ROUTING_FALLBACK');
      assert.equal(result.rideFare.duration, 10);
      assert.ok(Number(result.rideFare.distance) > 0);
      assert.ok((result.rideFare.pricingSnapshot as any).inputs.tripData);
      // Driver-submitted hint 5 km must not replace the routing distance.
      const attempted = await prisma.$transaction((tx) =>
        PricingFinalFareService.calculateFinalFareInTx(
          tx,
          { id: ride.id },
          { actualDistanceKm: 5, actualDurationMinutes: 1 },
        ),
      );
      assert.equal(attempted.existing, true);
    });

    await test('16D missing verified tracking with MANUAL_REVIEW policy flags the Ride for review', async () => {
      const ride = await createCompletedRide({
        customerProfileId: customerA.profile.id,
        driverProfileId: driver.profile.id,
        startedAt: new Date(Date.now() - 5 * 60_000),
        completedAt: new Date(),
      });
      ConfigProvider.setOverride('pricing.distance.fallback_strategy', 'MANUAL_REVIEW');
      try {
        const result = await PricingFinalFareService.recoverFinalFareForRide(ride.id);
        assert.equal(result, null);
        const issue = await prisma.fareCalculationIssue.findUniqueOrThrow({
          where: { rideId: ride.id },
        });
        assert.equal(issue.status, 'NEEDS_REVIEW');
        assert.equal(await prisma.rideFare.count({ where: { rideId: ride.id } }), 0);
      } finally {
        ConfigProvider.clearOverrides();
      }
    });

    await test('16D the routing fallback route is fetched before the transaction and only when needed', async () => {
      const ride = await createCompletedRide({
        customerProfileId: customerA.profile.id,
        driverProfileId: driver.profile.id,
        startedAt: new Date(Date.now() - 20 * 60_000),
        completedAt: new Date(),
      });
      // No tracking history: the ROUTING strategy needs a route, fetched outside any transaction.
      const route = await PricingFinalFareService.prefetchFallbackRoute(ride);
      assert.ok(route && route.distanceMeters > 0);
      // Without a prefetched route and without opting in, the transaction never calls the provider.
      await assert.rejects(
        prisma.$transaction((tx) => PricingFinalFareService.calculateFinalFareInTx(tx, ride, {})),
        (error: unknown) => (error as { code?: string }).code === 'FARE_DISTANCE_UNVERIFIED',
      );
      assert.equal(await prisma.rideFare.count({ where: { rideId: ride.id } }), 0);
      // With the prefetched route the fare is calculated from it.
      const result = await prisma.$transaction((tx) =>
        PricingFinalFareService.calculateFinalFareInTx(tx, ride, {}, { routing: { route } }),
      );
      assert.equal(result.rideFare.distanceSource, 'ROUTING_FALLBACK');
      // MANUAL_REVIEW needs no route at all.
      ConfigProvider.setOverride('pricing.distance.fallback_strategy', 'MANUAL_REVIEW');
      try {
        assert.equal(await PricingFinalFareService.prefetchFallbackRoute(ride), null);
      } finally {
        ConfigProvider.clearOverrides();
      }
    });

    await test('16D customers, assigned drivers, operators, fleet managers and admins can read authorized fare details', async () => {
      const ride = await prisma.ride.findUniqueOrThrow({ where: { id: verifiedRideId } });
      await prisma.ride.update({
        where: { id: ride.id },
        data: { operatorId: operator.id },
      });
      const customerView = await call('GET', `/rides/${verifiedRideId}/fare`, customerA.token);
      expectStatus(customerView, 200);
      assert.equal(customerView.body.data.fare.rideId, verifiedRideId);
      assert.ok(customerView.body.data.fare.fareBreakdown);
      assert.ok(customerView.body.data.fare.finalPayableAmount > 0);
      for (const forbidden of [
        'pricingSnapshot',
        'pricingConfigId',
        'customerId',
        'driverId',
        'operatorId',
      ]) {
        assert.ok(!(forbidden in customerView.body.data.fare), `customer view hides ${forbidden}`);
      }
      assert.ok(!('pricingSnapshot' in customerView.body.data.fare.fareBreakdown));
      const otherCustomer = await call('GET', `/rides/${verifiedRideId}/fare`, customerB.token);
      expectStatus(otherCustomer, 403);
      const driverView = await call('GET', `/rides/${verifiedRideId}/fare`, driver.token);
      expectStatus(driverView, 200);
      for (const forbidden of ['pricingSnapshot', 'pricingConfigId', 'customerId', 'operatorId']) {
        assert.ok(!(forbidden in driverView.body.data.fare), `driver view hides ${forbidden}`);
      }
      const otherDriver = await call('GET', `/rides/${verifiedRideId}/fare`, driver2.token);
      expectStatus(otherDriver, 403);
      const operatorView = await call(
        'GET',
        `/operator/rides/${verifiedRideId}/fare`,
        operatorToken,
      );
      expectStatus(operatorView, 200);
      const storedFare = await prisma.rideFare.findUniqueOrThrow({
        where: { rideId: verifiedRideId },
      });
      // Operators see their own Driver and operator ids exactly as stored, never the Customer.
      assert.equal(operatorView.body.data.fare.operatorId, storedFare.operatorId);
      assert.equal(operatorView.body.data.fare.driverId, storedFare.driverId);
      for (const forbidden of ['pricingSnapshot', 'pricingConfigId', 'customerId']) {
        assert.ok(!(forbidden in operatorView.body.data.fare), `operator view hides ${forbidden}`);
      }
      const fleetView = await call(
        'GET',
        `/fleet-manager/rides/${verifiedRideId}/fare`,
        fleetToken,
      );
      expectStatus(fleetView, 200);
      const adminView = await call('GET', `/admin/rides/${verifiedRideId}/fare`, makerToken);
      expectStatus(adminView, 200);
      assert.equal(adminView.body.data.fare.customerId, customerA.profile.id);
      assert.ok(adminView.body.data.fare.pricingSnapshot);
      const unprivilegedAdmin = await makeUser('ADMIN', 'no-perm');
      const noPerm = await call(
        'GET',
        `/admin/rides/${verifiedRideId}/fare`,
        await tokenFor(unprivilegedAdmin),
      );
      expectStatus(noPerm, 403);
    });

    /* ------------------------------------------------------------- 16E adjustments */
    const originalFare = Number(
      (await prisma.rideFare.findUniqueOrThrow({ where: { rideId: verifiedRideId } }))
        .finalPayableAmount,
    );
    const adjustmentKey = `p16-adj-${RUN}-1`;
    let adjustmentId = '';

    await test('16E authorized adjustment creates a separate immutable record, audit and fare.adjusted event', async () => {
      const created = await call(
        'POST',
        `/admin/rides/${verifiedRideId}/fare-adjustments`,
        makerToken,
        {
          adjustmentType: 'DISCOUNT',
          adjustmentAmount: -2,
          reason: 'Approved customer complaint resolution',
          evidenceReference: 'SUPPORT-TICKET-1',
        },
        { 'idempotency-key': adjustmentKey },
      );
      expectStatus(created, 201);
      const adjustment = created.body.data.adjustment;
      adjustmentId = adjustment.id;
      assert.equal(adjustment.rideId, verifiedRideId);
      assert.equal(adjustment.originalAmount, originalFare);
      assert.equal(adjustment.adjustmentAmount, -2);
      assert.equal(adjustment.adjustedAmount, Math.round((originalFare - 2) * 100) / 100);
      assert.equal(adjustment.approvalStatus, 'APPROVED');
      const fareAfter = await prisma.rideFare.findUniqueOrThrow({
        where: { rideId: verifiedRideId },
      });
      assert.equal(Number(fareAfter.finalPayableAmount), originalFare, 'original fare preserved');
      assert.ok(
        await prisma.outboxEvent.findFirst({
          where: { eventName: 'fare.adjusted', aggregateId: adjustment.id },
        }),
      );
      const audit = await prisma.adminAuditLog.findFirst({
        where: { module: 'pricing', eventType: 'pricing.fare.adjusted', resourceId: adjustment.id },
      });
      assert.ok(audit);
      // Idempotent replay
      const replay = await call(
        'POST',
        `/admin/rides/${verifiedRideId}/fare-adjustments`,
        makerToken,
        {
          adjustmentType: 'DISCOUNT',
          adjustmentAmount: -2,
          reason: 'Approved customer complaint resolution',
        },
        { 'idempotency-key': adjustmentKey },
      );
      expectStatus(replay, 200);
      assert.equal(replay.body.data.adjustment.id, adjustment.id);
      assert.equal(await prisma.fareAdjustment.count({ where: { rideId: verifiedRideId } }), 1);
      // Same key with different amount is refused.
      const conflict = await call(
        'POST',
        `/admin/rides/${verifiedRideId}/fare-adjustments`,
        makerToken,
        {
          adjustmentType: 'DISCOUNT',
          adjustmentAmount: -3,
          reason: 'Different adjustment',
        },
        { 'idempotency-key': adjustmentKey },
      );
      expectStatus(conflict, 400);
    });

    await test('16E adjustment validation and authorization reject invalid requests', async () => {
      const noPermission = await makeUser('ADMIN', 'no-adjust');
      const denied = await call(
        'POST',
        `/admin/rides/${verifiedRideId}/fare-adjustments`,
        await tokenFor(noPermission),
        { adjustmentType: 'DISCOUNT', adjustmentAmount: -1, reason: 'No permission test' },
      );
      expectStatus(denied, 403);
      const missingReason = await call(
        'POST',
        `/admin/rides/${verifiedRideId}/fare-adjustments`,
        makerToken,
        { adjustmentType: 'DISCOUNT', adjustmentAmount: -1, reason: 'x' },
      );
      expectStatus(missingReason, 422);
      const zero = await call(
        'POST',
        `/admin/rides/${verifiedRideId}/fare-adjustments`,
        makerToken,
        { adjustmentType: 'DISCOUNT', adjustmentAmount: 0, reason: 'Zero adjustment' },
      );
      expectStatus(zero, 422);
      const negative = await call(
        'POST',
        `/admin/rides/${verifiedRideId}/fare-adjustments`,
        makerToken,
        { adjustmentType: 'DISCOUNT', adjustmentAmount: -999999, reason: 'Below zero test' },
      );
      expectStatus(negative, 400);
      expectCode(negative, 'FARE_ADJUSTMENT_AMOUNT_INVALID');
      const customerDenied = await call(
        'POST',
        `/admin/rides/${verifiedRideId}/fare-adjustments`,
        customerA.token,
        { adjustmentType: 'DISCOUNT', adjustmentAmount: -1, reason: 'Customer cannot adjust' },
      );
      expectStatus(customerDenied, 403);
    });

    await test('16E concurrent adjustments serialize without losing updates', async () => {
      const [a, b] = await Promise.all([
        call(
          'POST',
          `/admin/rides/${verifiedRideId}/fare-adjustments`,
          makerToken,
          {
            adjustmentType: 'ADDITIONAL_CHARGE',
            adjustmentAmount: 3,
            reason: 'Concurrent plus three',
          },
          { 'idempotency-key': `p16-conc-a-${RUN}` },
        ),
        call(
          'POST',
          `/admin/rides/${verifiedRideId}/fare-adjustments`,
          makerToken,
          { adjustmentType: 'DISCOUNT', adjustmentAmount: -5, reason: 'Concurrent minus five' },
          { 'idempotency-key': `p16-conc-b-${RUN}` },
        ),
      ]);
      expectStatus(a, 201);
      expectStatus(b, 201);
      const list = await call('GET', `/admin/rides/${verifiedRideId}/fare-adjustments`, makerToken);
      expectStatus(list, 200);
      const adjustments = list.body.data.adjustments as Array<{ adjustedAmount: number }>;
      const latest = Math.max(...adjustments.map((row) => row.adjustedAmount));
      assert.equal(await prisma.fareAdjustment.count({ where: { rideId: verifiedRideId } }), 3);
      const finalList = await call(
        'GET',
        `/admin/rides/${verifiedRideId}/fare-adjustments?limit=100`,
        makerToken,
      );
      const newest = (
        finalList.body.data.adjustments as Array<{ adjustedAmount: number; createdAt: string }>
      )[0];
      assert.ok(newest);
      // Order-independent net result: original - 2 + 3 - 5; the newest record is last applied.
      assert.equal(newest.adjustedAmount, Math.round((originalFare - 4) * 100) / 100);
      void latest;
      const customerView = await call('GET', `/rides/${verifiedRideId}/fare`, customerA.token);
      expectStatus(customerView, 200);
      assert.equal(
        customerView.body.data.fare.adjustedPayableAmount,
        Math.round((originalFare - 4) * 100) / 100,
      );
      assert.equal(customerView.body.data.fare.adjustments.length, 3);
      const driverAdjustmentView = await call('GET', `/rides/${verifiedRideId}/fare`, driver.token);
      expectStatus(driverAdjustmentView, 200);
      for (const view of [customerView, driverAdjustmentView]) {
        for (const adjustment of view.body.data.fare.adjustments) {
          for (const forbidden of [
            'actorId',
            'approvedById',
            'idempotencyKey',
            'evidenceReference',
            'paymentReference',
            'reason',
            'rideFareId',
          ]) {
            assert.ok(!(forbidden in adjustment), `adjustment hides ${forbidden}`);
          }
          assert.ok(adjustment.adjustedAmount >= 0);
        }
      }
      const adminAdjustmentView = await call(
        'GET',
        `/admin/rides/${verifiedRideId}/fare`,
        makerToken,
      );
      assert.ok(adminAdjustmentView.body.data.fare.adjustments[0].actorId);
    });

    /* ------------------------------------------------------------- 16G jobs/monitoring */
    await test('16G maintenance expires quotes, activates scheduled configs and repairs reconciliation issues', async () => {
      // Scheduled configuration activation in the future.
      const futureConfig = await createAndActivateConfig(makerToken, checkerToken, {
        name: `${CONFIG_NAME}-scheduled`,
        vehicleCategory: 'Motorcycle',
        effectiveFrom: new Date(Date.now() + 60 * 60_000).toISOString(),
      });
      const scheduled = await prisma.pricingConfig.findUniqueOrThrow({
        where: { id: futureConfig.configId },
      });
      assert.equal(scheduled.status, 'SCHEDULED');
      const activationAt = new Date(scheduled.effectiveFrom.getTime() + 1000);
      const actResult = await runPricingMaintenance({ now: activationAt, limit: 50 });
      assert.ok(actResult.scheduledConfigsActivated >= 1);
      const activeAfter = await prisma.pricingConfig.findUniqueOrThrow({
        where: { id: futureConfig.configId },
      });
      assert.equal(activeAfter.status, 'ACTIVE');

      // Expire an active quote through maintenance.
      const pendingQuote = await call('POST', '/pricing/estimate', customerA.token, {
        ...ROUTE,
        vehicleType: 'PickupTruck',
      });
      expectStatus(pendingQuote, 201);
      const expiringId = pendingQuote.body.data.quotes[0].id as string;
      quoteIds.push(expiringId);
      const expireNow = new Date(Date.parse(pendingQuote.body.data.quotes[0].expiresAt) + 1000);
      await runPricingMaintenance({ now: expireNow, limit: 50 });
      const expired = await prisma.fareQuote.findUniqueOrThrow({ where: { id: expiringId } });
      assert.equal(expired.status, 'EXPIRED');

      // Recovery job computes a missing final fare for a completed ride.
      const recoveryRide = await createCompletedRide({
        customerProfileId: customerA.profile.id,
        driverProfileId: driver.profile.id,
        startedAt: new Date(Date.now() - 12 * 60_000),
        completedAt: new Date(),
      });
      const recoveryRun = await runPricingMaintenance({ limit: 50 });
      assert.ok(recoveryRun.recoveredFinalFares >= 1 || recoveryRun.recoveryAttempts >= 1);
      const recoveredFare = await prisma.rideFare.findUnique({
        where: { rideId: recoveryRide.id },
      });
      assert.ok(recoveredFare, 'recovery must create the final fare');

      // Reconciliation detects payment amount mismatch and missing event.
      const verifiedRideForPayment = await prisma.ride.findUniqueOrThrow({
        where: { id: verifiedRideId },
        select: { customerId: true },
      });
      await prisma.payment.create({
        data: {
          rideId: verifiedRideId,
          customerId: verifiedRideForPayment.customerId,
          paymentReference: `PAY-P16-RECON-${RUN}`,
          amount: (originalFare + 100).toFixed(2),
          method: 'CASH',
          status: 'PENDING',
        },
      });
      await prisma.outboxEvent.deleteMany({
        where: { eventName: 'fare.final.calculated', aggregateId: recoveryRide.id },
      });
      const reconcileRun = await runPricingMaintenance({ limit: 100 });
      assert.ok(reconcileRun.reconciliationChecked >= 1);
      const paymentIssue = await prisma.fareReconciliationIssue.findFirst({
        where: { rideId: verifiedRideId, issueType: 'PAYMENT_AMOUNT_MISMATCH' },
      });
      assert.ok(paymentIssue);
      const missingEventIssue = await prisma.fareReconciliationIssue.findFirst({
        where: { rideId: recoveryRide.id, issueType: 'MISSING_FARE_CALCULATED_EVENT' },
      });
      assert.ok(missingEventIssue);
    });

    await test('16G admin monitoring snapshot exposes financial and operational aggregates', async () => {
      const monitoring = await call('GET', '/admin/pricing/monitoring', makerToken);
      expectStatus(monitoring, 200);
      const data = monitoring.body.data;
      assert.ok(data.totals.totalFareCalculations >= 1);
      assert.ok(data.totals.averageRideFare > 0);
      assert.ok(data.quotes.ACCEPTED >= 1 || data.quotes.ACTIVE >= 0);
      assert.ok(data.adjustments.count >= 3);
      assert.ok(data.reconciliation.unresolvedIssues >= 1);
      const unauthorized = await call('GET', '/admin/pricing/monitoring', customerA.token);
      expectStatus(unauthorized, 403);
    });

    await test('16F final fare and adjustment event payloads use ids/amounts and remain deliverable', async () => {
      const finalEvent = await prisma.outboxEvent.findFirst({
        where: { eventName: 'fare.final.calculated', aggregateId: verifiedRideId },
      });
      assert.ok(finalEvent);
      const payload = finalEvent.payload as Record<string, unknown>;
      assert.equal(payload.rideId, verifiedRideId);
      assert.equal(payload.currency, 'EUR');
      assert.equal(typeof payload.finalPayableAmount, 'number');
      assert.ok(String(payload.paymentIdempotencyReference).startsWith('fare.final:'));
      assert.ok(!JSON.stringify(payload).includes('@deligo.test'));
      const adjustedEvent = await prisma.outboxEvent.findFirst({
        where: { eventName: 'fare.adjusted', aggregateId: adjustmentId },
      });
      assert.ok(adjustedEvent);
      assert.equal((adjustedEvent.payload as Record<string, unknown>).adjustmentId, adjustmentId);
    });
  } finally {
    // Cleanup test data. Immutable history/audit rows remain in the throwaway database by design.
    await prisma.payment.deleteMany({ where: { rideId: { in: rideIds } } }).catch(() => undefined);
    await prisma.outboxEvent
      .deleteMany({
        where: {
          OR: [
            { aggregateId: { in: rideIds } },
            { aggregateId: { in: quoteIds } },
            { aggregateId: { in: configIds } },
          ],
        },
      })
      .catch(() => undefined);
    await purgeCancellations(prisma, rideIds);
    await prisma.ride.deleteMany({ where: { id: { in: rideIds } } }).catch(() => undefined);
    await prisma.fareQuote
      .deleteMany({ where: { customerId: customerA.profile.id } })
      .catch(() => undefined);
    await prisma.fareQuote
      .deleteMany({ where: { customerId: customerB.profile.id } })
      .catch(() => undefined);
    for (const id of customerUserIds) {
      await prisma.customerProfile.deleteMany({ where: { userId: id } }).catch(() => undefined);
      await prisma.user.deleteMany({ where: { id } }).catch(() => undefined);
    }
    for (const id of driverUserIds) {
      await prisma.driverProfile.deleteMany({ where: { userId: id } }).catch(() => undefined);
      await prisma.user.deleteMany({ where: { id } }).catch(() => undefined);
    }
    for (const id of operatorUserIds) {
      await prisma.operatorMember.deleteMany({ where: { userId: id } }).catch(() => undefined);
    }
    await prisma.tvdeOperator
      .deleteMany({ where: { userId: operatorUser.id } })
      .catch(() => undefined);
    for (const id of operatorUserIds) {
      await prisma.user.deleteMany({ where: { id } }).catch(() => undefined);
    }
    await prisma.pricingConfig
      .updateMany({
        where: { name: { startsWith: `part16-${RUN}` } },
        data: { status: 'INACTIVE' },
      })
      .catch(() => undefined);
    await prisma.pricingConfig
      .updateMany({
        where: { name: 'baseline-pickuptruck', version: 1 },
        data: { status: 'ACTIVE', effectiveUntil: null },
      })
      .catch(() => undefined);
    await prisma.pricingConfig
      .updateMany({
        where: { name: 'baseline-suv', version: 1 },
        data: { status: 'ACTIVE', effectiveUntil: null },
      })
      .catch(() => undefined);
    await prisma.pricingConfig
      .updateMany({
        where: { name: 'baseline-motorcycle', version: 1 },
        data: { status: 'ACTIVE', effectiveUntil: null },
      })
      .catch(() => undefined);
    server.close();
    await prisma.$disconnect();
    redis.disconnect();
  }
}

run()
  .then(() => {
    console.log(`\n${passed} Part 16 checks passed`);
    process.exit(0);
  })
  .catch((err: unknown) => {
    console.error('\nPart 16 pricing test failed:', err);
    process.exit(1);
  });
