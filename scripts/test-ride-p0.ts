// Parts 13-14 P0 regressions. Local-only guard first: a throwaway local database, a local Redis
// (DB 14), and no real e-mail, SMS, storage or push. Run it with `npm run test:ride-p0`.
import './helpers/isolated-redis-db';
import './helpers/without-step-up';
import './helpers/local-only-env';

import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import type { RideStatus } from '@prisma/client';
import jwt from 'jsonwebtoken';
import { io as ioClient, type Socket as ClientSocket } from 'socket.io-client';
import { createApp } from '../src/app';
import prisma from '../src/config/db';
import { config } from '../src/config';
import { redis, LocationService } from '../src/utils/redis';
import { asDriverId } from '../src/types/identity';
import { initSocketServer } from '../src/sockets';
import { NotificationService } from '../src/modules/notification/notification.service';
import { EligibilityService } from '../src/modules/driver/eligibility.service';
import { UserService } from '../src/modules/user/user.service';
import { runRideMaintenance } from '../src/modules/ride/ride.maintenance.service';
import { registerDomainEventSubscribers } from '../src/modules/events/subscribers';
import { relayOutboxEvents } from '../src/modules/events/outbox.relay';
import { createPart13Fixtures, type Part13Fixtures } from './helpers/part13-fixtures';
import { mkAdmin, runner, sleep } from './helpers/kyc-fixtures';
import { asAdmin } from './helpers/admin-actor';
import {
  overrideDispatchConfig,
  overrideRideConfig,
  resetSettingOverrides,
} from './helpers/setting-overrides';
import { payForRide, recordPayment } from './helpers/prepay';

const PICKUP = { lat: 38.7742, lng: -9.1342 };
const DROPOFF = { lat: 38.7678, lng: -9.099 };

const { section, test: run, finish } = runner();
const test = async (name: string, body: () => Promise<void>): Promise<void> => {
  const limits = await redis.keys('rl:*');
  if (limits.length > 0) await redis.del(...limits);
  resetSettingOverrides();
  overrideRideConfig({ requireArrivalLocation: false, requirePaymentMethod: false });
  await run(name, body);
};

let base = '';
let adminId = '';
let adminToken = '';
const sockets: ClientSocket[] = [];

const tokenFor = async (userId: string): Promise<{ token: string; sessionId: string }> => {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  const session = await prisma.session.create({
    data: {
      userId,
      tokenHash: crypto.randomBytes(24).toString('hex'),
      expiresAt: new Date(Date.now() + 3_600_000),
      mfaVerifiedAt: new Date(),
    },
  });
  const token = jwt.sign(
    {
      sub: userId,
      role: user.role,
      sessionId: session.id,
      jti: crypto.randomUUID(),
      iatMs: Date.now(),
    },
    config.jwt.accessSecret,
    { expiresIn: '1h' },
  );
  return { token, sessionId: session.id };
};

const call = async (method: string, url: string, token: string, body?: unknown) => {
  const res = await fetch(`${base}/api/v1${url}`, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (await res.json()) as { data?: any; code?: string; message?: string };
  return {
    status: res.status,
    body: json,
    text: `${res.status} ${JSON.stringify(json).slice(0, 400)}`,
  };
};

const expectStatus = (res: { status: number; text: string }, status: number): void =>
  assert.equal(res.status, status, res.text);

const mkCustomer = async () => {
  const user = await prisma.user.create({
    data: {
      email: `p0-${crypto.randomBytes(6).toString('hex')}@deligo.test`,
      phone: `+3519${crypto.randomInt(10_000_000, 99_999_999)}`,
      firstName: 'Ride',
      lastName: 'Customer',
      role: 'CUSTOMER',
      status: 'ACTIVE',
      isEmailVerified: true,
      referralCode: `P0${crypto.randomBytes(5).toString('hex')}`.toUpperCase(),
    },
  });
  const profile =
    (await prisma.customerProfile.findUnique({ where: { userId: user.id } })) ??
    (await prisma.customerProfile.create({ data: { userId: user.id } }));
  return { userId: user.id, customerId: profile.id, ...(await tokenFor(user.id)) };
};

interface Driver {
  userId: string;
  profileId: string;
  vehicleId: string;
  operatorId: string;
  token: string;
}

/** Two eligible Drivers under one fresh Operator, each with an approved Vehicle. */
const mkCrew = async (): Promise<{ fixtures: Part13Fixtures; first: Driver; second: Driver }> => {
  const fixtures = await createPart13Fixtures(prisma);
  const driver = async (userId: string, profileId: string): Promise<Driver> => {
    const assignment = await prisma.driverVehicleAssignment.findFirstOrThrow({
      where: { driverProfileId: profileId, status: 'ACTIVE' },
    });
    return {
      userId,
      profileId,
      vehicleId: assignment.vehicleId,
      operatorId: fixtures.operatorId,
      token: (await tokenFor(userId)).token,
    };
  };
  return {
    fixtures,
    first: await driver(fixtures.driverUserId, fixtures.driverProfileId),
    second: await driver(fixtures.secondDriverUserId, fixtures.secondDriverProfileId),
  };
};

const mkRide = async (status: RideStatus, driver?: Driver) => {
  const customer = await mkCustomer();
  const ride = await prisma.ride.create({
    data: {
      rideReference: `RIDE-P0-${crypto.randomBytes(6).toString('hex')}`,
      customerId: customer.customerId,
      driverProfileId: driver?.profileId,
      vehicleId: driver?.vehicleId,
      operatorId: driver?.operatorId,
      status,
      // Part 16: the final fare is priced from backend-verified distance (the PICKUP to DROPOFF route
      // is ~10 km), so the ride must have lasted long enough for that distance to be plausible.
      startedAt: status === 'IN_PROGRESS' ? new Date(Date.now() - 25 * 60_000) : null,
      vehicleType: 'Sedan',
      pickupAddress: 'Praça do Comércio',
      pickupLatitude: PICKUP.lat,
      pickupLongitude: PICKUP.lng,
      dropoffAddress: 'Parque das Nações',
      dropoffLatitude: DROPOFF.lat,
      dropoffLongitude: DROPOFF.lng,
      estimatedFare: 12,
    },
  });
  await recordPayment(ride.id);
  return { ...ride, customer };
};

const readRide = (id: string) => prisma.ride.findUniqueOrThrow({ where: { id } });

/** Takes the ride out of play so that it cannot occupy its Driver in a later case. */
const close = (rideId: string) =>
  prisma.ride.update({ where: { id: rideId }, data: { status: 'CANCELLED' } });

const expireLicence = (profileId: string) =>
  prisma.driverProfile.update({
    where: { id: profileId },
    data: { licenseExpiresAt: new Date('2020-01-01T00:00:00Z') },
  });

const sos = async (ride: { id: string; customer: { token: string } }) => {
  const res = await call('POST', '/safety/sos', ride.customer.token, {
    rideId: ride.id,
    ...PICKUP,
  });
  expectStatus(res, 201);
  return res.body.data.alert.id as string;
};

const resolve = async (alertId: string) =>
  expectStatus(
    await call('PATCH', `/safety/sos/${alertId}/resolve`, adminToken, {
      status: 'RESOLVED',
      notes: 'checked with both parties',
    }),
    200,
  );

const assertReleased = async (rideId: string, from: Driver): Promise<void> => {
  const ride = await readRide(rideId);
  assert.notEqual(ride.driverProfileId, from.profileId, `still held, status ${ride.status}`);
};

const connect = async (token: string): Promise<ClientSocket> => {
  const socket = ioClient(base, { auth: { token }, transports: ['websocket'] });
  sockets.push(socket);
  await new Promise<void>((done, fail) => {
    socket.once('connect', () => done());
    socket.once('connect_error', fail);
  });
  return socket;
};

const joinRide = async (socket: ClientSocket, rideId: string): Promise<void> => {
  const joined = new Promise<void>((done) => socket.once('room_joined', () => done()));
  socket.emit('join_ride', { rideId });
  await joined;
};

const nextEvent = <T>(socket: ClientSocket, event: string, ms: number, match: (p: T) => boolean) =>
  new Promise<T>((done, fail) => {
    const timer = setTimeout(() => fail(new Error(`no ${event} within ${ms} ms`)), ms);
    const listener = (payload: T, ack?: (r: unknown) => void): void => {
      ack?.({ acknowledged: true });
      if (!match(payload)) return;
      clearTimeout(timer);
      socket.off(event, listener as never);
      done(payload);
    };
    socket.on(event, listener as never);
  });

const goOnline = async (driver: Driver, lat: number, lng: number): Promise<void> => {
  await EligibilityService.setAvailability(driver.userId, true);
  await LocationService.updateDriverLocation(asDriverId(driver.profileId), lng, lat);
};

async function main(): Promise<void> {
  await redis.flushdb();
  const server = http.createServer(createApp());
  const io = initSocketServer(server);
  NotificationService.setIo(io);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  registerDomainEventSubscribers();
  const admin = await mkAdmin();
  adminId = admin.id;
  adminToken = (await tokenFor(adminId)).token;
  let worker: ChildProcess | null = null;
  let workerLog = '';

  try {
    section('A1 - an SOS never strands a ride');

    await test('closing the alert returns a started ride to IN_PROGRESS, still locked', async () => {
      const { first } = await mkCrew();
      const ride = await mkRide('IN_PROGRESS', first);
      const alertId = await sos(ride);
      assert.equal((await readRide(ride.id)).status, 'EMERGENCY');
      await resolve(alertId);
      const restored = await readRide(ride.id);
      assert.equal(restored.status, 'IN_PROGRESS');
      assert.equal(restored.startedAt?.toISOString(), ride.startedAt?.toISOString());
      const cancel = await call('POST', `/rides/${ride.id}/cancel`, ride.customer.token, {
        reason: 'changed my mind',
      });
      assert.ok(cancel.status >= 400, cancel.text);
      expectStatus(
        await call('POST', `/driver/rides/${ride.id}/complete`, first.token, {
          finalDistanceKm: 4,
          finalDurationMinutes: 10,
        }),
        200,
      );
      assert.equal((await readRide(ride.id)).status, 'COMPLETED');
      // Part 16 §7.6: the Driver's 4 km is only a hint. The fare uses the backend-derived distance.
      const fare = await prisma.rideFare.findUniqueOrThrow({ where: { rideId: ride.id } });
      assert.equal(fare.distanceSource, 'ROUTING_FALLBACK');
      assert.notEqual(Number(fare.distance), 4);
    });

    await test('the ride stays in EMERGENCY while another alert is open', async () => {
      const { first } = await mkCrew();
      const ride = await mkRide('IN_PROGRESS', first);
      const one = await sos(ride);
      const two = await sos(ride);
      await resolve(one);
      assert.equal((await readRide(ride.id)).status, 'EMERGENCY');
      await resolve(two);
      assert.equal((await readRide(ride.id)).status, 'IN_PROGRESS');
      await close(ride.id);
    });

    await test('a ride not yet started returns to where it was', async () => {
      const { first } = await mkCrew();
      const ride = await mkRide('DRIVER_ARRIVED', first);
      await resolve(await sos(ride));
      assert.equal((await readRide(ride.id)).status, 'DRIVER_ARRIVED');
      await close(ride.id);
    });

    await test('maintenance restores a ride stranded by an already closed alert', async () => {
      const { first } = await mkCrew();
      const ride = await mkRide('IN_PROGRESS', first);
      const alertId = await sos(ride);
      // Closed the way it was before this fix: the alert only.
      await prisma.emergencyAlert.update({ where: { id: alertId }, data: { status: 'RESOLVED' } });
      await runRideMaintenance();
      assert.equal((await readRide(ride.id)).status, 'IN_PROGRESS');
      await close(ride.id);
    });

    section('A2 - a Driver releases only their own ride');

    await test("another Driver gets 403 and the ride is untouched; the owner's release works", async () => {
      overrideDispatchConfig({ autoReassignCases: ['DRIVER_CANCELLATION'] });
      const { first, second } = await mkCrew();
      const ride = await mkRide('DRIVER_ASSIGNED', first);
      for (const url of [`/driver/rides/${ride.id}/cancel`, `/rides/${ride.id}/cancel`]) {
        expectStatus(await call('POST', url, second.token, { reason: 'not my ride' }), 403);
      }
      const untouched = await readRide(ride.id);
      assert.deepEqual(
        [untouched.status, untouched.driverProfileId],
        ['DRIVER_ASSIGNED', first.profileId],
      );
      expectStatus(
        await call('POST', `/driver/rides/${ride.id}/cancel`, first.token, { reason: 'flat tyre' }),
        200,
      );
      await assertReleased(ride.id, first);
      await close(ride.id);
    });

    await test('a started ride answers another Driver 403, not its status', async () => {
      overrideDispatchConfig({ autoReassignCases: ['DRIVER_CANCELLATION'] });
      const { first, second } = await mkCrew();
      const ride = await mkRide('IN_PROGRESS', first);
      expectStatus(
        await call('POST', `/driver/rides/${ride.id}/cancel`, second.token, { reason: 'not mine' }),
        403,
      );
      await close(ride.id);
    });

    section('A3, A4 - driverId is DriverProfile.id (ADR-002)');

    await test('admin reassignment takes a DriverProfile id and refuses a User id', async () => {
      const { first, second } = await mkCrew();
      const ride = await mkRide('DRIVER_ASSIGNED', first);
      const byUserId = await call('POST', `/admin/rides/${ride.id}/reassign`, adminToken, {
        driverId: second.userId,
        reason: 'operational change',
      });
      expectStatus(byUserId, 403);
      assert.equal((await readRide(ride.id)).driverProfileId, first.profileId);
      expectStatus(
        await call('POST', `/admin/rides/${ride.id}/reassign`, adminToken, {
          driverId: second.profileId,
          reason: 'operational change',
        }),
        200,
      );
      assert.equal((await readRide(ride.id)).driverProfileId, second.profileId);
      await close(ride.id);
    });

    await test('live_location names the Driver by DriverProfile id', async () => {
      const { first } = await mkCrew();
      const ride = await mkRide('DRIVER_ARRIVING', first);
      const customerSocket = await connect(ride.customer.token);
      const driverSocket = await connect(first.token);
      await joinRide(customerSocket, ride.id);
      await joinRide(driverSocket, ride.id);
      const seen = nextEvent<{ driverId: string }>(
        customerSocket,
        'live_location',
        5_000,
        () => true,
      );
      driverSocket.emit('driver_location_update', PICKUP);
      assert.equal((await seen).driverId, first.profileId);
      await close(ride.id);
    });

    section('A5 - a suspended Customer may cancel a ride that has not started (ADR-005)');

    const suspendUser = (userId: string) =>
      UserService.updateUserStatus(asAdmin(adminId), userId, {
        status: 'SUSPENDED',
        reason: 'account under review',
      });

    await test('a suspended account can cancel and do nothing else', async () => {
      const { first } = await mkCrew();
      const ride = await mkRide('DRIVER_ASSIGNED', first);
      await suspendUser(ride.customer.userId);
      expectStatus(await call('GET', `/rides/${ride.id}`, ride.customer.token), 401);
      expectStatus(await call('GET', '/rides', ride.customer.token), 401);
      expectStatus(await call('POST', '/rides', ride.customer.token, {}), 401);
      await assert.rejects(connect(ride.customer.token));
      expectStatus(
        await call('POST', `/rides/${ride.id}/cancel`, ride.customer.token, {
          reason: 'cannot travel',
        }),
        200,
      );
      assert.equal((await readRide(ride.id)).status, 'CANCELLED');
    });

    await test('a suspended account cannot cancel a ride in progress', async () => {
      const { first } = await mkCrew();
      const ride = await mkRide('IN_PROGRESS', first);
      await suspendUser(ride.customer.userId);
      const res = await call('POST', `/rides/${ride.id}/cancel`, ride.customer.token, {
        reason: 'cannot travel',
      });
      assert.ok(res.status >= 400, res.text);
      assert.equal((await readRide(ride.id)).status, 'IN_PROGRESS');
      await close(ride.id);
    });

    await test("a suspended account cannot cancel another Customer's ride", async () => {
      const { first } = await mkCrew();
      const ride = await mkRide('DRIVER_ASSIGNED', first);
      const other = await mkCustomer();
      await suspendUser(other.userId);
      expectStatus(
        await call('POST', `/rides/${ride.id}/cancel`, other.token, { reason: 'not my ride' }),
        403,
      );
      await close(ride.id);
    });

    await test('a session ended before the suspension, and a suspended Driver, get nothing', async () => {
      const { first } = await mkCrew();
      const ride = await mkRide('DRIVER_ASSIGNED', first);
      const loggedOut = await tokenFor(ride.customer.userId);
      await prisma.session.update({
        where: { id: loggedOut.sessionId },
        data: { isRevoked: true, revokedReason: 'LOGGED_OUT' },
      });
      await suspendUser(ride.customer.userId);
      expectStatus(
        await call('POST', `/rides/${ride.id}/cancel`, loggedOut.token, { reason: 'stale token' }),
        401,
      );
      await suspendUser(first.userId);
      expectStatus(
        await call('POST', `/rides/${ride.id}/cancel`, first.token, { reason: 'suspended' }),
        401,
      );
      await close(ride.id);
    });

    await test('after reactivation the old token stays dead', async () => {
      const { first } = await mkCrew();
      const ride = await mkRide('DRIVER_ASSIGNED', first);
      await suspendUser(ride.customer.userId);
      await UserService.updateUserStatus(asAdmin(adminId), ride.customer.userId, {
        status: 'ACTIVE',
        reason: 'review finished',
      });
      expectStatus(
        await call('POST', `/rides/${ride.id}/cancel`, ride.customer.token, {
          reason: 'old token',
        }),
        401,
      );
      await close(ride.id);
    });

    await test('a suspension through customer management still allows the cancel', async () => {
      const { first } = await mkCrew();
      const ride = await mkRide('DRIVER_ASSIGNED', first);
      const profile = await prisma.customerProfile.findUniqueOrThrow({
        where: { id: ride.customer.customerId },
      });
      expectStatus(
        await call('POST', `/admin/customers/${profile.id}/suspend`, adminToken, {
          reasonCode: 'ADMIN_OTHER',
          version: profile.version,
        }),
        200,
      );
      expectStatus(
        await call('POST', `/rides/${ride.id}/cancel`, ride.customer.token, {
          reason: 'cannot travel',
        }),
        200,
      );
    });

    section('A6 - any loss of eligibility releases a ride not yet started');

    await test('maintenance releases a ride when the licence has expired', async () => {
      const { first } = await mkCrew();
      const ride = await mkRide('DRIVER_ASSIGNED', first);
      await expireLicence(first.profileId);
      await runRideMaintenance();
      await assertReleased(ride.id, first);
      await close(ride.id);
    });

    await test('the eligibility event releases it as well', async () => {
      const { first } = await mkCrew();
      const ride = await mkRide('DRIVER_ARRIVING', first);
      await expireLicence(first.profileId);
      await EligibilityService.observeDriverByProfileId(first.profileId, 'USER_STATUS_CHANGE');
      for (let i = 0; i < 20 && (await readRide(ride.id)).driverProfileId; i += 1) {
        await relayOutboxEvents(200);
        await sleep(100);
      }
      await assertReleased(ride.id, first);
      await close(ride.id);
    });

    await test('a ride cannot start once the Driver is ineligible, and is released', async () => {
      const { first } = await mkCrew();
      const ride = await mkRide('DRIVER_ARRIVED', first);
      await expireLicence(first.profileId);
      const res = await call('POST', `/driver/rides/${ride.id}/start`, first.token, PICKUP);
      expectStatus(res, 403);
      assert.equal(res.body.code, 'DRIVER_NOT_ELIGIBLE', res.text);
      assert.notEqual((await readRide(ride.id)).status, 'IN_PROGRESS');
      await assertReleased(ride.id, first);
      await close(ride.id);
    });

    await test("an eligible Driver no longer on the ride's Vehicle is released", async () => {
      const { first, second } = await mkCrew();
      // Still fully eligible, but the ride was taken with a Vehicle they are not assigned to.
      const ride = await mkRide('DRIVER_ASSIGNED', { ...first, vehicleId: second.vehicleId });
      await runRideMaintenance();
      await assertReleased(ride.id, first);
      await close(ride.id);
    });

    await test('a Driver whose Vehicle assignment ended is released', async () => {
      const { first } = await mkCrew();
      const ride = await mkRide('DRIVER_ASSIGNED', first);
      await prisma.driverVehicleAssignment.updateMany({
        where: { driverProfileId: first.profileId, status: 'ACTIVE' },
        data: { status: 'TERMINATED', terminatedAt: new Date(), terminationReason: 'test' },
      });
      await runRideMaintenance();
      await assertReleased(ride.id, first);
      await close(ride.id);
    });

    await test('an eligible Driver keeps the ride and can start it', async () => {
      const { first } = await mkCrew();
      const ride = await mkRide('DRIVER_ARRIVED', first);
      await runRideMaintenance();
      assert.equal((await readRide(ride.id)).driverProfileId, first.profileId);
      expectStatus(await call('POST', `/driver/rides/${ride.id}/start`, first.token, PICKUP), 200);
      await close(ride.id);
    });

    await test('a ride in progress is never touched', async () => {
      const { first } = await mkCrew();
      const ride = await mkRide('IN_PROGRESS', first);
      await expireLicence(first.profileId);
      await runRideMaintenance();
      const after = await readRide(ride.id);
      assert.deepEqual([after.status, after.driverProfileId], ['IN_PROGRESS', first.profileId]);
      await close(ride.id);
    });

    section('B1 - what the worker process emits reaches clients on the API');

    await test('a follow-up offer and a status update raised by the worker are received', async () => {
      // Only the two Drivers below are available.
      await redis.flushdb();
      await prisma.driverProfile.updateMany({ data: { isAvailable: false } });
      await prisma.ride.updateMany({
        where: { status: { in: ['SEARCHING', 'REQUESTED'] } },
        data: { status: 'CANCELLED' },
      });
      overrideDispatchConfig({ offerTimeoutSeconds: 5, offerBatchSize: 1, retryDelaySeconds: 0 });
      const { first, second } = await mkCrew();
      await goOnline(first, PICKUP.lat, PICKUP.lng);
      await goOnline(second, PICKUP.lat + 0.01, PICKUP.lng);
      const firstSocket = await connect(first.token);
      const secondSocket = await connect(second.token);

      // A ride for the worker's maintenance job to move: EMERGENCY with its alert already closed.
      const parked = await mkRide('IN_PROGRESS', (await mkCrew()).first);
      const alertId = await sos(parked);
      const watcher = await connect(parked.customer.token);
      await joinRide(watcher, parked.id);

      const customer = await mkCustomer();
      const firstOffer = nextEvent<{ rideId: string }>(
        firstSocket,
        'driver_offer',
        15_000,
        () => true,
      );
      const estimate = await call('POST', '/rides/estimate', customer.token, {
        pickupLat: PICKUP.lat,
        pickupLng: PICKUP.lng,
        dropoffLat: DROPOFF.lat,
        dropoffLng: DROPOFF.lng,
        vehicleType: 'Sedan',
      });
      expectStatus(estimate, 200);
      const quote = (estimate.body.data.estimates ?? estimate.body.data).find(
        (entry: { vehicleType: string }) => entry.vehicleType === 'Sedan',
      );
      const created = await call('POST', '/rides', customer.token, {
        pickup: { address: 'Praça do Comércio', ...PICKUP },
        destination: { address: 'Parque das Nações', ...DROPOFF },
        vehicleType: 'Sedan',
        passengerCount: 1,
        estimatedFare: quote.grandTotal,
      });
      expectStatus(created, 201);
      const rideId = created.body.data.ride.id as string;
      await payForRide(rideId);
      assert.equal((await firstOffer).rideId, rideId);

      // From here on, only the worker process can produce the next offer and the restore.
      const secondOffer = nextEvent<{ rideId: string }>(
        secondSocket,
        'driver_offer',
        90_000,
        (p) => p.rideId === rideId,
      );
      const status = nextEvent<{ rideId: string; status: string }>(
        watcher,
        'ride_status_updated',
        90_000,
        (p) => p.rideId === parked.id,
      );
      secondOffer.catch(() => undefined);
      status.catch(() => undefined);
      await prisma.emergencyAlert.update({ where: { id: alertId }, data: { status: 'RESOLVED' } });
      worker = spawn(
        process.execPath,
        [
          '-r',
          'ts-node/register/transpile-only',
          path.join('scripts', 'helpers', 'guarded-worker.ts'),
        ],
        {
          env: { ...process.env, DISPATCH_MAINTENANCE_INTERVAL_SECONDS: '1' },
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      );
      for (const stream of [worker.stdout, worker.stderr]) {
        stream?.on('data', (chunk: Buffer) => (workerLog += chunk.toString()));
      }

      await secondOffer;
      assert.equal((await status).status, 'IN_PROGRESS');
      await sleep(500);
      const offer = await prisma.rideOffer.findFirstOrThrow({
        where: { rideId, driverProfileId: second.profileId },
      });
      assert.equal(offer.deliveryStatus, 'ACKNOWLEDGED');
      await close(rideId);
      await close(parked.id);
    });
  } finally {
    (worker as ChildProcess | null)?.kill('SIGKILL');
    if (process.env.P0_WORKER_LOG) process.stdout.write(workerLog.slice(-4_000));
    for (const socket of sockets) socket.close();
    server.closeAllConnections?.();
    server.close();
  }
}

main()
  .then(async () => {
    const code = finish();
    await prisma.$disconnect().catch(() => undefined);
    redis.disconnect();
    process.exit(code);
  })
  .catch(async (err) => {
    console.error(err);
    await prisma.$disconnect().catch(() => undefined);
    redis.disconnect();
    process.exit(1);
  });
