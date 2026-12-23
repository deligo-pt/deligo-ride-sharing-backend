/**
 * Part 15 — Real-Time Location Tracking System regression suite.
 *
 * Covers GPS ingestion/validation/ordering, Redis cache/TTL/failure/reconciliation, Part 14 GEO
 * integration, Socket.IO auth/rooms/revocation/multi-instance fan-out, geofence verification,
 * history/dedupe/retention, RBAC/audit, monitoring and background maintenance.
 *
 * Needs a LOCAL throwaway PostgreSQL database and local Redis (see scripts/helpers/local-only-env.ts).
 * Everything it creates is isolated by a unique run prefix.
 *
 * Run: `npm run test:part15`
 */
import './helpers/isolated-redis-db';
import './helpers/without-step-up';
import './helpers/local-only-env';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import jwt from 'jsonwebtoken';
import { io as ioClient, type Socket as ClientSocket } from 'socket.io-client';
import type { AddressInfo } from 'node:net';
import type { User as UserRow, UserRole } from '@prisma/client';
import { grantAdminPermissions } from './helpers/admin-permissions';
import { verifiedCompliance } from './helpers/compliance-fixtures';

/** A user row as the app's Prisma client returns it: `fid` is omitted unless selected. */
type User = Omit<UserRow, 'fid'>;

/* eslint-disable @typescript-eslint/no-require-imports -- app must load after the test env */
const { createApp } = require('../src/app') as typeof import('../src/app');
const prisma = (require('../src/config/db') as typeof import('../src/config/db')).default;
const { config } = require('../src/config') as typeof import('../src/config');
const {
  redis,
  ACTIVE_DRIVERS_GEO_KEY,
  DriverAvailabilityService,
  driverHeartbeatKey,
} = require('../src/utils/redis') as typeof import('../src/utils/redis');
const { asDriverId } = require('../src/types/identity') as typeof import('../src/types/identity');
const { resetSettingOverrides, overrideLocationConfig } =
  require('./helpers/setting-overrides') as typeof import('./helpers/setting-overrides');
const { NotificationService } = require('../src/modules/notification/notification.service') as typeof import('../src/modules/notification/notification.service');
const { initSocketServer } = require('../src/sockets') as typeof import('../src/sockets');
const { createSocketPublisher } = require('../src/sockets/socket.redis') as typeof import('../src/sockets/socket.redis');
const { LocationTrackingService } = require('../src/modules/location/location.tracking.service') as typeof import('../src/modules/location/location.tracking.service');
const { LocationGeofenceService } = require('../src/modules/location/location.geofence.service') as typeof import('../src/modules/location/location.geofence.service');
const { LocationCacheService } = require('../src/modules/location/location.cache.service') as typeof import('../src/modules/location/location.cache.service');
const { LocationHistoryService } = require('../src/modules/location/location.history.service') as typeof import('../src/modules/location/location.history.service');
const { runLocationMaintenance } = require('../src/modules/location/location.maintenance.service') as typeof import('../src/modules/location/location.maintenance.service');
const { LocationMetrics, logLocation } = require('../src/modules/location/location.observability') as typeof import('../src/modules/location/location.observability');

const PICKUP = { lat: 38.7742, lng: -9.1342 };
const DROP_OFF = { lat: 38.7678, lng: -9.099 };
const DAY = 86_400_000;
const FUTURE = new Date(Date.now() + 365 * DAY);
const PAST = new Date(Date.now() - DAY);

const RUN = crypto.randomBytes(4).toString('hex');
let seq = 0;
let base = '';
let socketServer: ReturnType<typeof initSocketServer>;
let httpServer: http.Server;
let passed = 0;
const userIds: string[] = [];
const profileIds: string[] = [];
const customerProfileIds: string[] = [];
const rideIds: string[] = [];
const operatorIds: string[] = [];
const vehicleIds: string[] = [];
const assignmentIds: string[] = [];
const associationIds: string[] = [];
const geofenceIds: string[] = [];
const socketsToClose: ClientSocket[] = [];

const next = (prefix: string): string => `${prefix}-${RUN}-${++seq}`.toUpperCase();

const test = async (name: string, body: () => Promise<void>): Promise<void> => {
  resetSettingOverrides();
  await redis.flushdb().catch(() => undefined);
  try {
    await body();
  } finally {
    resetSettingOverrides();
  }
  passed += 1;
  console.log(`✓ ${name}`);
};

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
    { algorithm: 'HS256', expiresIn: 600 },
  );
};

const makeUser = async (
  role: UserRole,
  label: string,
  options: { status?: 'ACTIVE' | 'SUSPENDED' | 'DEACTIVATED' } = {},
): Promise<User> => {
  const id = next(`${role}-${label}`);
  const user = await prisma.user.create({
    data: {
      email: `${id.toLowerCase()}@deligo.test`,
      phone: `+3519${crypto.randomInt(10_000_000, 99_999_999)}`,
      firstName: 'Part15',
      lastName: id,
      role,
      status: options.status ?? 'ACTIVE',
      isEmailVerified: true,
      referralCode: `P15${crypto.randomBytes(5).toString('hex')}`.toUpperCase(),
    },
  });
  userIds.push(user.id);
  return user;
};

const makeCustomer = async (label = 'customer') => {
  const user = await makeUser('CUSTOMER', label);
  const profile = await prisma.customerProfile.create({
    data: { userId: user.id, accountStatus: 'ACTIVE', firstName: 'Part15', lastName: label },
  });
  customerProfileIds.push(profile.id);
  return { user, profile, token: await tokenFor(user) };
};

const makeOperator = async (label: string) => {
  const owner = await makeUser('TVDE_OPERATOR', `${label}-op`);
  const operator = await prisma.tvdeOperator.create({
    data: {
      userId: owner.id,
      tradingName: next(`${label} Operator`),
      imtLicenceNumber: next('IMT-P15-OP'),
      licenceIssuedAt: PAST,
      licenceExpiresAt: FUTURE,
      status: 'APPROVED',
      submittedAt: new Date(),
      reviewedAt: new Date(),
    },
  });
  operatorIds.push(operator.id);
  return { user: owner, operator, token: await tokenFor(owner) };
};

interface DriverFixture {
  user: User;
  profileId: string;
  token: string;
  operatorId: string;
  vehicleId: string;
}

const makeDriver = async (
  label: string,
  operatorId: string,
  options: { online?: boolean } = {},
): Promise<DriverFixture> => {
  const user = await makeUser('DRIVER', label);
  const online = options.online ?? true;
  const profile = await prisma.driverProfile.create({
    data: {
      userId: user.id,
      kycStatus: 'APPROVED',
      licenseNumber: next('P15-DL'),
      licenseExpiresAt: FUTURE,
      imtDriverRegistrationNumber: next('P15-IMT'),
      ...verifiedCompliance(),
      isAvailable: online,
    },
  });
  profileIds.push(profile.id);
  const vehicle = await prisma.vehicle.create({
    data: {
      tvdeOperatorId: operatorId,
      vehicleClass: 'ECONOMY',
      vehicleType: 'Sedan',
      brand: 'Toyota',
      model: 'Corolla',
      year: 2024,
      color: 'White',
      licensePlate: next('P15-PL'),
      capacity: 4,
      vin: next('P15-VIN'),
      approvalStatus: 'APPROVED',
      submittedAt: new Date(),
      approvedAt: new Date(),
      createdById: user.id,
    },
  });
  vehicleIds.push(vehicle.id);
  const assignment = await prisma.driverVehicleAssignment.create({
    data: {
      driverProfileId: profile.id,
      vehicleId: vehicle.id,
      tvdeOperatorId: operatorId,
      status: 'ACTIVE',
      assignedById: user.id,
      assignedAt: new Date(),
      activatedAt: new Date(),
    },
  });
  assignmentIds.push(assignment.id);
  const association = await prisma.driverOperatorAssociation.create({
    data: {
      driverProfileId: profile.id,
      tvdeOperatorId: operatorId,
      status: 'ACTIVE',
      initiatedBy: 'OPERATOR',
      requestedById: user.id,
      driverConsentAt: new Date(),
      operatorApprovedAt: new Date(),
      activatedAt: new Date(),
    },
  });
  associationIds.push(association.id);
  if (online) {
    await DriverAvailabilityService.markAvailable(asDriverId(profile.id));
  }
  return {
    user,
    profileId: profile.id,
    token: await tokenFor(user),
    operatorId,
    vehicleId: vehicle.id,
  };
};

const makeFleetManager = async (
  label: string,
  operatorId: string,
  permissions: Array<'DRIVER_VIEW'> = ['DRIVER_VIEW'],
) => {
  const user = await makeUser('FLEET_MANAGER', label);
  const membership = await prisma.operatorMember.create({
    data: {
      userId: user.id,
      tvdeOperatorId: operatorId,
      status: 'ACTIVE',
      permissions,
      activatedAt: new Date(),
    },
  });
  return { user, membership, token: await tokenFor(user) };
};

const makeRide = async (input: {
  customer: { profile: { id: string } };
  driver: DriverFixture;
  status?: 'DRIVER_ASSIGNED' | 'DRIVER_ARRIVING' | 'DRIVER_ARRIVED' | 'IN_PROGRESS';
}) => {
  const ride = await prisma.ride.create({
    data: {
      rideReference: `RIDE-P15-${RUN}-${++seq}`,
      customerId: input.customer.profile.id,
      driverProfileId: input.driver.profileId,
      operatorId: input.driver.operatorId,
      vehicleId: input.driver.vehicleId,
      status: input.status ?? 'DRIVER_ASSIGNED',
      vehicleClass: 'ECONOMY',
      vehicleType: 'Sedan',
      pickupAddress: 'Aeroporto de Lisboa',
      pickupLatitude: PICKUP.lat,
      pickupLongitude: PICKUP.lng,
      dropoffAddress: 'Gare do Oriente',
      dropoffLatitude: DROP_OFF.lat,
      dropoffLongitude: DROP_OFF.lng,
      estimatedFare: 20,
      estimatedDistance: 5,
      estimatedDuration: 900,
      currency: 'EUR',
    },
  });
  rideIds.push(ride.id);
  return ride;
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
  return { status: response.status, body: json, text: JSON.stringify(json) };
};

const expectStatus = (res: ApiResult, status: number): void =>
  assert.equal(res.status, status, res.text);

const expectValidationFailure = (res: ApiResult): void =>
  assert.ok([400, 422].includes(res.status), `expected 400/422, got ${res.text}`);

const locationPayload = (overrides: Record<string, unknown> = {}) => ({
  latitude: PICKUP.lat + 0.0005,
  longitude: PICKUP.lng,
  accuracy: 10,
  altitude: 25,
  heading: 180,
  speed: 35,
  timestamp: new Date().toISOString(),
  sequence: 1,
  ...overrides,
});

const connectSocket = (token: string): Promise<ClientSocket> => {
  const socket = ioClient(base, {
    auth: { token },
    transports: ['websocket', 'polling'],
    reconnection: false,
    forceNew: true,
  });
  socketsToClose.push(socket);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('socket connect timeout')), 5_000);
    socket.once('connect', () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.once('connect_error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
};

const onceWithTimeout = <T = any>(
  socket: ClientSocket,
  event: string,
  timeoutMs = 4_000,
): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout waiting for ${event}`)), timeoutMs);
    socket.once(event, (payload: T) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });

const cleanup = async (): Promise<void> => {
  for (const socket of socketsToClose) socket.close();
  if (httpServer) await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  try {
    await prisma.driverLocationHistory.deleteMany({
      where: { driverProfileId: { in: profileIds } },
    });
    await prisma.locationRiskSignal.deleteMany({
      where: { driverProfileId: { in: profileIds } },
    });
    await prisma.rideTrackingSession.deleteMany({ where: { rideId: { in: rideIds } } });
    await prisma.driverLocationState.deleteMany({
      where: { driverProfileId: { in: profileIds } },
    });
    await prisma.driverLocationPreference.deleteMany({
      where: { driverProfileId: { in: profileIds } },
    });
    await prisma.geofence.deleteMany({
      where: { id: { in: geofenceIds } },
    });
    await prisma.ride.deleteMany({ where: { id: { in: rideIds } } });
    await prisma.auditLog.deleteMany({ where: { actorId: { in: userIds } } });
    await prisma.driverVehicleAssignment.deleteMany({ where: { id: { in: assignmentIds } } });
    await prisma.driverOperatorAssociation.deleteMany({
      where: { id: { in: associationIds } },
    });
    await prisma.vehicle.deleteMany({ where: { id: { in: vehicleIds } } });
    await prisma.driverProfile.deleteMany({ where: { id: { in: profileIds } } });
    await prisma.operatorMember.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.operatorAuditLog.deleteMany({ where: { tvdeOperatorId: { in: operatorIds } } });
    await prisma.tvdeOperator.deleteMany({ where: { id: { in: operatorIds } } });
    // Admin users and AdminAuditLog rows are append-only/restrict-referenced; they are kept with a
    // unique RUN prefix for this throwaway database.
  } catch (err) {
    console.error('Cleanup warning:', err instanceof Error ? err.message : err);
  }
};

const main = async (): Promise<void> => {
  const app = createApp();
  httpServer = http.createServer(app);
  socketServer = initSocketServer(httpServer);
  NotificationService.setIo(socketServer);
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
  const address = httpServer.address() as AddressInfo;
  base = `http://127.0.0.1:${address.port}`;

  try {
    await test('15B ingests a valid GPS update, stores latest/history/cache and returns driver views', async () => {
      const operator = await makeOperator('valid');
      const driver = await makeDriver('valid-driver', operator.operator.id);
      const payload = locationPayload({ sequence: 1 });
      const res = await call('POST', '/driver/location', driver.token, payload);
      expectStatus(res, 200);
      assert.equal(res.body.data.accepted, true);
      assert.equal(res.body.data.latitude, payload.latitude);
      assert.equal(res.body.data.cacheUpdated, true);
      assert.equal(res.body.data.geoUpdated, true);

      const state = await prisma.driverLocationState.findUniqueOrThrow({
        where: { driverProfileId: driver.profileId },
      });
      assert.equal(state.sequence, 1);
      assert.equal(state.freshness, 'FRESH');

      const current = await call('GET', '/driver/location/current', driver.token);
      expectStatus(current, 200);
      assert.equal(current.body.data.available, true);
      assert.equal(current.body.data.freshness, 'FRESH');
      assert.equal(current.body.data.location.accuracy, 10);

      const status = await call('GET', '/driver/location/status', driver.token);
      expectStatus(status, 200);
      assert.equal(status.body.data.status.trackingStatus, 'ONLINE');
      assert.ok(status.body.data.status.updateIntervalsSeconds.ONLINE >= 1);

      const cached = (await redis.get(`driver:location:${driver.profileId}`)) ?? '';
      assert.ok(cached);
      const parsed = JSON.parse(cached);
      assert.equal(parsed.driverId, driver.profileId);
      assert.equal(parsed.accuracy, 10);
      assert.ok(await redis.exists(`driver:location:meta:${driver.profileId}`));
      assert.notEqual(await redis.zscore(ACTIVE_DRIVERS_GEO_KEY, driver.profileId), null);
      assert.equal(await redis.exists(driverHeartbeatKey(asDriverId(driver.profileId))), 1);

      const history = await prisma.driverLocationHistory.count({
        where: { driverProfileId: driver.profileId },
      });
      assert.equal(history, 1);
      const outbox = await prisma.outboxEvent.findFirst({
        where: { eventName: 'location.updated', aggregateId: driver.profileId },
      });
      assert.ok(outbox);
      assert.equal(JSON.stringify(outbox?.payload ?? {}).includes('latitude'), false);
    });

    await test('15B rejects invalid coordinates, timestamps, accuracy, speed/heading, duplicates and out-of-order updates', async () => {
      const operator = await makeOperator('invalid');
      const driver = await makeDriver('invalid-driver', operator.operator.id);
      const basePayload = locationPayload({
        sequence: 5,
        sessionId: 'ordering-session',
        timestamp: new Date().toISOString(),
      });

      expectValidationFailure(await call('POST', '/driver/location', driver.token, locationPayload({ latitude: 91 })));
      expectValidationFailure(await call('POST', '/driver/location', driver.token, locationPayload({ longitude: 181 })));
      expectValidationFailure(
        await call('POST', '/driver/location', driver.token, { ...basePayload, timestamp: 'not-a-date' }),
      );
      expectValidationFailure(
        await call('POST', '/driver/location', driver.token, {
          ...basePayload,
          timestamp: new Date(Date.now() - 3 * 60_000).toISOString(),
        }),
      );
      expectValidationFailure(await call('POST', '/driver/location', driver.token, locationPayload({ accuracy: 500 })));
      expectValidationFailure(await call('POST', '/driver/location', driver.token, locationPayload({ speed: 999 })));
      expectValidationFailure(await call('POST', '/driver/location', driver.token, locationPayload({ heading: 500 })));

      expectStatus(await call('POST', '/driver/location', driver.token, basePayload), 200);
      const duplicate = await call('POST', '/driver/location', driver.token, basePayload);
      expectStatus(duplicate, 409);
      assert.equal(duplicate.body.code, 'LOCATION_DUPLICATE_UPDATE');

      const older = await call('POST', '/driver/location', driver.token, {
        ...basePayload,
        timestamp: new Date(Date.now() - 10_000).toISOString(),
        sequence: 6,
      });
      expectStatus(older, 409);
      assert.equal(older.body.code, 'LOCATION_OUT_OF_ORDER_UPDATE');

      // Within one session, a newer timestamp cannot smuggle a lower sequence number.
      const conflict = await call('POST', '/driver/location', driver.token, {
        ...basePayload,
        latitude: basePayload.latitude + 0.0001,
        timestamp: new Date(Date.now() + 100).toISOString(),
        sequence: 2,
      });
      expectStatus(conflict, 409);
      assert.equal(conflict.body.code, 'LOCATION_SEQUENCE_CONFLICT');

      const state = await prisma.driverLocationState.findUniqueOrThrow({
        where: { driverProfileId: driver.profileId },
      });
      assert.equal(state.sequence, 5, 'latest location must remain the newest accepted update');
      assert.equal(state.latitude, basePayload.latitude);

      const customer = await makeCustomer('no-driver-auth');
      expectStatus(await call('POST', '/driver/location', customer.token, basePayload), 403);
      const noAuth = await call('POST', '/driver/location', undefined, basePayload);
      expectStatus(noAuth, 401);
    });

    await test('15B tracking preference cannot disable active-Ride tracking and disabled tracking rejects offline updates', async () => {
      const operator = await makeOperator('pref');
      const customer = await makeCustomer('pref-customer');
      const driver = await makeDriver('pref-driver', operator.operator.id);
      const ride = await makeRide({ customer, driver });

      const blocked = await call('PATCH', '/driver/location/tracking', driver.token, {
        trackingEnabled: false,
      });
      expectStatus(blocked, 409);
      assert.equal(blocked.body.code, 'LOCATION_TRACKING_REQUIRED_FOR_ACTIVE_RIDE');

      // Complete the Ride so normal preference controls apply.
      await prisma.ride.update({ where: { id: ride.id }, data: { status: 'COMPLETED' } });
      const disabled = await call('PATCH', '/driver/location/tracking', driver.token, {
        trackingEnabled: false,
      });
      expectStatus(disabled, 200);
      assert.equal(disabled.body.data.preference.trackingEnabled, false);

      const rejected = await call('POST', '/driver/location', driver.token, locationPayload({ sequence: 1 }));
      expectStatus(rejected, 409);
      assert.equal(rejected.body.code, 'LOCATION_TRACKING_DISABLED');

      await prisma.ride.update({ where: { id: ride.id }, data: { status: 'DRIVER_ASSIGNED' } });
      const acceptedDuringActiveRide = await call(
        'POST',
        '/driver/location',
        driver.token,
        locationPayload({ sequence: 2 }),
      );
      expectStatus(acceptedDuringActiveRide, 200);
      await call('PATCH', '/driver/location/tracking', driver.token, { trackingEnabled: true });
    });

    await test('15C offline invalidates online tracking unless an active Ride is tracking', async () => {
      const operator = await makeOperator('offline');
      const customer = await makeCustomer('offline-customer');
      const driver = await makeDriver('offline-driver', operator.operator.id);
      const ride = await makeRide({ customer, driver });

      expectStatus(
        await call('POST', '/driver/location', driver.token, locationPayload({ sequence: 1 })),
        200,
      );
      await prisma.driverProfile.update({
        where: { id: driver.profileId },
        data: { isAvailable: false },
      });
      await DriverAvailabilityService.removeAvailability(asDriverId(driver.profileId));
      await LocationTrackingService.handleDriverAvailabilityChanged(driver.profileId);
      assert.equal(
        await redis.zscore(ACTIVE_DRIVERS_GEO_KEY, driver.profileId),
        null,
        'going offline removes Part 14 GEO presence even during an active Ride',
      );
      const stateDuringRide = await prisma.driverLocationState.findUniqueOrThrow({
        where: { driverProfileId: driver.profileId },
      });
      assert.equal(stateDuringRide.freshness, 'FRESH', 'active Ride tracking keeps freshness');
      await redis.del(`driver:location:${driver.profileId}`);
      await redis.del(driverHeartbeatKey(asDriverId(driver.profileId)));

      const duringActiveRide = await call(
        'POST',
        '/driver/location',
        driver.token,
        locationPayload({
          sequence: 2,
          latitude: PICKUP.lat + 0.0002,
          timestamp: new Date(Date.now() + 100).toISOString(),
        }),
      );
      expectStatus(duringActiveRide, 200);
      assert.equal(duringActiveRide.body.data.accepted, true);
      assert.equal(duringActiveRide.body.data.trackingActive, true);
      assert.equal(duringActiveRide.body.data.geoUpdated, false);
      assert.equal(
        await redis.zscore(ACTIVE_DRIVERS_GEO_KEY, driver.profileId),
        null,
        'offline active-Ride updates must not re-index the Driver for dispatch',
      );

      await prisma.ride.update({ where: { id: ride.id }, data: { status: 'COMPLETED' } });
      await LocationTrackingService.syncFromRideEvent('ride.completed', {
        rideId: ride.id,
        driverId: driver.profileId,
      });
      const stoppedEvent = await prisma.outboxEvent.findFirst({
        where: { eventName: 'driver.tracking.stopped', aggregateId: driver.profileId },
      });
      assert.ok(stoppedEvent);

      const rejected = await call(
        'POST',
        '/driver/location',
        driver.token,
        locationPayload({
          sequence: 3,
          latitude: PICKUP.lat + 0.0003,
          timestamp: new Date(Date.now() + 200).toISOString(),
        }),
      );
      expectStatus(rejected, 409);
      assert.equal(rejected.body.code, 'LOCATION_DRIVER_OFFLINE');

      await LocationTrackingService.handleDriverAvailabilityChanged(driver.profileId);
      const staleState = await prisma.driverLocationState.findUniqueOrThrow({
        where: { driverProfileId: driver.profileId },
      });
      assert.equal(staleState.freshness, 'STALE');
      const current = await call('GET', '/driver/location/current', driver.token);
      expectStatus(current, 200);
      assert.equal(current.body.data.stale, true);
      assert.equal(current.body.data.freshness, 'STALE');
    });

    await test('15B legacy PATCH /rides/location routes through the same validated ingestion pipeline', async () => {
      const operator = await makeOperator('legacy');
      const driver = await makeDriver('legacy-driver', operator.operator.id);
      const legacy = await call('PATCH', '/rides/location', driver.token, {
        lat: PICKUP.lat,
        lng: PICKUP.lng,
      });
      expectStatus(legacy, 200);
      const state = await prisma.driverLocationState.findUniqueOrThrow({
        where: { driverProfileId: driver.profileId },
      });
      assert.equal(state.latitude, PICKUP.lat);
      assert.equal(state.longitude, PICKUP.lng);
    });

    await test('15C Redis failure does not claim a cache update and reconciliation rebuilds from persisted state', async () => {
      const operator = await makeOperator('redis');
      const driver = await makeDriver('redis-driver', operator.operator.id);
      await call('POST', '/driver/location', driver.token, locationPayload({ sequence: 1 }));

      const originalEval = redis.eval.bind(redis);
      (redis as unknown as { eval: (...args: unknown[]) => Promise<unknown> }).eval = async (
        ...args: unknown[]
      ) => {
        // Only fail the Part 15 cache compare-and-set (2 keys); leave rate limiter Lua intact.
        if (args[1] === 2) throw new Error('simulated Redis outage');
        return originalEval(...(args as Parameters<typeof originalEval>));
      };
      let failedRes: ApiResult;
      try {
        failedRes = await call(
          'POST',
          '/driver/location',
          driver.token,
          locationPayload({
            sequence: 2,
            latitude: PICKUP.lat + 0.001,
            timestamp: new Date(Date.now() + 50).toISOString(),
          }),
        );
      } finally {
        (redis as unknown as { eval: typeof originalEval }).eval = originalEval;
      }
      expectStatus(failedRes, 200);
      assert.equal(failedRes.body.data.accepted, true);
      assert.equal(failedRes.body.data.cacheUpdated, false);
      assert.equal(failedRes.body.data.geoUpdated, false);

      const state = await prisma.driverLocationState.findUniqueOrThrow({
        where: { driverProfileId: driver.profileId },
      });
      assert.equal(state.sequence, 2);
      const staleCache = JSON.parse((await redis.get(`driver:location:${driver.profileId}`))!);
      assert.equal(staleCache.sequence, 1, 'failed cache write must not silently look updated');

      const maintenance = await runLocationMaintenance({ limit: 500 });
      assert.ok(maintenance.cacheEntriesRebuilt >= 1);
      const rebuilt = JSON.parse((await redis.get(`driver:location:${driver.profileId}`))!);
      assert.equal(rebuilt.sequence, 2);
      const ttl = await redis.ttl(`driver:location:${driver.profileId}`);
      assert.ok(ttl > 0 && ttl <= 120);

      // Missing freshness metadata is fail-closed and must be rebuilt with remaining TTL.
      const metaKey = `driver:location:meta:${driver.profileId}`;
      const locationKey = `driver:location:${driver.profileId}`;
      await redis.del(metaKey);
      const metaMaintenance = await runLocationMaintenance({ limit: 500 });
      assert.ok(metaMaintenance.cacheEntriesRebuilt >= 1);
      assert.equal(await redis.exists(metaKey), 1);
      const metaTtl = await redis.ttl(metaKey);
      const locationTtl = await redis.ttl(locationKey);
      assert.ok(metaTtl > 0 && metaTtl <= 120);
      assert.ok(locationTtl > 0 && locationTtl <= 120);
    });

    await test('15C stale detection marks state stale, emits driver.location.stale and removes Part 14 GEO presence', async () => {
      const operator = await makeOperator('stale');
      const driver = await makeDriver('stale-driver', operator.operator.id);
      await call('POST', '/driver/location', driver.token, locationPayload({ sequence: 1 }));
      assert.notEqual(await redis.zscore(ACTIVE_DRIVERS_GEO_KEY, driver.profileId), null);

      const maintenance = await runLocationMaintenance({
        now: new Date(Date.now() + 10 * 60_000),
        limit: 500,
      });
      assert.ok(maintenance.staleDriversMarked >= 1);
      const state = await prisma.driverLocationState.findUniqueOrThrow({
        where: { driverProfileId: driver.profileId },
      });
      assert.equal(state.freshness, 'STALE');
      assert.ok(state.staleAt);
      assert.equal(await redis.zscore(ACTIVE_DRIVERS_GEO_KEY, driver.profileId), null);
      assert.equal(await redis.exists(driverHeartbeatKey(asDriverId(driver.profileId))), 0);

      const staleEvent = await prisma.outboxEvent.findFirst({
        where: {
          eventName: 'driver.location.stale',
          aggregateId: driver.profileId,
        },
      });
      assert.ok(staleEvent, 'stale event should be published through the platform outbox');

      const current = await call('GET', '/driver/location/current', driver.token);
      expectStatus(current, 200);
      assert.equal(current.body.data.stale, true);
      assert.equal(current.body.data.freshness, 'STALE');

      const cache = await LocationCacheService.readLatest(driver.profileId);
      assert.equal(cache.fresh, false);
    });

    await test('15C suspicious movement creates risk signals without treating them as fraud', async () => {
      const operator = await makeOperator('risk');
      const driver = await makeDriver('risk-driver', operator.operator.id);
      await call(
        'POST',
        '/driver/location',
        driver.token,
        locationPayload({ latitude: PICKUP.lat, longitude: PICKUP.lng, sequence: 1 }),
      );
      const res = await call(
        'POST',
        '/driver/location',
        driver.token,
        locationPayload({
          latitude: DROP_OFF.lat + 1,
          longitude: DROP_OFF.lng,
          sequence: 2,
          speed: 60,
          timestamp: new Date().toISOString(),
        }),
      );
      expectStatus(res, 200);
      assert.ok(res.body.data.suspiciousSignals.length > 0);
      const signals = await prisma.locationRiskSignal.findMany({
        where: { driverProfileId: driver.profileId },
      });
      assert.ok(signals.length > 0);
      const suspiciousEvent = await prisma.outboxEvent.findFirst({
        where: { eventName: 'driver.location.suspicious', aggregateId: driver.profileId },
      });
      assert.ok(suspiciousEvent);
    });

    await test('15D/15E Ride tracking session creation, initial snapshot, attribution and endpoint status', async () => {
      const operator = await makeOperator('track');
      const customer = await makeCustomer('track-customer');
      const driver = await makeDriver('track-driver', operator.operator.id);
      const ride = await makeRide({ customer, driver });
      const ingest = await call('POST', '/driver/location', driver.token, locationPayload({ sequence: 1 }));
      expectStatus(ingest, 200);

      const snapshot = await call('GET', `/rides/${ride.id}/tracking`, customer.token);
      expectStatus(snapshot, 200);
      assert.equal(snapshot.body.data.available, true);
      assert.equal(snapshot.body.data.rideStatus, 'DRIVER_ASSIGNED');
      assert.equal(snapshot.body.data.tracking.active, true);
      assert.equal(snapshot.body.data.location.latitude, PICKUP.lat + 0.0005);
      assert.equal(snapshot.body.data.freshness, 'FRESH');
      assert.ok(snapshot.body.data.driver.id);

      const status = await call('GET', `/rides/${ride.id}/tracking/status`, customer.token);
      expectStatus(status, 200);
      assert.equal(status.body.data.trackingActive, true);
      assert.equal(status.body.data.connectionStatus, 'LIVE');

      const other = await makeCustomer('other-customer');
      expectStatus(await call('GET', `/rides/${ride.id}/tracking`, other.token), 404);
      const session = await prisma.rideTrackingSession.findFirstOrThrow({
        where: { rideId: ride.id, status: 'ACTIVE' },
      });
      assert.equal(session.driverProfileId, driver.profileId);
      assert.equal(session.customerProfileId, customer.profile.id);
      assert.ok(await redis.get(`ride:tracking:${ride.id}`));
      assert.equal(await redis.exists(`ride:tracking:location:${ride.id}`), 1);
    });

    await test('15D Socket.IO authenticated Driver updates, validation errors and legacy live_location compatibility', async () => {
      const operator = await makeOperator('socket-driver');
      const driver = await makeDriver('socket-driver', operator.operator.id);
      const socket = await connectSocket(driver.token);
      const updatedPromise = onceWithTimeout(socket, 'driver:location:updated');
      const ack = await new Promise<Record<string, unknown>>((resolve) => {
        socket.emit('driver:location:update', locationPayload({ sequence: 1 }), resolve);
      });
      const updated = await updatedPromise;
      assert.equal(ack.acknowledged, true);
      assert.equal(updated.acknowledged, true);
      assert.equal(ack.driverId, driver.profileId);

      const errorPromise = onceWithTimeout(socket, 'driver:location:error');
      const badAck = await new Promise<Record<string, unknown>>((resolve) => {
        socket.emit('driver:location:update', { latitude: 999, longitude: 0 }, resolve);
      });
      const error = await errorPromise;
      assert.equal(badAck.acknowledged, false);
      assert.equal(error.acknowledged, false);
      assert.ok(error.code);
      socket.close();
    });

    await test('15D/15E Customer socket tracking join, initial snapshot, live updates, cross-customer isolation and multi-instance publisher', async () => {
      const operator = await makeOperator('socket-track');
      const customer = await makeCustomer('socket-track-customer');
      const otherCustomer = await makeCustomer('socket-other-customer');
      const driver = await makeDriver('socket-track-driver', operator.operator.id);
      const ride = await makeRide({ customer, driver });

      const driverSocket = await connectSocket(driver.token);
      const customerSocket = await connectSocket(customer.token);
      const otherSocket = await connectSocket(otherCustomer.token);

      await driverSocket.emitWithAck('driver:location:update', locationPayload({ sequence: 1 }));

      const statusPromise = onceWithTimeout(customerSocket, 'ride:tracking:status');
      const initialPromise = onceWithTimeout(customerSocket, 'ride:tracking:location');
      const joinAck = await customerSocket.emitWithAck('ride:tracking:join', { rideId: ride.id });
      assert.equal(joinAck.acknowledged, true);
      const status = await statusPromise;
      const initial = await initialPromise;
      assert.equal(status.allowed, true);
      assert.equal(status.trackingActive, true);
      assert.equal(initial.initial, true);
      assert.equal(initial.rideId, ride.id);
      assert.equal(initial.driverId, driver.profileId);

      const deniedStatusPromise = onceWithTimeout(otherSocket, 'ride:tracking:status');
      const deniedAck = await otherSocket.emitWithAck('ride:tracking:join', { rideId: ride.id });
      assert.equal(deniedAck.acknowledged, false);
      const deniedStatus = await deniedStatusPromise;
      assert.equal(deniedStatus.allowed, false);

      let otherReceived = 0;
      otherSocket.on('ride:tracking:location', () => {
        otherReceived += 1;
      });
      const livePromise = onceWithTimeout(customerSocket, 'ride:tracking:location');
      await driverSocket.emitWithAck(
        'driver:location:update',
        locationPayload({
          sequence: 2,
          latitude: PICKUP.lat + 0.001,
          timestamp: new Date(Date.now() + 20).toISOString(),
        }),
      );
      const live = await livePromise;
      assert.equal(live.driverId, driver.profileId);
      assert.equal(live.stale, false);
      await new Promise((resolve) => setTimeout(resolve, 100));
      assert.equal(otherReceived, 0);

      // Multi-instance: a publisher server (as the worker uses) emits through Redis to the API socket.
      const { io: publisherIo, close: closePublisher } = createSocketPublisher();
      const crossPromise = onceWithTimeout(customerSocket, 'ride:tracking:location');
      publisherIo.to(`ride:${ride.id}`).emit('ride:tracking:location', {
        rideId: ride.id,
        driverId: driver.profileId,
        latitude: PICKUP.lat,
        longitude: PICKUP.lng,
        lat: PICKUP.lat,
        lng: PICKUP.lng,
        accuracy: 10,
        altitude: null,
        heading: null,
        speed: null,
        timestamp: new Date().toISOString(),
        lastUpdatedAt: new Date().toISOString(),
        receivedAt: new Date().toISOString(),
        sequence: 3,
        stale: false,
        freshness: 'FRESH',
      });
      const cross = await crossPromise;
      assert.equal(cross.rideId, ride.id);
      // Let the Redis adapter finish any in-flight publish/ack work before its connections close.
      await new Promise((resolve) => setTimeout(resolve, 100));
      await closePublisher();

      const leaveAck = await customerSocket.emitWithAck('ride:tracking:leave', { rideId: ride.id });
      assert.equal(leaveAck.acknowledged, true);
      let afterLeaveUpdates = 0;
      customerSocket.on('ride:tracking:location', () => {
        afterLeaveUpdates += 1;
      });
      await driverSocket.emitWithAck(
        'driver:location:update',
        locationPayload({
          sequence: 4,
          latitude: PICKUP.lat + 0.0015,
          timestamp: new Date(Date.now() + 40).toISOString(),
        }),
      );
      await new Promise((resolve) => setTimeout(resolve, 100));
      assert.equal(afterLeaveUpdates, 0, 'leave stops live location broadcasts to that socket');
      driverSocket.close();
      customerSocket.close();
      otherSocket.close();
    });

    await test('15E/15D reassignment revokes previous session/room and completion revokes tracking access', async () => {
      const operator = await makeOperator('reassign');
      const customerA = await makeCustomer('customer-a');
      const customerB = await makeCustomer('customer-b');
      const driverA = await makeDriver('driver-a', operator.operator.id);
      const driverB = await makeDriver('driver-b', operator.operator.id);
      const ride = await makeRide({ customer: customerA, driver: driverA });

      const driverSocketA = await connectSocket(driverA.token);
      const driverSocketB = await connectSocket(driverB.token);
      const customerSocketA = await connectSocket(customerA.token);
      const customerSocketB = await connectSocket(customerB.token);

      await driverSocketA.emitWithAck('driver:location:update', locationPayload({ sequence: 1 }));
      assert.equal((await customerSocketA.emitWithAck('ride:tracking:join', { rideId: ride.id })).acknowledged, true);

      let oldCustomerUpdates = 0;
      customerSocketA.on('ride:tracking:location', () => {
        oldCustomerUpdates += 1;
      });

      // Authoritative reassignment (driver and customer changed) + platform event.
      await prisma.ride.update({
        where: { id: ride.id },
        data: { driverProfileId: driverB.profileId, customerId: customerB.profile.id },
      });
      const driverStartedPromise = onceWithTimeout(driverSocketB, 'driver:tracking:started');
      const driverAStoppedPromise = onceWithTimeout(driverSocketA, 'driver:tracking:stopped');
      await LocationTrackingService.syncFromRideEvent('ride.driver.reassigned', {
        rideId: ride.id,
      });
      const driverStarted = await driverStartedPromise;
      assert.equal(driverStarted.driverId, driverB.profileId);
      assert.equal(driverStarted.status, 'ACTIVE');
      const driverAStopped = await driverAStoppedPromise;
      assert.equal(driverAStopped.driverId, driverA.profileId);
      assert.equal(driverAStopped.status, 'REVOKED');

      const revokedCount = await prisma.rideTrackingSession.count({
        where: { rideId: ride.id, status: 'REVOKED' },
      });
      assert.ok(revokedCount >= 1);
      const activeSessions = await prisma.rideTrackingSession.findMany({
        where: { rideId: ride.id, status: 'ACTIVE' },
      });
      assert.ok(activeSessions.length <= 1);

      const deniedJoin = await customerSocketA.emitWithAck('ride:tracking:join', { rideId: ride.id });
      assert.equal(deniedJoin.acknowledged, false);

      // New Driver emits; only the new Customer's session can receive.
      const joinB = await customerSocketB.emitWithAck('ride:tracking:join', { rideId: ride.id });
      assert.equal(joinB.acknowledged, true);
      const newUpdatePromise = onceWithTimeout(customerSocketB, 'ride:tracking:location');
      await driverSocketB.emitWithAck(
        'driver:location:update',
        locationPayload({
          sequence: 1,
          latitude: PICKUP.lat + 0.002,
          timestamp: new Date().toISOString(),
        }),
      );
      const newUpdate = await newUpdatePromise;
      assert.equal(newUpdate.driverId, driverB.profileId);
      await new Promise((resolve) => setTimeout(resolve, 100));
      assert.equal(oldCustomerUpdates, 0, 'previous Customer must not receive updates after reassignment');

      // Completion closes/revokes the session and room access.
      await prisma.ride.update({ where: { id: ride.id }, data: { status: 'COMPLETED' } });
      const driverStoppedPromise = onceWithTimeout(driverSocketB, 'driver:tracking:stopped');
      await LocationTrackingService.syncFromRideEvent('ride.completed', {
        rideId: ride.id,
        driverId: driverB.profileId,
      });
      const driverStopped = await driverStoppedPromise;
      assert.equal(driverStopped.driverId, driverB.profileId);
      assert.equal(driverStopped.status, 'COMPLETED');
      const deniedCompleted = await customerSocketB.emitWithAck('ride:tracking:join', { rideId: ride.id });
      assert.equal(deniedCompleted.acknowledged, false);
      const completedSession = await prisma.rideTrackingSession.findFirst({
        where: { rideId: ride.id, status: 'ACTIVE' },
      });
      assert.equal(completedSession, null);
      const completedEvent = await prisma.outboxEvent.findFirst({
        where: { eventName: 'ride.tracking.completed', aggregateId: ride.id },
      });
      assert.ok(completedEvent);
      const finalSnapshot = await call('GET', `/rides/${ride.id}/tracking/status`, customerB.token);
      expectStatus(finalSnapshot, 200);
      assert.equal(finalSnapshot.body.data.trackingActive, false);
      assert.equal(finalSnapshot.body.data.connectionStatus, 'ENDED');
      const terminalSnapshot = await call('GET', `/rides/${ride.id}/tracking`, customerB.token);
      expectStatus(terminalSnapshot, 200);
      assert.equal(terminalSnapshot.body.data.tracking.active, false);
      assert.equal(terminalSnapshot.body.data.location, null);
      assert.equal(terminalSnapshot.body.data.lastKnownLocation, null);
      assert.equal(terminalSnapshot.body.data.lastUpdatedAt, null);

      driverSocketA.close();
      driverSocketB.close();
      customerSocketA.close();
      customerSocketB.close();
    });

    await test('15E geofence pickup arrival verification checks distance, freshness, accuracy and never changes Ride status', async () => {
      const operator = await makeOperator('geo');
      const customer = await makeCustomer('geo-customer');
      const driver = await makeDriver('geo-driver', operator.operator.id);
      const ride = await makeRide({ customer, driver });
      await call('POST', '/driver/location', driver.token, locationPayload({ sequence: 1 }));

      const inside = await LocationGeofenceService.verifyPickupArrival({
        driverProfileId: driver.profileId,
        pickupLatitude: PICKUP.lat,
        pickupLongitude: PICKUP.lng,
        rideId: ride.id,
      });
      assert.equal(inside.verified, true);
      assert.equal(inside.locationFresh, true);
      assert.equal(inside.accuracyAccepted, true);
      assert.ok(inside.distanceMeters !== null && inside.distanceMeters <= inside.radiusMeters);
      assert.deepEqual(Object.keys(inside).sort(), [
        'accuracyAccepted',
        'distanceMeters',
        'locationFresh',
        'radiusMeters',
        'verified',
        'verifiedAt',
      ]);

      const outside = await LocationGeofenceService.verifyPickupArrival({
        driverProfileId: driver.profileId,
        pickupLatitude: DROP_OFF.lat,
        pickupLongitude: DROP_OFF.lng,
        rideId: ride.id,
      });
      assert.equal(outside.verified, false);
      assert.ok(outside.distanceMeters! > outside.radiusMeters);

      await prisma.driverLocationState.update({
        where: { driverProfileId: driver.profileId },
        data: { receivedAt: new Date(Date.now() - 10 * 60_000) },
      });
      const stale = await LocationGeofenceService.verifyPickupArrival({
        driverProfileId: driver.profileId,
        pickupLatitude: PICKUP.lat,
        pickupLongitude: PICKUP.lng,
      });
      assert.equal(stale.verified, false);
      assert.equal(stale.locationFresh, false);

      const poorDriver = await makeDriver('geo-poor', operator.operator.id);
      await prisma.driverLocationState.create({
        data: {
          driverProfileId: poorDriver.profileId,
          latitude: PICKUP.lat,
          longitude: PICKUP.lng,
          accuracy: 500,
          recordedAt: new Date(),
          receivedAt: new Date(),
          source: 'GPS',
          freshness: 'FRESH',
        },
      });
      const poor = await LocationGeofenceService.verifyPickupArrival({
        driverProfileId: poorDriver.profileId,
        pickupLatitude: PICKUP.lat,
        pickupLongitude: PICKUP.lng,
      });
      assert.equal(poor.verified, false);
      assert.equal(poor.accuracyAccepted, false);

      await assert.rejects(
        () =>
          LocationGeofenceService.verifyPickupArrival({
            driverProfileId: driver.profileId,
            pickupLatitude: 100,
            pickupLongitude: 0,
          }),
        /Pickup coordinates are invalid/,
      );

      const unavailable = await makeDriver('geo-none', operator.operator.id);
      const none = await LocationGeofenceService.verifyPickupArrival({
        driverProfileId: unavailable.profileId,
        pickupLatitude: PICKUP.lat,
        pickupLongitude: PICKUP.lng,
      });
      assert.equal(none.verified, false);
      assert.equal(none.distanceMeters, null);

      const currentRide = await prisma.ride.findUniqueOrThrow({ where: { id: ride.id } });
      assert.equal(currentRide.status, 'DRIVER_ASSIGNED', 'verification must not mutate Ride status');
    });

    await test('15F history strategy, duplicate prevention, admin history access, audit and retention cleanup', async () => {
      const operator = await makeOperator('history');
      const driver = await makeDriver('history-driver', operator.operator.id);
      const admin = await makeUser('ADMIN', 'history-admin');
      await grantAdminPermissions(admin.id, [
        'admin:driver-location:view',
        'admin:driver-location:history-view',
        'admin:location:monitoring-view',
      ]);
      const adminToken = await tokenFor(admin);

      overrideLocationConfig({ historyStorageStrategy: 'ALL_VALID' });
      const first = await call(
        'POST',
        '/driver/location',
        driver.token,
        locationPayload({ sequence: 1, timestamp: new Date().toISOString() }),
      );
      expectStatus(first, 200);
      // Duplicate rejected: no duplicate history row.
      expectStatus(await call('POST', '/driver/location', driver.token, locationPayload({ sequence: 1, timestamp: first.body.data.recordedAt })), 409);
      const second = await call(
        'POST',
        '/driver/location',
        driver.token,
        locationPayload({
          sequence: 2,
          latitude: PICKUP.lat + 0.0003,
          timestamp: new Date(Date.now() + 100).toISOString(),
        }),
      );
      expectStatus(second, 200);
      const historyCount = await prisma.driverLocationHistory.count({
        where: { driverProfileId: driver.profileId },
      });
      assert.equal(historyCount, 2);

      const historyRes = await call(
        'GET',
        `/admin/drivers/${driver.profileId}/location/history?page=1&limit=10&reason=Investigation`,
        adminToken,
      );
      expectStatus(historyRes, 200);
      assert.equal(historyRes.body.data.history.length, 2);
      assert.ok(historyRes.body.data.history[0].driverId);

      const auditRow = await prisma.adminAuditLog.findFirst({
        where: { actorUserId: admin.id, eventType: 'location.driver.history.viewed' },
      });
      assert.ok(auditRow);
      assert.equal(JSON.stringify(auditRow?.beforeSummary ?? {}).includes('latitude'), false);

      // Retention cleanup deletes records older than the configured window.
      const deleted = await LocationHistoryService.cleanupExpired({
        now: new Date(Date.now() + 40 * DAY),
        retentionDays: 30,
        batchSize: 500,
      });
      assert.ok(deleted >= 2);
      assert.equal(
        await prisma.driverLocationHistory.count({ where: { driverProfileId: driver.profileId } }),
        0,
      );
    });

    await test('15F/15G Operator, Fleet Manager and Admin location authorization, data minimization and audit', async () => {
      const opA = await makeOperator('op-a');
      const opB = await makeOperator('op-b');
      const driverA = await makeDriver('driver-op-a', opA.operator.id);
      const driverB = await makeDriver('driver-op-b', opB.operator.id);
      const fmA = await makeFleetManager('fm-a', opA.operator.id);
      const fmLimited = await makeFleetManager('fm-limited', opA.operator.id, []);
      const admin = await makeUser('ADMIN', 'location-admin');
      await grantAdminPermissions(admin.id, ['admin:driver-location:view']);
      const adminToken = await tokenFor(admin);
      const adminNoPermission = await makeUser('ADMIN', 'location-no-perm');
      const adminNoPermissionToken = await tokenFor(adminNoPermission);

      await call('POST', '/driver/location', driverA.token, locationPayload({ sequence: 1 }));
      await call('POST', '/driver/location', driverB.token, locationPayload({ sequence: 1 }));

      const opAList = await call('GET', '/operator/drivers/locations', opA.token);
      expectStatus(opAList, 200);
      assert.ok(opAList.body.data.locations.some((row: any) => row.driverId === driverA.profileId));
      assert.equal(opAList.body.data.locations.some((row: any) => row.driverId === driverB.profileId), false);

      const opASingle = await call('GET', `/operator/drivers/${driverA.profileId}/location`, opA.token);
      expectStatus(opASingle, 200);
      assert.equal(opASingle.body.data.location.driverId, driverA.profileId);
      const crossOp = await call('GET', `/operator/drivers/${driverB.profileId}/location`, opA.token);
      expectStatus(crossOp, 404);
      assert.ok(
        await prisma.auditLog.findFirst({
          where: { actorId: opA.user.id, action: 'DRIVER_LOCATIONS_VIEWED' },
        }),
      );

      const fmList = await call('GET', '/fleet-manager/drivers/locations', fmA.token);
      expectStatus(fmList, 200);
      const fmSingle = await call('GET', `/fleet-manager/drivers/${driverA.profileId}/location`, fmA.token);
      expectStatus(fmSingle, 200);
      const fmDenied = await call('GET', '/fleet-manager/drivers/locations', fmLimited.token);
      expectStatus(fmDenied, 403);
      const fmCross = await call('GET', `/fleet-manager/drivers/${driverB.profileId}/location`, fmA.token);
      expectStatus(fmCross, 404);
      assert.equal(fmList.body.data.locations[0].location.latitude !== undefined, true);

      const adminList = await call('GET', '/admin/drivers/locations', adminToken);
      expectStatus(adminList, 200);
      assert.ok(adminList.body.data.locations.length >= 1);
      const adminDenied = await call('GET', '/admin/drivers/locations', adminNoPermissionToken);
      expectStatus(adminDenied, 403);
      const historyDenied = await call(
        'GET',
        `/admin/drivers/${driverA.profileId}/location/history`,
        adminToken,
      );
      expectStatus(historyDenied, 403);
      const auditRow = await prisma.adminAuditLog.findFirst({
        where: { actorUserId: admin.id, eventType: 'location.driver.viewed' },
      });
      assert.ok(auditRow);

      const monitoring = await call('GET', '/admin/location/monitoring', adminToken);
      expectStatus(monitoring, 403); // monitoring-view permission was not granted
    });

    await test('15E/15G Admin monitoring and geofence configuration endpoints work and are audited', async () => {
      const admin = await makeUser('ADMIN', 'monitor-admin');
      await grantAdminPermissions(admin.id, [
        'admin:location:monitoring-view',
        'admin:geofence:view',
        'admin:geofence:manage',
        'admin:driver-location:view',
      ]);
      const token = await tokenFor(admin);

      const monitoring = await call('GET', '/admin/location/monitoring', token);
      expectStatus(monitoring, 200);
      assert.ok(monitoring.body.data.metrics);
      assert.ok(monitoring.body.data.counts);
      assert.equal(monitoring.body.data.metrics.updatesReceived >= 0, true);

      const created = await call('POST', '/admin/location/geofences', token, {
        name: `Airport ${RUN}`,
        centerLatitude: PICKUP.lat,
        centerLongitude: PICKUP.lng,
        radiusMeters: 250,
        type: 'PICKUP',
      });
      expectStatus(created, 201);
      geofenceIds.push(created.body.data.geofence.id);
      const listed = await call('GET', '/admin/location/geofences?page=1&limit=10', token);
      expectStatus(listed, 200);
      assert.ok(listed.body.data.geofences.some((g: any) => g.id === created.body.data.geofence.id));
      const updated = await call(
        'PATCH',
        `/admin/location/geofences/${created.body.data.geofence.id}`,
        token,
        { radiusMeters: 300 },
      );
      expectStatus(updated, 200);
      assert.equal(updated.body.data.geofence.radiusMeters, 300);

      const auditEvents = await prisma.adminAuditLog.findMany({
        where: {
          actorUserId: admin.id,
          eventType: { in: ['location.monitoring.viewed', 'location.geofence.created'] },
        },
      });
      assert.equal(auditEvents.length, 2);
    });

    await test('15G tracking session cleanup and Redis orphan reconciliation are idempotent', async () => {
      const operator = await makeOperator('cleanup');
      const customer = await makeCustomer('cleanup-customer');
      const driver = await makeDriver('cleanup-driver', operator.operator.id);
      const ride = await makeRide({ customer, driver });
      await call('POST', '/driver/location', driver.token, locationPayload({ sequence: 1 }));
      await LocationTrackingService.syncSessionForRideId(ride.id);
      assert.ok(await redis.get(`ride:tracking:${ride.id}`));

      await prisma.ride.update({ where: { id: ride.id }, data: { status: 'CANCELLED' } });
      const first = await runLocationMaintenance({ limit: 500 });
      assert.ok(first.sessionsClosed >= 1);
      assert.equal(await redis.exists(`ride:tracking:${ride.id}`), 0);
      assert.equal(
        await prisma.rideTrackingSession.count({ where: { rideId: ride.id, status: 'ACTIVE' } }),
        0,
      );

      // Create an orphan ride tracking key and ensure reconciliation removes it.
      await redis.set('ride:tracking:orphan-ride-key', '{}');
      await redis.set(`ride:tracking:location:orphan-ride-key`, '{}');
      await runLocationMaintenance({ limit: 500 });
      assert.equal(await redis.exists('ride:tracking:orphan-ride-key'), 0);
      assert.equal(await redis.exists('ride:tracking:location:orphan-ride-key'), 0);
      assert.equal(await redis.exists('ride:tracking:participants:orphan-ride-key'), 0);
    });

    await test('15B/15G outbound logs and metrics do not leak coordinates and monitoring exposes required counters', async () => {
      const snapshot = LocationMetrics.snapshot();
      for (const key of [
        'updatesReceived',
        'updatesAccepted',
        'updatesRejected',
        'validationFailures',
        'duplicateUpdates',
        'outOfOrderUpdates',
        'suspiciousSignals',
        'redisUpdateFailures',
        'geofenceVerificationFailures',
        'geofenceEvents',
        'backgroundJobFailures',
        'reconciliationFailures',
        'averageProcessingLatencyMs',
      ] as const) {
        assert.equal(typeof snapshot[key], 'number', `${key} should be a metric`);
      }
      const riskSignals = await prisma.locationRiskSignal.findMany({ take: 5 });
      for (const signal of riskSignals) {
        assert.equal(JSON.stringify(signal.details ?? {}).includes('latitude'), false);
      }
      const capturedLogs: string[] = [];
      const originalWarn = console.warn;
      console.warn = (...args: unknown[]) => {
        capturedLogs.push(args.map(String).join(' '));
      };
      try {
        logLocation('warn', {
          operation: 'test:log-redaction',
          metadata: {
            latitude: 38.7742,
            longitude: -9.1342,
            message: 'latitude: 38.7742, longitude: -9.1342',
          },
        });
      } finally {
        console.warn = originalWarn;
      }
      assert.equal(capturedLogs.length, 1);
      assert.equal(capturedLogs[0].includes('38.7742'), false);
      assert.equal(capturedLogs[0].includes('-9.1342'), false);
      assert.equal(capturedLogs[0].includes('"latitude"'), false);
    });

    await test('15B a restarted or reinstalled Driver app is not locked out by its old sequence counter', async () => {
      const operator = await makeOperator('restart');
      const customer = await makeCustomer('restart-customer');
      const driver = await makeDriver('restart-driver', operator.operator.id);
      const ride = await makeRide({ customer, driver, status: 'DRIVER_ARRIVING' });
      const started = Date.now();
      let tick = 0;
      const send = (overrides: Record<string, unknown>) =>
        call(
          'POST',
          '/driver/location',
          driver.token,
          locationPayload({ timestamp: new Date(started + (tick += 10)).toISOString(), ...overrides }),
        );
      const storedSequence = async () =>
        (
          await prisma.driverLocationState.findUniqueOrThrow({
            where: { driverProfileId: driver.profileId },
          })
        ).sequence;

      expectStatus(await send({ sessionId: 'first-run', sequence: 500 }), 200);
      expectStatus(await send({ sessionId: 'second-run', sequence: 1 }), 200);
      assert.equal(await storedSequence(), 1);

      // The counter still guards ordering inside the new session.
      expectStatus(await send({ sessionId: 'second-run', sequence: 5 }), 200);
      const lower = await send({ sessionId: 'second-run', sequence: 4 });
      expectStatus(lower, 409);
      assert.equal(lower.body.code, 'LOCATION_SEQUENCE_CONFLICT');

      // Nor does a new session get to replay an older timestamp.
      const older = await send({
        sessionId: 'third-run',
        sequence: 1,
        timestamp: new Date(started - 10_000).toISOString(),
      });
      expectStatus(older, 409);
      assert.equal(older.body.code, 'LOCATION_OUT_OF_ORDER_UPDATE');

      // An app that sends no sessionId is ordered by timestamp alone.
      expectStatus(await send({ sequence: 700 }), 200);
      expectStatus(await send({ sequence: 1, latitude: PICKUP.lat, longitude: PICKUP.lng }), 200);
      assert.equal(await storedSequence(), 1);

      const arrived = await call('POST', `/driver/rides/${ride.id}/arrived`, driver.token, {
        lat: PICKUP.lat,
        lng: PICKUP.lng,
      });
      expectStatus(arrived, 200);
    });

    await test('15D a Fleet Manager who loses viewing rights is disconnected from live tracking', async () => {
      const operator = await makeOperator('revoke');
      const customer = await makeCustomer('revoke-customer');
      const driver = await makeDriver('revoke-driver', operator.operator.id);
      const ride = await makeRide({ customer, driver });
      const admin = await makeUser('ADMIN', 'revoke-admin');
      await grantAdminPermissions(admin.id, ['admin:fleet-manager:suspend']);
      const adminToken = await tokenFor(admin);

      const member = async (label: string) => {
        const manager = await makeFleetManager(label, operator.operator.id);
        const socket = await connectSocket(manager.token);
        const received: unknown[] = [];
        socket.on('ride:tracking:location', (payload: unknown) => received.push(payload));
        return { ...manager, socket, received };
      };
      const removed = await member('fm-removed');
      const suspended = await member('fm-suspended');
      const deactivated = await member('fm-deactivated');
      const unpermitted = await member('fm-unpermitted');
      const adminSuspended = await member('fm-admin-suspended');
      const kept = await member('fm-kept');

      const socketCount = async (room: string) =>
        (await socketServer.in(room).fetchSockets()).length;
      const operatorRoom = `operator:${operator.operator.id}`;
      const waitFor = async (condition: () => Promise<boolean>, what: string) => {
        for (let attempt = 0; attempt < 200; attempt += 1) {
          if (await condition()) return;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        assert.fail(`timeout waiting for ${what}`);
      };
      await waitFor(async () => (await socketCount(operatorRoom)) === 6, 'operator room joins');

      // The legacy Ride room carries live_location too, so it has to be left as well.
      const joined = onceWithTimeout(removed.socket, 'room_joined');
      removed.socket.emit('join_ride', { rideId: ride.id });
      await joined;

      const driverSocket = await connectSocket(driver.token);
      const update = async (sequence: number) => {
        const ack = await driverSocket.emitWithAck(
          'driver:location:update',
          locationPayload({ sequence, latitude: PICKUP.lat + sequence * 0.0001 }),
        );
        assert.equal(ack.acknowledged, true, JSON.stringify(ack));
      };
      await update(1);
      const all = [removed, suspended, deactivated, unpermitted, adminSuspended, kept];
      await waitFor(
        async () => all.every((manager) => manager.received.length === 1),
        'every Fleet Manager to receive the first location',
      );

      const change = async (
        manager: (typeof all)[number],
        path: string,
        token: string,
        body?: unknown,
      ) => {
        const disconnected = onceWithTimeout(manager.socket, 'disconnect');
        expectStatus(await call('PATCH', path, token, body), 200);
        await disconnected;
      };
      const own = (manager: (typeof all)[number]) => `/operator/members/${manager.membership.id}`;
      await change(removed, `${own(removed)}/remove`, operator.token);
      await change(suspended, `${own(suspended)}/suspend`, operator.token, {
        reason: 'Suspended by the test',
      });
      await change(deactivated, `${own(deactivated)}/deactivate`, operator.token);
      await change(unpermitted, `${own(unpermitted)}/permissions`, operator.token, {
        permissions: ['DRIVER_INVITE'],
      });
      await change(
        adminSuspended,
        `/admin/fleet-managers/${adminSuspended.membership.id}/suspend`,
        adminToken,
        { reason: 'Suspended by the test' },
      );
      expectStatus(
        await call('PATCH', `${own(kept)}/permissions`, operator.token, {
          permissions: ['DRIVER_VIEW', 'DRIVER_INVITE'],
        }),
        200,
      );

      assert.equal(await socketCount(operatorRoom), 1, 'only the permitted Fleet Manager remains');
      assert.equal(await socketCount(`ride_${ride.id}`), 0);
      await update(2);
      await waitFor(async () => kept.received.length === 2, 'the kept Fleet Manager location');
      for (const manager of all.slice(0, -1)) assert.equal(manager.received.length, 1);
      assert.equal(kept.socket.connected, true);

      // Reconnecting reads the membership again, so it does not restore access.
      const again = await connectSocket(removed.token);
      let receivedAgain = 0;
      again.on('ride:tracking:location', () => {
        receivedAgain += 1;
      });
      await update(3);
      await waitFor(async () => kept.received.length === 3, 'the third location');
      assert.equal(receivedAgain, 0);
      assert.equal(await socketCount(operatorRoom), 1);
    });

    await test('15D legacy driver_location_update shares the Driver socket rate limit', async () => {
      const operator = await makeOperator('flood');
      const driver = await makeDriver('flood-driver', operator.operator.id);
      const socket = await connectSocket(driver.token);
      const budgetKey = `rl:location-socket:${driver.profileId}`;
      let rejected = 0;
      socket.on('driver:location:error', (error: { code?: string }) => {
        if (error.code === 'RATE_LIMIT_EXCEEDED') rejected += 1;
      });
      const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
      const storedLatitude = async () =>
        (
          await prisma.driverLocationState.findUnique({
            where: { driverProfileId: driver.profileId },
          })
        )?.latitude;

      // A normal cadence is accepted.
      for (let step = 1; step <= 3; step += 1) {
        const latitude = PICKUP.lat + step * 0.0001;
        socket.emit('driver_location_update', { lat: latitude, lng: PICKUP.lng });
        for (let attempt = 0; attempt < 200 && (await storedLatitude()) !== latitude; attempt += 1) {
          await pause(20);
        }
        assert.equal(await storedLatitude(), latitude);
      }
      assert.equal(rejected, 0);
      assert.equal(await redis.get(budgetKey), '3');
      const ttl = await redis.ttl(budgetKey);
      assert.ok(ttl > 0 && ttl <= 60);

      // A burst gets what is left of the minute's budget and the rest is refused.
      await redis.set(budgetKey, '175', 'EX', 60);
      for (let index = 0; index < 20; index += 1) {
        socket.emit('driver_location_update', { lat: PICKUP.lat + 0.001, lng: PICKUP.lng });
      }
      for (let attempt = 0; attempt < 200 && rejected < 15; attempt += 1) await pause(20);
      await pause(1_000);
      assert.equal(rejected, 15);

      // A refused update never reaches the database, and both events draw on the same budget.
      const before = await storedLatitude();
      socket.emit('driver_location_update', { lat: PICKUP.lat + 0.002, lng: PICKUP.lng });
      const ack = await socket.emitWithAck('driver:location:update', locationPayload({ sequence: 1 }));
      assert.equal(ack.code, 'RATE_LIMIT_EXCEEDED');
      await pause(300);
      assert.equal(rejected, 17);
      assert.equal(await storedLatitude(), before);
      socket.close();
    });

    console.log(`\nPart 15 location suite passed (${passed} checks).`);
  } finally {
    await cleanup();
  }
};

// The shared Redis clients and BullMQ queues keep the event loop alive after the suite succeeds.
main()
  .then(() => process.exit(0))
  .catch(async (err) => {
    console.error(err);
    await cleanup();
    process.exit(1);
  });
