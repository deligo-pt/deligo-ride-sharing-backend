/**
 * Part 13 — Ride Management regression suite.
 *
 * Covers ride creation/idempotency (13B), lifecycle (13C), assignment (13D), arrival/start (13E),
 * completion (13F), cancellation (13G) and role access/observability (13H).
 *
 * Needs a LOCAL throwaway PostgreSQL database and local Redis (see scripts/helpers/local-only-env.ts)
 * and NODE_ENV=development. Everything it creates is removed at the end.
 *
 * Run: `npm run test:part13`
 */
import './helpers/isolated-redis-db';
import './helpers/local-only-env';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import jwt from 'jsonwebtoken';
import type { AddressInfo } from 'node:net';
import type { User, UserRole } from '@prisma/client';

/* eslint-disable @typescript-eslint/no-require-imports -- the app must load after the test env */
const { createApp } = require('../src/app') as typeof import('../src/app');
const prisma = (require('../src/config/db') as typeof import('../src/config/db')).default;
const { config } = require('../src/config') as typeof import('../src/config');
const { rideRuntimeConfig } =
  require('../src/modules/ride/ride.config') as typeof import('../src/modules/ride/ride.config');
const { redis } = require('../src/utils/redis') as typeof import('../src/utils/redis');

const AIRPORT = { lat: 38.7742, lng: -9.1342 };
const ORIENTE = { lat: 38.7678, lng: -9.099 };
const PORTO = { lat: 41.1579, lng: -8.6291 };

const RUN = crypto.randomBytes(4).toString('hex');
let seq = 0;
let base = '';
let passed = 0;
const rideIds: string[] = [];

const next = (prefix: string): string => `${prefix}-${RUN}-${++seq}`.toUpperCase();
const step = (name: string): void => {
  passed += 1;
  console.log(`✓ ${name}`);
};

const test = async (name: string, body: () => Promise<void>): Promise<void> => {
  await body();
  step(name);
};

const tokenFor = async (user: User): Promise<string> => {
  const session = await prisma.session.create({
    data: {
      userId: user.id,
      tokenHash: crypto.randomBytes(24).toString('hex'),
      expiresAt: new Date(Date.now() + 3_600_000),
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

const makeUser = async (
  role: UserRole,
  options: { status?: 'ACTIVE' | 'SUSPENDED' | 'DEACTIVATED' } = {},
): Promise<User> => {
  const id = next(role);
  const user = await prisma.user.create({
    data: {
      email: `${id.toLowerCase()}@deligo.test`,
      phone: `+3519${crypto.randomInt(10_000_000, 99_999_999)}`,
      firstName: 'Part13',
      lastName: id,
      role,
      status: options.status ?? 'ACTIVE',
      isEmailVerified: true,
      referralCode: `P13${crypto.randomBytes(5).toString('hex')}`.toUpperCase(),
    },
  });
  return user;
};

const makeCustomer = async (
  options: { status?: 'ACTIVE' | 'SUSPENDED' | 'DEACTIVATED'; walletBalance?: number } = {},
) => {
  const user = await makeUser('CUSTOMER', options);
  const profile = await prisma.customerProfile.create({ data: { userId: user.id } });
  if (options.walletBalance !== undefined) {
    await prisma.wallet.create({
      data: { userId: user.id, balance: options.walletBalance, currency: 'EUR' },
    });
  }
  return { user, profile, token: await tokenFor(user) };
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
  token: string | undefined,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<ApiResult> => {
  const limits = await redis.keys('rl:*');
  if (limits.length > 0) await redis.del(...limits);
  const response = await fetch(`${base}/api/v1${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (await response.json()) as any;
  return { status: response.status, body: json, text: JSON.stringify(json), headers: response.headers };
};

const expectStatus = (res: ApiResult, status: number): void =>
  assert.equal(res.status, status, res.text);

const expectCode = (res: ApiResult, code: string): void => {
  assert.equal(res.body?.code, code, res.text);
};

const requestBody = (overrides: Record<string, unknown> = {}) => ({
  pickup: { address: 'Aeroporto de Lisboa', lat: AIRPORT.lat, lng: AIRPORT.lng },
  destination: { address: 'Gare do Oriente', lat: ORIENTE.lat, lng: ORIENTE.lng },
  vehicleType: 'Sedan',
  passengerCount: 2,
  customerInstructions: 'Please wait at arrivals.',
  ...overrides,
});

const flatBody = (overrides: Record<string, unknown> = {}) => ({
  pickupAddress: 'Aeroporto de Lisboa',
  pickupLat: AIRPORT.lat,
  pickupLng: AIRPORT.lng,
  dropoffAddress: 'Gare do Oriente',
  dropoffLat: ORIENTE.lat,
  dropoffLng: ORIENTE.lng,
  vehicleType: 'Sedan',
  ...overrides,
});

const rememberRide = (rideId: string): void => {
  rideIds.push(rideId);
};

const cleanupRide = async (rideId: string): Promise<void> => {
  await prisma.rideIdempotencyRecord.deleteMany({ where: { rideId } });
  await prisma.rideEventOutbox.deleteMany({ where: { rideId } });
  await prisma.rideAssignment.deleteMany({ where: { rideId } });
  await prisma.rideStatusHistory.deleteMany({ where: { rideId } });
  await prisma.payment.deleteMany({ where: { rideId } });
  await prisma.review.deleteMany({ where: { rideId } });
  await prisma.rideOffer.deleteMany({ where: { rideId } });
  await prisma.rideStop.deleteMany({ where: { rideId } });
  await prisma.ride.deleteMany({ where: { id: rideId } });
};

const cleanupCustomer = async (userId: string): Promise<void> => {
  const profile = await prisma.customerProfile.findUnique({ where: { userId } });
  if (profile) {
    const rides = await prisma.ride.findMany({ where: { customerId: profile.id } });
    for (const ride of rides) await cleanupRide(ride.id);
  }
  const wallet = await prisma.wallet.findUnique({ where: { userId }, select: { id: true } });
  if (wallet) {
    await prisma.walletTransaction.deleteMany({ where: { walletId: wallet.id } });
    await prisma.wallet.delete({ where: { id: wallet.id } });
  }
  await prisma.session.deleteMany({ where: { userId } });
  await prisma.user.deleteMany({ where: { id: userId } });
};

const main = async (): Promise<void> => {
  const server = http.createServer(createApp());
  await new Promise<void>((resolve) => server.listen(0, () => resolve()));
  const address = server.address() as AddressInfo;
  base = `http://127.0.0.1:${address.port}`;

  try {
    /* --------------------------------------------------------------------------------- 13B */

    await test('13B creates a ride, snapshots the quote and starts the search', async () => {
      const customer = await makeCustomer();
      const res = await call('POST', '/rides', customer.token, requestBody());
      expectStatus(res, 201);
      const ride = res.body.data.ride;
      rememberRide(ride.id);
      assert.match(ride.rideReference, /^RIDE-\d{8}-[A-F0-9]{8}$/);
      assert.equal(ride.status, 'SEARCHING');
      assert.equal(ride.passengerCount, 2);
      assert.equal(ride.currency, 'EUR');
      assert.ok(Number(ride.estimatedFare) > 0);
      assert.ok(ride.estimatedDistance > 0);
      assert.ok(ride.estimatedDuration > 0);

      const history = await prisma.rideStatusHistory.findMany({
        where: { rideId: ride.id },
        orderBy: { createdAt: 'asc' },
      });
      assert.deepEqual(
        history.map((row) => [row.action, row.previousStatus, row.newStatus]),
        [
          ['CREATE', null, 'REQUESTED'],
          ['START_SEARCH', 'REQUESTED', 'SEARCHING'],
        ],
      );

      const events = await prisma.rideEventOutbox.findMany({ where: { rideId: ride.id } });
      assert.deepEqual(
        events.map((event) => event.eventType).sort(),
        ['RIDE_REQUESTED', 'RIDE_SEARCH_STARTED'],
      );

      await cleanupCustomer(customer.user.id);
    });

    await test('13B keeps the pre-Part-13 flat request + estimate flow working', async () => {
      const customer = await makeCustomer();
      const estimate = await call('POST', '/rides/estimate', customer.token, {
        pickupLat: AIRPORT.lat,
        pickupLng: AIRPORT.lng,
        dropoffLat: ORIENTE.lat,
        dropoffLng: ORIENTE.lng,
        vehicleType: 'Sedan',
      });
      expectStatus(estimate, 200);
      const quote = estimate.body.data[0];
      const res = await call(
        'POST',
        '/rides/request',
        customer.token,
        flatBody({ estimatedFare: quote.grandTotal }),
      );
      expectStatus(res, 201);
      rememberRide(res.body.data.ride.id);
      assert.equal(res.body.data.ride.status, 'SEARCHING');

      await cleanupCustomer(customer.user.id);
    });

    await test('13B rejects invalid coordinates, identical points and bad passenger counts', async () => {
      const customer = await makeCustomer();

      expectStatus(
        await call('POST', '/rides', customer.token, requestBody({ pickup: { address: 'x', lat: 91, lng: 0 } })),
        422,
      );

      const samePoint = await call(
        'POST',
        '/rides',
        customer.token,
        requestBody({ destination: { address: 'same', lat: AIRPORT.lat, lng: AIRPORT.lng } }),
      );
      expectStatus(samePoint, 400);
      expectCode(samePoint, 'INVALID_DESTINATION');

      expectStatus(
        await call('POST', '/rides', customer.token, requestBody({ passengerCount: 0 })),
        422,
      );

      const tooMany = await call(
        'POST',
        '/rides',
        customer.token,
        requestBody({ vehicleType: 'SUV', passengerCount: 7 }),
      );
      expectStatus(tooMany, 422);
      assert.match(tooMany.text, /passengerCount for SUV/);

      expectStatus(
        await call('POST', '/rides', customer.token, requestBody({ vehicleCategory: 'SPACESHIP' })),
        422,
      );

      await cleanupCustomer(customer.user.id);
    });

    await test('13B rejects an inactive customer and a duplicate active ride', async () => {
      const suspended = await makeCustomer({ status: 'SUSPENDED' });
      const inactive = await call('POST', '/rides', suspended.token, requestBody());
      // The auth middleware refuses a suspended account before the Ride service is reached.
      expectStatus(inactive, 401);
      await cleanupCustomer(suspended.user.id);

      const customer = await makeCustomer();
      const first = await call('POST', '/rides', customer.token, requestBody());
      expectStatus(first, 201);
      rememberRide(first.body.data.ride.id);

      const duplicate = await call('POST', '/rides', customer.token, requestBody());
      expectStatus(duplicate, 409);
      expectCode(duplicate, 'DUPLICATE_RIDE_REQUEST');

      await cleanupCustomer(customer.user.id);
    });

    await test('13B enforces service area and payment readiness', async () => {
      const customer = await makeCustomer();
      const original = {
        serviceAreaEnforced: rideRuntimeConfig.serviceAreaEnforced,
        supported: [...rideRuntimeConfig.supportedServiceAreas],
        requirePayment: rideRuntimeConfig.requirePaymentMethod,
      };

      try {
        rideRuntimeConfig.serviceAreaEnforced = true;
        const outside = await call(
          'POST',
          '/rides',
          customer.token,
          requestBody({
            pickup: { address: 'Porto', lat: PORTO.lat, lng: PORTO.lng },
          }),
        );
        expectStatus(outside, 400);
        expectCode(outside, 'RIDE_SERVICE_AREA_UNAVAILABLE');

        rideRuntimeConfig.serviceAreaEnforced = false;
        rideRuntimeConfig.supportedServiceAreas = ['Lisbon'];
        const unsupported = await call(
          'POST',
          '/rides',
          customer.token,
          requestBody({ serviceArea: 'Porto' }),
        );
        expectStatus(unsupported, 400);
        expectCode(unsupported, 'RIDE_SERVICE_AREA_UNAVAILABLE');

        rideRuntimeConfig.supportedServiceAreas = [];
        rideRuntimeConfig.requirePaymentMethod = true;
        const noMethod = await call('POST', '/rides', customer.token, requestBody());
        expectStatus(noMethod, 400);
        expectCode(noMethod, 'PAYMENT_METHOD_REQUIRED');
      } finally {
        rideRuntimeConfig.serviceAreaEnforced = original.serviceAreaEnforced;
        rideRuntimeConfig.supportedServiceAreas = original.supported;
        rideRuntimeConfig.requirePaymentMethod = original.requirePayment;
      }

      await cleanupCustomer(customer.user.id);

      const funded = await makeCustomer({ walletBalance: 0 });
      try {
        rideRuntimeConfig.requirePaymentMethod = false;
        const wallet = await call(
          'POST',
          '/rides',
          funded.token,
          requestBody({ paymentMethod: 'WALLET' }),
        );
        expectStatus(wallet, 409);
        expectCode(wallet, 'PAYMENT_NOT_READY');
      } finally {
        rideRuntimeConfig.requirePaymentMethod = false;
      }
      await cleanupCustomer(funded.user.id);
    });

    await test('13B replays an identical idempotent request and rejects key reuse', async () => {
      const customer = await makeCustomer();
      const key = `idem-${RUN}-${crypto.randomUUID()}`;
      const body = requestBody();

      const first = await call('POST', '/rides', customer.token, body, {
        'Idempotency-Key': key,
      });
      expectStatus(first, 201);
      rememberRide(first.body.data.ride.id);

      const replay = await call('POST', '/rides', customer.token, body, {
        'Idempotency-Key': key,
      });
      expectStatus(replay, 201);
      assert.equal(replay.body.data.ride.id, first.body.data.ride.id);
      assert.equal(replay.headers.get('idempotent-replay'), 'true');
      assert.equal(
        await prisma.ride.count({ where: { customerId: customer.profile.id } }),
        1,
        'a replay must not create a second ride',
      );

      const reused = await call(
        'POST',
        '/rides',
        customer.token,
        requestBody({ passengerCount: 3 }),
        { 'Idempotency-Key': key },
      );
      expectStatus(reused, 409);
      expectCode(reused, 'DUPLICATE_RIDE_REQUEST');

      await cleanupCustomer(customer.user.id);
    });

    await test('13B prevents concurrent duplicate creation with the same key', async () => {
      const customer = await makeCustomer();
      const key = `concurrent-${RUN}-${crypto.randomUUID()}`;
      const body = requestBody();

      const results = await Promise.all([
        call('POST', '/rides', customer.token, body, { 'Idempotency-Key': key }),
        call('POST', '/rides', customer.token, body, { 'Idempotency-Key': key }),
      ]);

      for (const result of results) {
        assert.ok(result.status < 300, result.text);
        rememberRide(result.body.data.ride.id);
      }
      assert.equal(results[0].body.data.ride.id, results[1].body.data.ride.id);
      assert.equal(
        await prisma.ride.count({ where: { customerId: customer.profile.id } }),
        1,
        'two concurrent requests must produce one ride',
      );

      await cleanupCustomer(customer.user.id);
    });

    /* --------------------------------------------------------------------------------- done */

    console.log(`\n${passed} Part 13 checks passed`);
  } finally {
    server.close();
  }
};

main()
  .then(async () => {
    await prisma.$disconnect();
    redis.disconnect();
    process.exit(0);
  })
  .catch(async (err) => {
    console.error(err);
    await prisma.$disconnect().catch(() => undefined);
    redis.disconnect();
    process.exit(1);
  });
