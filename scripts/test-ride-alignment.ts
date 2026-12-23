// Local-only guard first: a throwaway local database, a local Redis (DB 14), and no real e-mail,
// SMS, storage or push. Run it with `npm run test:ride-alignment`.
import './helpers/isolated-redis-db';
import './helpers/without-step-up';
import './helpers/local-only-env';

// Retired by ADR-015. Setting it, even before the configuration loads, must change nothing.
process.env.RIDE_ALLOW_CUSTOMER_CANCEL_IN_PROGRESS = 'true';

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { RideStatus } from '@prisma/client';
import jwt from 'jsonwebtoken';
import { createApp } from '../src/app';
import prisma from '../src/config/db';
import { redis } from '../src/utils/redis';
import { config } from '../src/config';
import { UserService } from '../src/modules/user/user.service';
import { cancelRide } from '../src/modules/ride/ride.cancellation.service';
import { releaseRideAssignmentForReassignment } from '../src/modules/ride/ride.assignment.service';
import { completeRide, startRide } from '../src/modules/ride/ride.operation.service';
import { releaseRidesOfIneligibleDrivers } from '../src/modules/ride/ride.suspension.service';
import { enqueueDispatchEvent } from '../src/modules/dispatch/dispatch.events';
import { DISPATCH_EVENT_NAMES, RIDE_EVENT_NAMES } from '../src/modules/events/domain-events';
import {
  DOMAIN_EVENT_STREAM,
  OUTBOX_MAX_ATTEMPTS,
  relayOutboxEvents,
  setDomainEventTransport,
} from '../src/modules/events/outbox.relay';
import { registerDomainEventSubscribers } from '../src/modules/events/subscribers';
import { enqueueOutboxEvent } from '../src/utils/outbox';
import { createPart13Fixtures, type Part13Fixtures } from './helpers/part13-fixtures';
import { mkAdmin, runner, sleep } from './helpers/kyc-fixtures';
import { asAdmin } from './helpers/admin-actor';
import { recordPayment } from './helpers/prepay';

/** M8 - the in-progress lock (ADR-015), suspension mid-ride (ADR-005) and the platform outbox. */

const { section, test: run, finish } = runner();
const test = async (name: string, body: () => Promise<void>): Promise<void> => {
  const limits = await redis.keys('rl:*');
  if (limits.length > 0) await redis.del(...limits);
  await run(name, body);
};

const SECRET_TEXT = 'Rua Augusta 12, call me on +351 912 000 000';

let base = '';
let adminId = '';
let adminToken = '';

const tokenFor = async (userId: string): Promise<string> => {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  const session = await prisma.session.create({
    data: {
      userId,
      tokenHash: crypto.randomBytes(24).toString('hex'),
      expiresAt: new Date(Date.now() + 3_600_000),
      // An administrator's session is only accepted once its second factor has been checked.
      mfaVerifiedAt: new Date(),
    },
  });
  return jwt.sign(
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
};

const patch = async (url: string, method: string, body: unknown): Promise<void> => {
  const res = await fetch(`${base}/api/v1${url}`, {
    method,
    headers: { authorization: `Bearer ${adminToken}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  assert.equal(res.status, 200, await res.text());
};

const mkCustomer = async () => {
  const user = await prisma.user.create({
    data: {
      email: `m8-${crypto.randomBytes(6).toString('hex')}@deligo.test`,
      role: 'CUSTOMER',
      status: 'ACTIVE',
      isEmailVerified: true,
      referralCode: `M8${crypto.randomBytes(5).toString('hex')}`.toUpperCase(),
    },
  });
  const profile =
    (await prisma.customerProfile.findUnique({ where: { userId: user.id } })) ??
    (await prisma.customerProfile.create({ data: { userId: user.id } }));
  return { userId: user.id, customerId: profile.id };
};

interface Crew {
  fixtures: Part13Fixtures;
  driverId: string;
  driverUserId: string;
  vehicleId: string;
}

/** A fresh Operator with an eligible Driver and Vehicle. */
const mkCrew = async (): Promise<Crew> => {
  const fixtures = await createPart13Fixtures(prisma);
  const assignment = await prisma.driverVehicleAssignment.findFirstOrThrow({
    where: { driverProfileId: fixtures.driverProfileId, status: 'ACTIVE' },
  });
  return {
    fixtures,
    driverId: fixtures.driverProfileId,
    driverUserId: fixtures.driverUserId,
    vehicleId: assignment.vehicleId,
  };
};

const mkRide = async (status: RideStatus, crew?: Crew) => {
  const customer = await mkCustomer();
  const ride = await prisma.ride.create({
    data: {
      rideReference: `RIDE-M8-${crypto.randomBytes(6).toString('hex')}`,
      customerId: customer.customerId,
      driverProfileId: crew?.driverId,
      vehicleId: crew?.vehicleId,
      operatorId: crew?.fixtures.operatorId,
      status,
      vehicleType: 'Sedan',
      pickupAddress: 'Praça do Comércio',
      pickupLatitude: 38.7075,
      pickupLongitude: -9.1364,
      dropoffAddress: 'Parque das Nações',
      dropoffLatitude: 38.7633,
      dropoffLongitude: -9.095,
      estimatedFare: 12,
      startedAt: status === 'IN_PROGRESS' ? new Date(Date.now() - 600_000) : null,
      completedAt: status === 'COMPLETED' ? new Date() : null,
    },
  });
  await recordPayment(ride.id);
  return { ...ride, customerUserId: customer.userId };
};

const readRide = (id: string) => prisma.ride.findUniqueOrThrow({ where: { id } });
const eventsOf = (aggregateId: string, eventName?: string) =>
  prisma.outboxEvent.findMany({
    where: { aggregateId, eventName },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
const payloadOf = (event: { payload: unknown }) => event.payload as Record<string, unknown>;

/** Relays until nothing is due. */
const drain = async (): Promise<number> => {
  let published = 0;
  for (;;) {
    const cycle = await relayOutboxEvents(200);
    published += cycle.published;
    if (cycle.published + cycle.failed === 0) return published;
  }
};

/** Eligibility is re-evaluated off the request, so wait for its event and then deliver it. */
const eventually = async (check: () => Promise<boolean>): Promise<void> => {
  const deadline = Date.now() + 10_000;
  for (;;) {
    await drain();
    if (await check()) return;
    assert.ok(Date.now() < deadline, 'the expected effect never happened');
    await sleep(200);
  }
};

const released = (rideId: string) => async (): Promise<boolean> =>
  (await readRide(rideId)).driverProfileId === null;

const assertReleased = async (rideId: string): Promise<void> => {
  const ride = await readRide(rideId);
  assert.equal(ride.driverProfileId, null);
  assert.equal(ride.vehicleId, null);
  assert.ok(['SEARCHING', 'NO_DRIVER_FOUND'].includes(ride.status), ride.status);
};

/** Frees the Driver for the next case, whatever dispatch did with the released ride. */
const close = (rideId: string) =>
  prisma.ride.update({ where: { id: rideId }, data: { status: 'CANCELLED' } });

async function main(): Promise<void> {
  const server = createApp().listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const admin = await mkAdmin();
  adminId = admin.id;
  adminToken = await tokenFor(adminId);
  const crew = await mkCrew();

  section('In progress (ADR-015)');

  await test('neither the Customer nor the Driver can cancel a ride in progress', async () => {
    const ride = await mkRide('IN_PROGRESS', crew);
    for (const [actorType, userId] of [
      ['CUSTOMER', ride.customerUserId],
      ['DRIVER', crew.driverUserId],
    ] as const) {
      await assert.rejects(
        cancelRide({
          rideId: ride.id,
          actor: { id: userId, role: actorType },
          actorType,
          reason: 'changed my mind',
        }),
        /cannot cancel a ride in status IN_PROGRESS/,
      );
    }
    for (const role of ['DRIVER', 'SYSTEM', 'ADMIN'] as const) {
      await assert.rejects(
        releaseRideAssignmentForReassignment({
          rideId: ride.id,
          actor: { id: null, role },
          reason: 'let go',
        }),
      );
    }
    const after = await readRide(ride.id);
    assert.deepEqual([after.status, after.driverProfileId], ['IN_PROGRESS', crew.driverId]);
    assert.equal((await eventsOf(ride.id, 'ride.cancelled')).length, 0);
    await close(ride.id);
  });

  section('Canonical events (Platform Event Catalogue)');

  await test('every published name is in the catalogue', async () => {
    const docs = path.join(__dirname, '../docs/backend/tvde');
    const read = (file: string): string => fs.readFileSync(path.join(docs, file), 'utf8');
    const catalogue = read('00C – Platform Event Catalogue – TVDE Backend.md');
    // Customer events are listed there as `customer.*`, named by their owning specification.
    const customers = read('Part 26 – Customer Management.md');
    assert.ok(catalogue.includes('`customer.*`'));
    const names = [
      ...Object.values(RIDE_EVENT_NAMES),
      ...Object.values(DISPATCH_EVENT_NAMES),
      'dispatch.assigned',
      'driver.eligibility.changed',
      'driver.account.status.changed',
      'driver.registration.status.changed',
      'customer.registered',
      'customer.status.changed',
    ];
    for (const name of names) {
      assert.match(name, /^[a-z]+(\.[a-z_]+)+$/);
      const source = name.startsWith('customer.') ? customers : catalogue;
      assert.ok(source.includes(name), `${name} is not in the catalogue`);
    }
  });

  await test('a cancellation publishes ride.cancelled with codes and ids, no free text', async () => {
    const ride = await mkRide('DRIVER_ASSIGNED', crew);
    await cancelRide({
      rideId: ride.id,
      actor: { id: ride.customerUserId, role: 'CUSTOMER' },
      actorType: 'CUSTOMER',
      reason: SECRET_TEXT,
      note: SECRET_TEXT,
    });
    const events = await eventsOf(ride.id, 'ride.cancelled');
    assert.equal(events.length, 1);
    const payload = payloadOf(events[0]);
    assert.deepEqual(
      [payload.rideId, payload.customerId, payload.actorType, payload.terminationType],
      [ride.id, ride.customerId, 'CUSTOMER', 'NORMAL'],
    );
    assert.equal(events[0].actorType, 'CUSTOMER');
    assert.equal(events[0].actorId, ride.customerUserId);
    assert.ok(!JSON.stringify(payload).includes('912'), JSON.stringify(payload));
  });

  await test('starting and completing publish ride.started and ride.completed once', async () => {
    const ride = await mkRide('DRIVER_ARRIVED', crew);
    await startRide({ driverUserId: crew.driverUserId, rideId: ride.id });
    await completeRide({
      driverUserId: crew.driverUserId,
      rideId: ride.id,
      finalDistanceKm: 7,
      finalDurationMinutes: 15,
    });
    const names = (await eventsOf(ride.id)).map((event) => event.eventName);
    assert.equal(names.filter((name) => name === 'ride.started').length, 1, names.join());
    assert.equal(names.filter((name) => name === 'ride.completed').length, 1, names.join());
    const [completed] = await eventsOf(ride.id, 'ride.completed');
    assert.equal(payloadOf(completed).driverId, crew.driverId);
  });

  await test('a dispatch event is mirrored once, in the transaction that records it', async () => {
    const ride = await mkRide('SEARCHING');
    const input = {
      eventType: 'DISPATCH_STARTED' as const,
      rideId: ride.id,
      idempotencyKey: `m8:${ride.id}`,
      payload: { reason: SECRET_TEXT },
    };
    await prisma.$transaction((tx) => enqueueDispatchEvent(tx, input));
    await prisma.$transaction((tx) => enqueueDispatchEvent(tx, input));
    const events = await eventsOf(ride.id, 'dispatch.started');
    assert.equal(events.length, 1);
    assert.ok(!JSON.stringify(events[0].payload).includes('912'));

    await assert.rejects(
      prisma.$transaction(async (tx) => {
        await enqueueDispatchEvent(tx, { ...input, idempotencyKey: `m8:${ride.id}:rolled-back` });
        throw new Error('roll back');
      }),
    );
    assert.equal((await eventsOf(ride.id, 'dispatch.started')).length, 1);
  });

  await test('a new Customer and a status change are events', async () => {
    const customer = await mkCustomer();
    const [registered] = await eventsOf(customer.customerId, 'customer.registered');
    assert.equal(payloadOf(registered).userId, customer.userId);
    await UserService.updateUserStatus(asAdmin(adminId), customer.userId, {
      status: 'SUSPENDED',
      // Free text that the audit log accepts; it must still stay out of every event.
      reason: 'Complaint about Rua Augusta',
    });
    const rows = await eventsOf(customer.customerId);
    assert.ok(!JSON.stringify(rows.map((row) => row.payload)).includes('Rua Augusta'));
  });

  section('Relay (at least once)');

  const insertEvents = async (count: number): Promise<string> => {
    const aggregateId = crypto.randomUUID();
    for (let i = 0; i < count; i += 1) {
      await prisma.$transaction((tx) =>
        enqueueOutboxEvent(tx, {
          eventName: 'ride.requested',
          aggregateType: 'RIDE',
          aggregateId,
          payload: { rideId: aggregateId, n: i },
        }),
      );
    }
    return aggregateId;
  };

  await test('due events reach the stream and are marked PUBLISHED', async () => {
    const aggregateId = await insertEvents(3);
    await drain();
    const rows = await eventsOf(aggregateId);
    assert.deepEqual(
      rows.map((row) => [row.status, row.attempts, row.publishedAt !== null]),
      [1, 2, 3].map(() => ['PUBLISHED', 1, true]),
    );
    const stream = await redis.xrevrange(DOMAIN_EVENT_STREAM, '+', '-', 'COUNT', 500);
    const sent = new Set(stream.map(([, fields]) => fields[fields.indexOf('eventId') + 1]));
    for (const row of rows) assert.ok(sent.has(row.id), `${row.id} is not on the stream`);
    assert.equal(await prisma.outboxEvent.count({ where: { status: 'PENDING' } }), 0);
  });

  await test('a row written under another database time zone is due at once', async () => {
    const id = crypto.randomUUID();
    await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL timezone = 'Asia/Dhaka'`);
      await tx.$executeRaw`
        INSERT INTO "outbox_events" ("id", "eventName", "aggregateType", "aggregateId", "payload")
        VALUES (${id}, 'ride.requested', 'RIDE', ${id}, '{}'::jsonb)`;
    });
    await drain();
    assert.equal(
      (await prisma.outboxEvent.findUniqueOrThrow({ where: { id } })).status,
      'PUBLISHED',
    );
  });

  await test('a failed delivery is retried later, parked as FAILED, then tried again', async () => {
    const aggregateId = await insertEvents(1);
    const read = async () => (await eventsOf(aggregateId))[0];
    const due = async (attempts?: number) =>
      prisma.outboxEvent.updateMany({
        where: { aggregateId },
        data: { availableAt: new Date(Date.now() - 1_000), attempts },
      });
    setDomainEventTransport(async () => {
      throw new Error('broker is down');
    });
    try {
      assert.deepEqual(await relayOutboxEvents(), { published: 0, failed: 1 });
      let row = await read();
      assert.deepEqual([row.status, row.attempts, row.lastError], ['PENDING', 1, 'broker is down']);
      assert.ok(row.availableAt.getTime() > Date.now());
      assert.deepEqual(await relayOutboxEvents(), { published: 0, failed: 0 });

      await due(OUTBOX_MAX_ATTEMPTS - 1);
      assert.deepEqual(await relayOutboxEvents(), { published: 0, failed: 1 });
      row = await read();
      assert.deepEqual([row.status, row.attempts], ['FAILED', OUTBOX_MAX_ATTEMPTS]);
      assert.equal(row.publishedAt, null);
      assert.deepEqual(await relayOutboxEvents(), { published: 0, failed: 0 });
    } finally {
      setDomainEventTransport(null);
    }
    await due();
    assert.deepEqual(await relayOutboxEvents(), { published: 1, failed: 0 });
    assert.deepEqual([(await read()).status, (await read()).attempts], ['PUBLISHED', 1]);
  });

  await test('concurrent relays deliver each event exactly once', async () => {
    await drain();
    const aggregateId = await insertEvents(30);
    const delivered: string[] = [];
    setDomainEventTransport(async (event) => {
      await sleep(5);
      delivered.push(event.eventId);
    });
    try {
      await Promise.all([relayOutboxEvents(15), relayOutboxEvents(15), relayOutboxEvents(15)]);
      await drain();
    } finally {
      setDomainEventTransport(null);
    }
    const rows = await eventsOf(aggregateId);
    assert.equal(delivered.length, 30);
    assert.deepEqual(delivered.sort(), rows.map((row) => row.id).sort());
  });

  section('Suspension before the ride starts (ADR-005)');

  registerDomainEventSubscribers();
  await drain();

  await test('a suspended Driver is released from a ride that has not started', async () => {
    const own = await mkCrew();
    const ride = await mkRide('DRIVER_ARRIVING', own);
    const profile = await prisma.driverProfile.findUniqueOrThrow({ where: { id: own.driverId } });
    await patch(`/admin/drivers/${own.driverId}/account/suspend`, 'POST', {
      reasonCode: 'ADMIN_OTHER',
      expectedVersion: profile.version,
    });
    await eventually(released(ride.id));
    await assertReleased(ride.id);
    assert.equal(
      await prisma.rideStatusHistory.count({ where: { rideId: ride.id, newStatus: 'CANCELLED' } }),
      0,
    );
    // Delivering again, or asking again, does nothing more.
    assert.deepEqual(await releaseRidesOfIneligibleDrivers([own.driverId]), []);
  });

  await test('the same suspension leaves a ride in progress alone', async () => {
    const own = await mkCrew();
    const ride = await mkRide('IN_PROGRESS', own);
    await UserService.updateUserStatus(asAdmin(adminId), own.driverUserId, {
      status: 'SUSPENDED',
      reason: 'suspended mid-ride',
    });
    await sleep(500);
    await drain();
    assert.deepEqual(await releaseRidesOfIneligibleDrivers([own.driverId]), []);
    const after = await readRide(ride.id);
    assert.deepEqual([after.status, after.driverProfileId], ['IN_PROGRESS', own.driverId]);
    // It is completed by the suspended Driver, never cancelled by the platform.
    await completeRide({ driverUserId: own.driverUserId, rideId: ride.id });
    assert.equal((await readRide(ride.id)).status, 'COMPLETED');
  });

  await test('a suspended User is released', async () => {
    const own = await mkCrew();
    const ride = await mkRide('DRIVER_ASSIGNED', own);
    await UserService.updateUserStatus(asAdmin(adminId), own.driverUserId, {
      status: 'SUSPENDED',
      reason: 'account suspended',
    });
    await eventually(released(ride.id));
    await assertReleased(ride.id);
  });

  await test('a suspended Vehicle releases its ride', async () => {
    const own = await mkCrew();
    const ride = await mkRide('DRIVER_ARRIVED', own);
    await patch(`/vehicles/${own.vehicleId}/suspend`, 'PATCH', { reason: 'brake defect' });
    await eventually(released(ride.id));
    await assertReleased(ride.id);
    await close(ride.id);
  });

  await test('a suspended Operator releases its rides', async () => {
    const own = await mkCrew();
    const ride = await mkRide('DRIVER_ASSIGNED', own);
    const operator = await prisma.tvdeOperator.findUniqueOrThrow({
      where: { id: own.fixtures.operatorId },
    });
    await UserService.updateUserStatus(asAdmin(adminId), operator.userId, {
      status: 'SUSPENDED',
      reason: 'licence under review',
    });
    await eventually(released(ride.id));
    await assertReleased(ride.id);
  });

  await test('an expired licence releases a ride that has not started (Part 13 §6.5)', async () => {
    const own = await mkCrew();
    const ride = await mkRide('DRIVER_ASSIGNED', own);
    await prisma.driverProfile.update({
      where: { id: own.driverId },
      data: { licenseExpiresAt: new Date('2020-01-01T00:00:00Z') },
    });
    assert.deepEqual(await releaseRidesOfIneligibleDrivers([own.driverId]), [ride.id]);
    await assertReleased(ride.id);
  });

  server.close();
}

main()
  .then(async () => {
    const code = finish();
    await prisma.$disconnect();
    redis.disconnect();
    process.exit(code);
  })
  .catch(async (err) => {
    console.error(err);
    await prisma.$disconnect();
    process.exit(1);
  });
