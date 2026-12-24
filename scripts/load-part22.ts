/**
 * Load measurement of the seven critical workflows (Part 22 §30). Many trips run at the same time
 * against an in-process API with its real database, Redis and sockets, and the latencies are
 * printed. A failed step makes the run fail. There is no latency limit, because the performance
 * targets are an open decision (Part 22 §31, 17 and 18).
 *
 * Run: `npm run test:load -- --trips=20 --updates=20`
 */
import './helpers/isolated-redis-db';
import './helpers/without-step-up';
import './helpers/mock-payments';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import jwt from 'jsonwebtoken';
import { io as connectSocket, type Socket } from 'socket.io-client';
import { createApp } from '../src/app';
import prisma from '../src/config/db';
import { config } from '../src/config';
import { searchDispatchCandidates } from '../src/modules/dispatch/dispatch.redis';
import { EligibilityService } from '../src/modules/driver/eligibility.service';
import { registerDomainEventSubscribers } from '../src/modules/events/subscribers';
import { NotificationService } from '../src/modules/notification/notification.service';
import { RidePrepaymentService } from '../src/modules/ride/ride.prepayment.service';
import { initSocketServer } from '../src/sockets';
import { isolatedRedisDb } from './helpers/isolated-redis-db';
import { createPart13Fixtures, type Part13Fixtures } from './helpers/part13-fixtures';
import { purgeCancellations } from './helpers/purge-cancellations';
import { overrideDispatchConfig, overrideRideConfig } from './helpers/setting-overrides';
import redis from '../src/utils/redis-client';

const argument = (name: string, fallback: number): number => {
  const raw = process.argv.find((value) => value.startsWith(`--${name}=`))?.split('=')[1];
  const value = raw === undefined ? fallback : Number(raw);
  assert.ok(Number.isInteger(value) && value > 0, `--${name} must be a positive number`);
  return value;
};
const TRIPS = argument('trips', 20);
const UPDATES = argument('updates', 20);

type Workflow =
  | 'Customer ride request'
  | 'Payment initialization'
  | 'Driver location update'
  | 'Dispatch candidate discovery'
  | 'Ride acceptance'
  | 'Real-time tracking'
  | 'Notification delivery';
const samples = new Map<Workflow, number[]>();
const measure = async <T>(workflow: Workflow, work: () => Promise<T>): Promise<T> => {
  const startedAt = performance.now();
  const result = await work();
  samples.set(workflow, [...(samples.get(workflow) ?? []), performance.now() - startedAt]);
  return result;
};

let base = '';
let sequence = 0;
const sockets: Socket[] = [];
const customerIds: string[] = [];

const tokenFor = async (userId: string, role: 'CUSTOMER' | 'DRIVER'): Promise<string> => {
  const session = await prisma.session.create({
    data: {
      userId,
      tokenHash: crypto.randomBytes(24).toString('hex'),
      expiresAt: new Date(Date.now() + 3_600_000),
    },
  });
  const claims = {
    sub: userId,
    role,
    sessionId: session.id,
    jti: crypto.randomUUID(),
    iatMs: Date.now(),
  };
  return jwt.sign(claims, config.jwt.accessSecret, { expiresIn: '1h' });
};

const call = async (url: string, token: string, body: object): Promise<any> => {
  sequence += 1;
  const res = await fetch(`${base}/api/v1${url}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      'idempotency-key': crypto.randomUUID(),
      // One address per call: the rate limiter is not what is measured here.
      'x-forwarded-for': `10.${(sequence >> 16) & 255}.${(sequence >> 8) & 255}.${sequence & 255}`,
    },
    body: JSON.stringify(body),
  });
  const json = (await res.json()) as { data?: any };
  assert.ok(res.ok, `POST ${url}: ${res.status} ${JSON.stringify(json).slice(0, 300)}`);
  return json.data;
};

const connect = async (token: string): Promise<Socket> => {
  const socket = connectSocket(base, {
    auth: { token },
    transports: ['websocket'],
    forceNew: true,
  });
  sockets.push(socket);
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('connect_error', reject);
  });
  return socket;
};

const received = <T>(socket: Socket, event: string, matches: (payload: T) => boolean): Promise<T> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no ${event} within 30 seconds`)), 30_000);
    const listener = (payload: T, ack?: (response: unknown) => void): void => {
      ack?.({ acknowledged: true });
      if (!matches(payload)) return;
      clearTimeout(timer);
      socket.off(event, listener);
      resolve(payload);
    };
    socket.on(event, listener);
  });

const makeCustomer = async (): Promise<{ id: string; token: string }> => {
  const user = await prisma.user.create({
    data: {
      email: `load-${crypto.randomBytes(6).toString('hex')}@deligo.test`,
      phone: `+3519${crypto.randomInt(10_000_000, 99_999_999)}`,
      firstName: 'Load',
      lastName: 'Customer',
      role: 'CUSTOMER',
      status: 'ACTIVE',
      isEmailVerified: true,
      referralCode: `LD${crypto.randomBytes(5).toString('hex')}`.toUpperCase(),
      customerProfile: { create: {} },
    },
  });
  customerIds.push(user.id);
  return { id: user.id, token: await tokenFor(user.id, 'CUSTOMER') };
};

const locate = (
  socket: Socket,
  point: { lat: number; lng: number },
  timestamp: Date,
  step: number,
): Promise<void> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('no location answer')), 30_000);
    socket.emit(
      'driver:location:update',
      {
        latitude: point.lat,
        longitude: point.lng,
        accuracy: 5,
        timestamp: timestamp.toISOString(),
        sequence: step,
      },
      (answer: { acknowledged: boolean; code?: string }) => {
        clearTimeout(timer);
        if (answer.acknowledged) resolve();
        else reject(new Error(`location update refused: ${answer.code}`));
      },
    );
  });

/** One Customer and one Driver, far enough from the other trips that each finds its own Driver. */
const runTrip = async (index: number, driver: { userId: string; profileId: string }) => {
  const pickup = { lat: 37.2 + index * 0.16, lng: -8.2 };
  const customer = await makeCustomer();
  const driverToken = await tokenFor(driver.userId, 'DRIVER');
  const [customerSocket, driverSocket] = await Promise.all([
    connect(customer.token),
    connect(driverToken),
  ]);
  await EligibilityService.setAvailability(driver.userId, true);
  await measure('Driver location update', () => locate(driverSocket, pickup, new Date(), 1));
  const found = await measure('Dispatch candidate discovery', () =>
    searchDispatchCandidates(pickup.lng, pickup.lat, 5),
  );
  assert.ok(found.some(({ driverId }) => driverId === driver.profileId));

  const trip = {
    pickup: { address: 'Start', ...pickup },
    destination: { address: 'End', lat: pickup.lat + 0.03, lng: pickup.lng },
  };
  const rideId = await measure('Customer ride request', async () => {
    const [estimate] = await call('/rides/estimate', customer.token, {
      pickupLat: trip.pickup.lat,
      pickupLng: trip.pickup.lng,
      dropoffLat: trip.destination.lat,
      dropoffLng: trip.destination.lng,
      vehicleType: 'Sedan',
    });
    const { ride } = await call('/rides', customer.token, {
      ...trip,
      vehicleType: 'Sedan',
      passengerCount: 1,
      estimatedFare: estimate.grandTotal,
    });
    return ride.id as string;
  });
  await measure('Payment initialization', () => call('/payments', customer.token, { rideId }));

  // Stands in for the provider's confirmation, which starts the Driver search.
  await prisma.payment.update({ where: { rideId }, data: { status: 'SUCCEEDED' } });
  const offered = received<{ rideId: string; offerId: string }>(
    driverSocket,
    'driver_offer',
    (offer) => offer.rideId === rideId,
  );
  await RidePrepaymentService.startSearchForPaidRide(rideId);
  const { offerId } = await offered;
  await measure('Ride acceptance', () =>
    call(`/driver/dispatch/offers/${offerId}/accept`, driverToken, {}),
  );

  customerSocket.emit('ride:tracking:join', { rideId });
  await received(customerSocket, 'ride:tracking:status', () => true);
  for (let step = 2; step <= UPDATES; step += 1) {
    const point = { lat: pickup.lat + step * 0.00001, lng: pickup.lng };
    const seen = received<{ sequence: number }>(
      customerSocket,
      'ride:tracking:location',
      (update) => update.sequence === step,
    );
    await measure('Real-time tracking', async () => {
      await measure('Driver location update', () => locate(driverSocket, point, new Date(), step));
      await seen;
    });
  }

  const title = `Load ${rideId}`;
  const notified = received<{ title: string }>(customerSocket, 'notification', (n) => {
    return n.title === title;
  });
  await measure('Notification delivery', async () => {
    await NotificationService.dispatch(
      { userId: customer.id, title, message: 'Load test', type: 'SYSTEM' },
      ['IN_APP', 'WEBSOCKET'],
    );
    await notified;
  });
};

const percentile = (sorted: number[], share: number): number =>
  sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * share) - 1)];

const main = async (): Promise<void> => {
  assert.notEqual(isolatedRedisDb, 0, 'this script clears its Redis database');
  await redis.flushdb();
  overrideRideConfig({ requirePaymentMethod: false, serviceAreaEnforced: false });
  overrideDispatchConfig({ initialRadiusKm: 5, maxRadiusKm: 5, offerBatchSize: 1 });
  const server = http.createServer(createApp());
  const io = initSocketServer(server);
  NotificationService.setIo(io);
  registerDomainEventSubscribers();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const crews: Part13Fixtures[] = [];
  while (crews.length * 2 < TRIPS) crews.push(await createPart13Fixtures(prisma));
  const pricing = await prisma.pricingConfig.create({
    data: {
      name: `load-${crypto.randomBytes(4).toString('hex')}`,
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
      createdBy: crews[0].driverUserId,
    },
  });
  const drivers = crews.flatMap((crew) => [
    { userId: crew.driverUserId, profileId: crew.driverProfileId },
    { userId: crew.secondDriverUserId, profileId: crew.secondDriverProfileId },
  ]);
  const startedAt = performance.now();
  const results = await Promise.allSettled(
    drivers.slice(0, TRIPS).map((driver, index) => runTrip(index, driver)),
  );
  const seconds = (performance.now() - startedAt) / 1_000;

  console.log(`\n${TRIPS} trips at the same time, ${seconds.toFixed(1)} s`);
  console.table(
    Object.fromEntries(
      [...samples].map(([workflow, durations]) => {
        const sorted = [...durations].sort((a, b) => a - b);
        const ms = (share: number): number => Math.round(percentile(sorted, share));
        return [workflow, { count: sorted.length, p50: ms(0.5), p95: ms(0.95), p99: ms(0.99) }];
      }),
    ),
  );
  const failures = results.flatMap((result) =>
    result.status === 'rejected' ? [result.reason] : [],
  );
  console.log(`${TRIPS - failures.length} trips succeeded, ${failures.length} failed`);
  for (const failure of failures.slice(0, 5)) console.error(failure);
  if (failures.length > 0 || samples.size !== 7) process.exitCode = 1;

  for (const socket of sockets) socket.close();
  const mine = { customerProfile: { userId: { in: customerIds } } };
  const rides = await prisma.ride.findMany({ where: mine, select: { id: true } });
  await purgeCancellations(
    prisma,
    rides.map(({ id }) => id),
  );
  await prisma.pricingConfig.update({ where: { id: pricing.id }, data: { status: 'ARCHIVED' } });
  await redis.flushdb();
};

main()
  .catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => process.exit());
