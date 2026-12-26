/**
 * Part 14 — Ride Matching & Dispatch System regression suite.
 *
 * Covers GEO discovery + radius expansion, discovery filters, offer delivery/accept/reject/timeout,
 * own-offer authorization, simultaneous accept race, takeover protection, eligibility change
 * reconciliation, reassignment, cancellation sync, durable dispatch start recovery, Redis failure,
 * Socket.IO authenticated offer delivery, outbox retry/false publish/duplicate delivery, admin
 * APIs, strict retry rules, exhaustion terminal outcomes and RBAC.
 *
 * Needs a LOCAL throwaway PostgreSQL database and local Redis (see scripts/helpers/local-only-env.ts)
 * and NODE_ENV=development. Everything it creates is removed at the end.
 *
 * Run: `npm run test:part14`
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
import {
  addQualifications,
  addVehicleDocuments,
  verifiedCompliance,
} from './helpers/compliance-fixtures';
import { grantAdminPermissions } from './helpers/admin-permissions';
import { payForRide, recordPayment } from './helpers/prepay';
import { purgeCancellations } from './helpers/purge-cancellations';

/** A user row as the app's Prisma client returns it: `fid` is omitted unless selected. */
type User = Omit<UserRow, 'fid'>;

/* eslint-disable @typescript-eslint/no-require-imports -- app must load after the test env */
const { createApp } = require('../src/app') as typeof import('../src/app');
const prisma = (require('../src/config/db') as typeof import('../src/config/db')).default;
const { config } = require('../src/config') as typeof import('../src/config');
const { redis, LocationService, DispatchKeys, ACTIVE_DRIVERS_GEO_KEY } = require('../src/utils/redis') as typeof import('../src/utils/redis');
const { asDriverId } = require('../src/types/identity') as typeof import('../src/types/identity');
const { overrideDispatchConfig, overrideRideConfig, resetSettingOverrides } = require('./helpers/setting-overrides') as typeof import('./helpers/setting-overrides');
const { EligibilityService } = require('../src/modules/driver/eligibility.service') as typeof import('../src/modules/driver/eligibility.service');
const { NotificationService } = require('../src/modules/notification/notification.service') as typeof import('../src/modules/notification/notification.service');
const { initSocketServer } = require('../src/sockets') as typeof import('../src/sockets');
const { markNoDriverFound } = require('../src/modules/ride/ride.assignment.service') as typeof import('../src/modules/ride/ride.assignment.service');
const { setRideEventTransport } = require('../src/modules/ride/ride.events') as typeof import('../src/modules/ride/ride.events');
const { consumeRideDomainEvent } = require('../src/modules/dispatch/dispatch.event-consumer') as typeof import('../src/modules/dispatch/dispatch.event-consumer');
const {
  advanceDispatchForRide,
  reconcileEligibilityForActiveOffers,
  recoverUnstartedDispatchRides,
  startDispatchForRide,
} = require('../src/modules/dispatch/dispatch.orchestrator.service') as typeof import('../src/modules/dispatch/dispatch.orchestrator.service');
const {
  expireDueDispatchOffers,
  rejectDispatchOffer,
} = require('../src/modules/dispatch/dispatch.offer.service') as typeof import('../src/modules/dispatch/dispatch.offer.service');
const {
  runDispatchMaintenance,
} = require('../src/modules/dispatch/dispatch.maintenance.service') as typeof import('../src/modules/dispatch/dispatch.maintenance.service');
const {
  flushDispatchEvents,
  setDispatchEventTransport,
  requeueFailedDispatchEvents,
} = require('../src/modules/dispatch/dispatch.events') as typeof import('../src/modules/dispatch/dispatch.events');
const { reassignRideWithNewDispatch } = require('../src/modules/dispatch/dispatch.reassignment.service') as typeof import('../src/modules/dispatch/dispatch.reassignment.service');


const PICKUP = { lat: 38.7742, lng: -9.1342 };
const ORIENTE = { lat: 38.7678, lng: -9.099 };
const DAY = 86_400_000;
const FUTURE = new Date(Date.now() + 365 * DAY);
const PAST = new Date(Date.now() - DAY);
const DOC_URL = 'http://localhost:9001/deligo-ride-sharing/part14-doc.pdf';

const RUN = crypto.randomBytes(4).toString('hex');
let seq = 0;
let base = '';
let socketServer: ReturnType<typeof initSocketServer>;
let httpServer: http.Server;
let passed = 0;
const rideIds: string[] = [];
const userIds: string[] = [];
const operatorIds: string[] = [];
const vehicleIds: string[] = [];
const profileIds: string[] = [];
const socketsToClose: ClientSocket[] = [];

const next = (prefix: string): string => `${prefix}-${RUN}-${++seq}`.toUpperCase();
const test = async (name: string, body: () => Promise<void>): Promise<void> => {
  resetSettingOverrides();
  overrideRideConfig({
    serviceAreaEnforced: false,
    requireArrivalLocation: false,
    requirePaymentMethod: false,
  });
  setRideEventTransport(null);
  setDispatchEventTransport(null);
  // Isolate each scenario from previous drivers' online Redis/DB state.
  await redis.flushdb().catch(() => undefined);
  if (profileIds.length > 0) {
    await prisma.driverProfile.updateMany({
      where: { id: { in: profileIds } },
      data: { isAvailable: false, resumeOnlineAfterRide: false },
    });
  }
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
      // An administrator's session is only accepted once its second factor has been checked.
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
      firstName: 'Part14',
      lastName: id,
      role,
      status: options.status ?? 'ACTIVE',
      isEmailVerified: true,
      referralCode: `P14${crypto.randomBytes(5).toString('hex')}`.toUpperCase(),
    },
  });
  userIds.push(user.id);
  if (role === 'ADMIN') await grantAdminPermissions(user.id);
  return user;
};

const makeCustomer = async (label = 'customer') => {
  const user = await makeUser('CUSTOMER', label);
  const profile = await prisma.customerProfile.create({ data: { userId: user.id } });
  return { user, profile, token: await tokenFor(user) };
};

const makeAdmin = async () => {
  const user = await makeUser('ADMIN', 'admin');
  await prisma.adminProfile.create({ data: { userId: user.id, department: 'OPERATIONS' } });
  return { user, token: await tokenFor(user) };
};

interface DriverFixture {
  operatorId: string;
  operatorUserId: string;
  vehicleId: string;
  assignmentId: string;
  associationId: string;
  driverUserId: string;
  driverProfileId: string;
  userId: string;
  email: string;
  token: string;
}

const makeDriver = async (
  label: string,
  options: {
    vehicleType?: 'Sedan' | 'SUV' | 'Hatchback';
    vehicleClass?: 'ECONOMY' | 'COMFORT' | 'PREMIUM';
    capacity?: number;
    lng?: number;
    lat?: number;
    online?: boolean;
    operatorStatus?: 'APPROVED' | 'SUSPENDED';
    associationStatus?: 'ACTIVE' | 'SUSPENDED';
    vehicleApprovalStatus?: 'APPROVED' | 'SUSPENDED';
  } = {},
): Promise<DriverFixture> => {
  const owner = await makeUser('TVDE_OPERATOR', `${label}-op`);
  const operator = await prisma.tvdeOperator.create({
    data: {
      userId: owner.id,
      tradingName: next(`${label} Operator`),
      imtLicenceNumber: next('IMT-OP'),
      licenceIssuedAt: PAST,
      licenceExpiresAt: FUTURE,
      status: options.operatorStatus ?? 'APPROVED',
      submittedAt: new Date(),
      reviewedAt: new Date(),
    },
  });
  operatorIds.push(operator.id);

  const driverUser = await makeUser('DRIVER', label);
  const profile = await prisma.driverProfile.create({
    data: {
      userId: driverUser.id,
      kycStatus: 'APPROVED',
      licenseNumber: next('DL'),
      licenseExpiresAt: FUTURE,
      imtDriverRegistrationNumber: next('IMT-DRV'),
      ...verifiedCompliance(),
      isAvailable: false,
    },
  });
  profileIds.push(profile.id);
  await addQualifications(prisma, profile.id, driverUser.id);
  await prisma.driverDocument.create({
    data: {
      driverProfileId: profile.id,
      verificationStatus: 'APPROVED',
      drivingLicenseUrl: DOC_URL,
      drivingLicenseExpiresAt: FUTURE,
      nationalIdUrl: DOC_URL,
      driverSelfieUrl: DOC_URL,
      proofOfAddressUrl: DOC_URL,
      taxIdUrl: DOC_URL,
    },
  });
  const association = await prisma.driverOperatorAssociation.create({
    data: {
      driverProfileId: profile.id,
      tvdeOperatorId: operator.id,
      status: options.associationStatus ?? 'ACTIVE',
      initiatedBy: 'OPERATOR',
      requestedById: driverUser.id,
      driverConsentAt: new Date(),
      operatorApprovedAt: new Date(),
      activatedAt: new Date(),
    },
  });
  const vehicle = await prisma.vehicle.create({
    data: {
      tvdeOperatorId: operator.id,
      vehicleClass: options.vehicleClass ?? 'ECONOMY',
      vehicleType: options.vehicleType ?? 'Sedan',
      brand: 'Toyota',
      model: 'Corolla',
      year: 2023,
      color: 'White',
      licensePlate: next('PL'),
      capacity: options.capacity ?? 4,
      vin: next('VIN'),
      registrationNumber: next('REG'),
      registrationAuthority: 'IMT',
      registrationDate: PAST,
      registrationExpiryDate: FUTURE,
      registrationDocumentUrl: DOC_URL,
      insuranceProvider: 'Part14 Insurer',
      insurancePolicyNumber: next('POL'),
      insuranceStartDate: PAST,
      insuranceExpiryDate: FUTURE,
      insuranceDocumentUrl: DOC_URL,
      inspectionType: 'PERIODIC',
      inspectionDate: PAST,
      inspectionExpiryDate: FUTURE,
      inspectionDocumentUrl: DOC_URL,
      tvdeRegistrationNumber: next('TVDE'),
      tvdeRegistrationDate: PAST,
      tvdeRegistrationExpiryDate: FUTURE,
      tvdeRegistrationEvidenceUrl: DOC_URL,
      approvalStatus: options.vehicleApprovalStatus ?? 'APPROVED',
      submittedAt: new Date(),
      approvedAt: new Date(),
      createdById: driverUser.id,
    },
  });
  vehicleIds.push(vehicle.id);
  await addVehicleDocuments(prisma, vehicle.id, driverUser.id);
  const assignment = await prisma.driverVehicleAssignment.create({
    data: {
      driverProfileId: profile.id,
      vehicleId: vehicle.id,
      tvdeOperatorId: operator.id,
      status: 'ACTIVE',
      assignedById: driverUser.id,
      assignedAt: new Date(),
      activatedAt: new Date(),
    },
  });

  const fixture: DriverFixture = {
    operatorId: operator.id,
    operatorUserId: owner.id,
    vehicleId: vehicle.id,
    assignmentId: assignment.id,
    associationId: association.id,
    driverUserId: driverUser.id,
    driverProfileId: profile.id,
    userId: driverUser.id,
    email: driverUser.email ?? '',
    token: '',
  };
  if (options.online !== false) {
    await goOnline(fixture, options.lng ?? PICKUP.lng, options.lat ?? PICKUP.lat);
  }
  fixture.token = await tokenFor(driverUser);
  return fixture;
};

const goOnline = async (
  driver: Pick<DriverFixture, 'driverUserId' | 'driverProfileId'>,
  lng = PICKUP.lng,
  lat = PICKUP.lat,
): Promise<void> => {
  const result = await EligibilityService.evaluateOne(prisma, driver.driverUserId);
  if (!result.eligible) {
    const reasons = result.canonicalReasons.map((reason) => `${reason.code}: ${reason.message}`).join('; ');
    throw new Error(`Fixture driver cannot go online: ${reasons}`);
  }
  await EligibilityService.setAvailability(driver.driverUserId, true);
  // Redis presence is keyed by DriverProfile.id (ADR-002), not the account id.
  await LocationService.updateDriverLocation(asDriverId(driver.driverProfileId), lng, lat);
};

interface ApiResult {
  status: number;
  body: any;
  text: string;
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
  return { status: response.status, body: json, text: JSON.stringify(json) };
};

const expectStatus = (res: ApiResult, status: number): void =>
  assert.equal(res.status, status, res.text);

const createRideViaApi = async (
  customer: { token: string },
  overrides: {
    vehicleType?: 'Sedan' | 'SUV' | 'Hatchback';
    passengerCount?: number;
    pickup?: { address: string; lat: number; lng: number };
    destination?: { address: string; lat: number; lng: number };
  } = {},
): Promise<any> => {
  const vehicleType = overrides.vehicleType ?? 'Sedan';
  const pickup = overrides.pickup ?? { address: 'Aeroporto de Lisboa', ...PICKUP };
  const destination = overrides.destination ?? { address: 'Gare do Oriente', ...ORIENTE };
  const estimate = await call('POST', '/rides/estimate', customer.token, {
    pickupLat: pickup.lat,
    pickupLng: pickup.lng,
    dropoffLat: destination.lat,
    dropoffLng: destination.lng,
    vehicleType,
  });
  expectStatus(estimate, 200);
  const matching = (estimate.body.data?.estimates ?? estimate.body.data ?? []).find(
    (entry: any) => entry.vehicleType === vehicleType,
  );
  assert.ok(matching, `no estimate for ${vehicleType}: ${estimate.text}`);
  const created = await call('POST', '/rides', customer.token, {
    pickup,
    destination,
    vehicleType,
    passengerCount: overrides.passengerCount ?? 1,
    estimatedFare: matching.grandTotal,
  });
  expectStatus(created, 201);
  const ride = created.body.data.ride;
  rideIds.push(ride.id);
  await payForRide(ride.id);
  const paid = await prisma.ride.findUniqueOrThrow({ where: { id: ride.id } });
  return { ...ride, status: paid.status };
};

const findOfferForRide = async (rideId: string, driverProfileId?: string) =>
  prisma.rideOffer.findFirst({
    where: { rideId, ...(driverProfileId ? { driverProfileId } : {}) },
    orderBy: { offeredAt: 'desc' },
  });

const cleanup = async (): Promise<void> => {
  setRideEventTransport(null);
  setDispatchEventTransport(null);
  for (const socket of socketsToClose) socket.close();
  const profileIdsFromUsers = await prisma.driverProfile.findMany({
    where: { userId: { in: userIds } },
    select: { id: true },
  });
  const allProfileIds = [...new Set([...profileIds, ...profileIdsFromUsers.map((p) => p.id)])];
  const allRideIds = [
    ...new Set([
      ...rideIds,
      ...(
        await prisma.ride.findMany({
          where: { customerProfile: { userId: { in: userIds } } },
          select: { id: true },
        })
      ).map((r) => r.id),
    ]),
  ];

  await prisma.domainEventInbox.deleteMany({ where: { consumer: 'dispatch-ride-events' } });
  await prisma.dispatchEventOutbox.deleteMany({
    where: {
      OR: [
        ...(allRideIds.length > 0 ? [{ rideId: { in: allRideIds } }] : []),
        ...(allProfileIds.length > 0 ? [{ driverProfileId: { in: allProfileIds } }] : []),
      ],
    },
  });
  await prisma.payment.deleteMany({ where: { rideId: { in: allRideIds } } });
  await purgeCancellations(prisma, allRideIds);
  await prisma.ride.deleteMany({ where: { id: { in: allRideIds } } });
  await prisma.auditLog.deleteMany({
    where: { OR: [{ rideId: { in: allRideIds } }, { actorId: { in: userIds } }] },
  });
  await prisma.notification.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.rideAssignment.deleteMany({
    where: { driverProfileId: { in: allProfileIds } },
  });
  await prisma.rideOffer.deleteMany({ where: { driverProfileId: { in: allProfileIds } } });
  const assignments = await prisma.driverVehicleAssignment.findMany({
    where: { driverProfileId: { in: allProfileIds } },
    select: { id: true },
  });
  await prisma.driverVehicleAssignmentHistory.deleteMany({
    where: { assignmentId: { in: assignments.map((a) => a.id) } },
  });
  await prisma.driverVehicleAssignment.deleteMany({
    where: { driverProfileId: { in: allProfileIds } },
  });
  await prisma.driverOperatorAssociation.deleteMany({
    where: { driverProfileId: { in: allProfileIds } },
  });
  await prisma.driverDocument.deleteMany({ where: { driverProfileId: { in: allProfileIds } } });
  await prisma.driverDocumentRecord.deleteMany({ where: { driverProfileId: { in: allProfileIds } } });
  await prisma.driverEligibility.deleteMany({ where: { driverProfileId: { in: allProfileIds } } });
  await prisma.driverEligibilityHistory.deleteMany({
    where: { driverProfileId: { in: allProfileIds } },
  });
  await prisma.driverEligibilityAudit.deleteMany({
    where: { driverProfileId: { in: allProfileIds } },
  });
  await prisma.driverEligibilityOverride.deleteMany({
    where: { driverProfileId: { in: allProfileIds } },
  });
  await prisma.driverProfile.deleteMany({ where: { id: { in: allProfileIds } } });
  await prisma.vehicleDocument.deleteMany({ where: { vehicleId: { in: vehicleIds } } });
  await prisma.vehicleHistory.deleteMany({ where: { vehicleId: { in: vehicleIds } } });
  await prisma.vehicle.deleteMany({ where: { id: { in: vehicleIds } } });
  const adminProfiles = await prisma.adminProfile.findMany({
    where: { userId: { in: userIds } },
    select: { id: true },
  });
  // Admin audit rows are append-only and may reference fixture accounts. Keep only the accounts
  // referenced by those immutable rows; the database is thrown away.
  const auditRefs = await prisma.adminAuditLog.findMany({
    where: {
      OR: [
        { actorUserId: { in: userIds } },
        { targetUserId: { in: userIds } },
        { actorAdminProfileId: { in: adminProfiles.map((profile) => profile.id) } },
      ],
    },
    select: { actorUserId: true, targetUserId: true, actorAdminProfileId: true },
  });
  const auditedUserIds = new Set(
    auditRefs.flatMap((row) =>
      [row.actorUserId, row.targetUserId].filter((id): id is string => typeof id === 'string'),
    ),
  );
  const auditedAdminProfileIds = new Set(
    auditRefs
      .map((row) => row.actorAdminProfileId)
      .filter((id): id is string => typeof id === 'string'),
  );
  const removableAdminProfileIds = adminProfiles
    .map((profile) => profile.id)
    .filter((id) => !auditedAdminProfileIds.has(id));
  await prisma.adminProfile.deleteMany({ where: { id: { in: removableAdminProfileIds } } });
  await prisma.tvdeOperator.deleteMany({ where: { id: { in: operatorIds } } });
  await prisma.session.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.user.deleteMany({
    where: { id: { in: userIds.filter((id) => !auditedUserIds.has(id)) } },
  });
  await prisma.zone.deleteMany({ where: { name: { startsWith: `Part14-Zone-${RUN}` } } });
  await redis.flushdb().catch(() => undefined);
};

async function main(): Promise<void> {
  try {
    await redis.flushdb();
    const app = createApp();
    httpServer = http.createServer(app);
    socketServer = initSocketServer(httpServer);
    NotificationService.setIo(socketServer);
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const address = httpServer.address() as AddressInfo;
    base = `http://127.0.0.1:${address.port}`;
    const admin = await makeAdmin();
    void admin;

    // ------------------------------------------------------------------ 14B discovery
    await test('14B discovers nearby online Driver and cleans stale/offline Redis presence', async () => {
      overrideDispatchConfig({
        initialRadiusKm: 1,
        radiusStepKm: 5,
        maxRadiusKm: 15,
        maxRounds: 3,
        maxSearchRounds: 3,
        retryDelaySeconds: 0,
        offerTimeoutSeconds: 20,
        offerBatchSize: 1,
      });
      const customer = await makeCustomer('discovery');
      const near = await makeDriver('near');
      const stale = await makeDriver('stale');
      const offline = await makeDriver('offline', { online: false });
      // Stale presence: GEO + availability but expired heartbeat/location.
      await LocationService.updateDriverLocation(asDriverId(stale.driverProfileId), PICKUP.lng, PICKUP.lat);
      await redis.del(DispatchKeys.driverHeartbeat(asDriverId(stale.driverProfileId)), DispatchKeys.driverLocation(asDriverId(stale.driverProfileId)));
      // Offline with stale Redis geo/location but DB isAvailable=false.
      await LocationService.updateDriverLocation(asDriverId(offline.driverProfileId), PICKUP.lng, PICKUP.lat);

      const ride = await createRideViaApi(customer);
      const offer = await findOfferForRide(ride.id);
      assert.ok(offer, 'nearby eligible Driver receives an offer');
      assert.equal(offer.driverProfileId, near.driverProfileId);
      assert.equal(offer.status, 'SENT');
      assert.ok(offer.expiresAt && offer.expiresAt.getTime() > Date.now());
      assert.equal(offer.deliveryStatus, 'DELIVERY_FAILED', 'no connected socket: durable offer remains');
      assert.equal(await findOfferForRide(ride.id, stale.driverProfileId), null);
      assert.equal(await findOfferForRide(ride.id, offline.driverProfileId), null);
      const staleGeo = await redis.zscore(ACTIVE_DRIVERS_GEO_KEY, stale.driverProfileId);
      assert.equal(staleGeo, null, 'stale GEO entry removed');
      const offlineGeo = await redis.zscore(ACTIVE_DRIVERS_GEO_KEY, offline.driverProfileId);
      assert.equal(offlineGeo, null, 'offline GEO entry removed during reconcile');
      assert.equal(await redis.exists(DispatchKeys.driverHeartbeat(asDriverId(stale.driverProfileId))), 0);
    });

    await test('14B expands search radius in bounded rounds to find a farther Driver', async () => {
      overrideDispatchConfig({
        initialRadiusKm: 1,
        radiusStepKm: 5,
        maxRadiusKm: 15,
        maxRounds: 3,
        maxSearchRounds: 3,
        retryDelaySeconds: 0,
        offerTimeoutSeconds: 20,
        offerBatchSize: 1,
      });
      const customer = await makeCustomer('radius');
      const far = await makeDriver('far', { lng: PICKUP.lng, lat: PICKUP.lat + 0.04 }); // ~4.4 km
      const ride = await createRideViaApi(customer);
      assert.equal(await findOfferForRide(ride.id, far.driverProfileId), null, 'outside initial 1km');
      const sessionBefore = await prisma.dispatchSession.findFirstOrThrow({ where: { rideId: ride.id } });
      assert.equal(sessionBefore.searchRound, 2, 'first empty round scheduled the expanded round');
      assert.equal(sessionBefore.currentRadiusKm, 6);
      await advanceDispatchForRide(ride.id);
      const offer = await findOfferForRide(ride.id, far.driverProfileId);
      assert.ok(offer, 'far Driver offered after radius expansion');
      const sessionAfter = await prisma.dispatchSession.findUniqueOrThrow({ where: { id: sessionBefore.id } });
      assert.equal(sessionAfter.searchRound, 2);
      assert.equal(sessionAfter.currentRadiusKm, 6);
      assert.ok(
        await prisma.dispatchHistory.findFirst({
          where: { dispatchSessionId: sessionBefore.id, action: 'SEARCH_ROUND_ADVANCED' },
        }),
      );
    });

    await test('14B applies eligibility, Operator, association, Vehicle, category and capacity filters', async () => {
      overrideDispatchConfig({
        initialRadiusKm: 5,
        radiusStepKm: 5,
        maxRadiusKm: 20,
        maxRounds: 3,
        maxSearchRounds: 3,
        retryDelaySeconds: 0,
        offerTimeoutSeconds: 20,
        offerBatchSize: 1,
      });
      const customer = await makeCustomer('filters');
      const eligible = await makeDriver('filter-eligible', { capacity: 4 });
      const wrongType = await makeDriver('filter-type', { vehicleType: 'SUV' });
      const wrongClass = await makeDriver('filter-class', { vehicleClass: 'COMFORT' });
      const lowCapacity = await makeDriver('filter-capacity', { capacity: 3 });
      const operatorSuspended = await makeDriver('filter-operator', {
        operatorStatus: 'SUSPENDED',
        online: false,
      });
      const associationSuspended = await makeDriver('filter-assoc', {
        associationStatus: 'SUSPENDED',
        online: false,
      });
      const vehicleSuspended = await makeDriver('filter-vehicle', {
        vehicleApprovalStatus: 'SUSPENDED',
        online: false,
      });
      for (const driver of [operatorSuspended, associationSuspended, vehicleSuspended]) {
        await prisma.driverProfile.update({
          where: { id: driver.driverProfileId },
          data: { isAvailable: true },
        });
        await LocationService.updateDriverLocation(asDriverId(driver.driverProfileId), PICKUP.lng, PICKUP.lat);
      }
      const ride = await createRideViaApi(customer, { passengerCount: 4 });
      const offers = await prisma.rideOffer.findMany({ where: { rideId: ride.id } });
      assert.equal(offers.length, 1, JSON.stringify(offers));
      assert.equal(offers[0].driverProfileId, eligible.driverProfileId);
      for (const excluded of [wrongType, wrongClass, lowCapacity, operatorSuspended, associationSuspended, vehicleSuspended]) {
        assert.equal(offers.some((offer) => offer.driverProfileId === excluded.driverProfileId), false);
      }
    });

    await test('14B enforces service area filter when configured', async () => {
      overrideDispatchConfig({
        initialRadiusKm: 5,
        radiusStepKm: 5,
        maxRadiusKm: 20,
        maxRounds: 2,
        maxSearchRounds: 2,
        retryDelaySeconds: 0,
        offerBatchSize: 1,
      });
      const porto = { lat: 41.1579, lng: -8.6291 };
      const driver = await makeDriver('service-area', { lng: porto.lng, lat: porto.lat });
      const customer = await makeCustomer('service-area');
      await prisma.zone.create({
        data: {
          name: `Part14-Zone-${RUN}-${next('Z')}`,
          type: 'RESTRICTED',
          polygon: [
            [40.0, -8.0],
            [40.0, -7.0],
            [41.0, -7.0],
            [41.0, -8.0],
          ],
          isActive: true,
        },
      });
      overrideRideConfig({ serviceAreaEnforced: true });
      const ride = await prisma.ride.create({
        data: {
          rideReference: `RIDE-TEST-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
          customerId: customer.profile.id,
          vehicleType: 'Sedan',
          vehicleClass: 'ECONOMY',
          pickupAddress: 'Porto',
          pickupLatitude: porto.lat,
          pickupLongitude: porto.lng,
          dropoffAddress: 'Porto destination',
          dropoffLatitude: porto.lat + 0.02,
          dropoffLongitude: porto.lng - 0.02,
          passengerCount: 1,
          estimatedFare: 10,
          status: 'SEARCHING',
          searchStartedAt: new Date(),
        },
      });
      rideIds.push(ride.id);
      await recordPayment(ride.id);
      await startDispatchForRide(ride.id);
      assert.equal(await findOfferForRide(ride.id, driver.driverProfileId), null, 'pickup outside zone has no candidates');
      overrideRideConfig({ serviceAreaEnforced: false });
    });

    // ------------------------------------------------------------------ 14C offers & driver APIs
    await test('14C own-offer authorization, reject, duplicate response and availability APIs', async () => {
      overrideDispatchConfig({
        initialRadiusKm: 5,
        radiusStepKm: 5,
        maxRadiusKm: 20,
        maxRounds: 2,
        maxSearchRounds: 2,
        retryDelaySeconds: 0,
        offerTimeoutSeconds: 20,
        offerBatchSize: 2,
      });
      const customer = await makeCustomer('offers');
      const first = await makeDriver('offer-one');
      const second = await makeDriver('offer-two');
      const ride = await createRideViaApi(customer);
      const offers = await prisma.rideOffer.findMany({ where: { rideId: ride.id } });
      assert.equal(offers.length, 2, 'configured small batch delivered to two Drivers');
      const firstOffer = offers.find((offer) => offer.driverProfileId === first.driverProfileId)!;
      const secondOffer = offers.find((offer) => offer.driverProfileId === second.driverProfileId)!;

      const ownList = await call('GET', '/driver/dispatch/offers', first.token);
      expectStatus(ownList, 200);
      assert.equal(ownList.body.data.offers.length, 1);
      assert.equal(ownList.body.data.offers[0].offerId, firstOffer.id);
      assert.equal(ownList.body.data.offers[0].ride.pickup.address, 'Aeroporto de Lisboa');
      assert.equal((ownList.text.match(/customer@deligo/g) ?? []).length, 0);

      const notOwned = await call('POST', `/driver/dispatch/offers/${firstOffer.id}/accept`, second.token);
      expectStatus(notOwned, 403);
      assert.equal(notOwned.body.code, 'OFFER_NOT_OWNED');

      const status = await call('GET', '/driver/dispatch/status', first.token);
      expectStatus(status, 200);
      assert.equal(status.body.data.status.driverProfileId, first.driverProfileId);
      assert.equal(status.body.data.status.isAvailable, true);
      assert.equal(status.body.data.status.hasFreshLocation, true);
      assert.equal(status.body.data.status.activeOfferCount, 1);

      const offline = await call('PATCH', '/driver/dispatch/availability', first.token, { isAvailable: false });
      expectStatus(offline, 200);
      assert.equal(offline.body.data.status.isAvailable, false);
      const online = await call('PATCH', '/driver/dispatch/availability', first.token, { isAvailable: true });
      expectStatus(online, 200);
      assert.equal(online.body.data.status.isAvailable, true);
      await goOnline(first);

      const rejected = await call('POST', `/driver/dispatch/offers/${firstOffer.id}/reject`, first.token, {
        rejectionReason: 'Too far',
      });
      expectStatus(rejected, 200);
      assert.equal(rejected.body.data.offer.status, 'REJECTED');
      assert.equal(rejected.body.data.offer.rejectionReason, 'Too far');
      const duplicateReject = await call('POST', `/driver/dispatch/offers/${firstOffer.id}/reject`, first.token, {});
      expectStatus(duplicateReject, 200);
      assert.equal(duplicateReject.body.data.alreadyRejected, true);
      const attempt = await prisma.dispatchAttempt.findFirstOrThrow({
        where: { offerId: firstOffer.id },
      });
      assert.equal(attempt.status, 'REJECTED');
      assert.equal(attempt.rejectionReason, 'Too far');

      const accepted = await call('POST', `/driver/dispatch/offers/${secondOffer.id}/accept`, second.token);
      expectStatus(accepted, 200);
      assert.equal(accepted.body.data.ride.status, 'DRIVER_ASSIGNED');
      assert.equal(accepted.body.data.ride.driverProfileId, second.driverProfileId);
      const duplicateAccept = await call('POST', `/driver/dispatch/offers/${secondOffer.id}/accept`, second.token);
      expectStatus(duplicateAccept, 200);
      assert.equal(duplicateAccept.body.data.alreadyAccepted, true);
      const rejectAfterAccept = await call('POST', `/driver/dispatch/offers/${secondOffer.id}/reject`, second.token, {});
      expectStatus(rejectAfterAccept, 409);
      assert.equal(rejectAfterAccept.body.code, 'OFFER_ALREADY_RESPONDED');
    });

    await test('14C offer timeout marks TIMED_OUT, releases reservation and continues dispatch', async () => {
      overrideDispatchConfig({
        initialRadiusKm: 5,
        radiusStepKm: 5,
        maxRadiusKm: 20,
        maxRounds: 2,
        maxSearchRounds: 2,
        retryDelaySeconds: 0,
        offerTimeoutSeconds: 5,
        offerBatchSize: 1,
      });
      const customer = await makeCustomer('timeout');
      const first = await makeDriver('timeout-one');
      const ride = await createRideViaApi(customer, { pickup: { address: 'Aeroporto de Lisboa', ...PICKUP } });
      const offer = await findOfferForRide(ride.id, first.driverProfileId);
      assert.ok(offer);
      const future = new Date(Date.now() + 10_000);
      const expired = await expireDueDispatchOffers({ now: future, limit: 5_000 });
      assert.ok(expired.expiredOfferIds.includes(offer.id));
      const timedOut = await prisma.rideOffer.findUniqueOrThrow({ where: { id: offer.id } });
      assert.equal(timedOut.status, 'TIMED_OUT');
      const attempt = await prisma.dispatchAttempt.findFirstOrThrow({ where: { offerId: offer.id } });
      assert.equal(attempt.status, 'TIMED_OUT');
      const session = await prisma.dispatchSession.findFirstOrThrow({ where: { rideId: ride.id } });
      assert.equal(session.status, 'SEARCHING');
      const lateAccept = await call('POST', `/driver/dispatch/offers/${offer.id}/accept`, first.token);
      expectStatus(lateAccept, 409);
      assert.equal(lateAccept.body.code, 'OFFER_EXPIRED');
      const rideAfter = await prisma.ride.findUniqueOrThrow({ where: { id: ride.id } });
      assert.equal(rideAfter.status, 'SEARCHING');
      assert.equal(rideAfter.driverProfileId, null);
    });

    await test('14C duplicate expiry is idempotent', async () => {
      overrideDispatchConfig({
        initialRadiusKm: 5,
        radiusStepKm: 5,
        maxRadiusKm: 20,
        maxRounds: 2,
        maxSearchRounds: 2,
        retryDelaySeconds: 0,
        offerTimeoutSeconds: 5,
        offerBatchSize: 1,
      });
      const customer = await makeCustomer('timeout-idem');
      const driver = await makeDriver('timeout-idem-driver');
      const ride = await createRideViaApi(customer);
      const offer = await findOfferForRide(ride.id, driver.driverProfileId);
      assert.ok(offer);
      const first = await expireDueDispatchOffers({
        now: new Date(Date.now() + 10_000),
        limit: 5_000,
      });
      const second = await expireDueDispatchOffers({
        now: new Date(Date.now() + 10_000),
        limit: 5_000,
      });
      assert.ok(first.expiredOfferIds.includes(offer.id));
      assert.equal(second.expiredOfferIds.includes(offer.id), false);
    });

    // ------------------------------------------------------------------ 14D assignment & races
    await test('14D two simultaneous accepts produce exactly one assignment', async () => {
      overrideDispatchConfig({
        initialRadiusKm: 5,
        radiusStepKm: 5,
        maxRadiusKm: 20,
        maxRounds: 2,
        maxSearchRounds: 2,
        retryDelaySeconds: 0,
        offerTimeoutSeconds: 20,
        offerBatchSize: 2,
      });
      const customer = await makeCustomer('race');
      const first = await makeDriver('race-one');
      const second = await makeDriver('race-two');
      const ride = await createRideViaApi(customer);
      const offers = await prisma.rideOffer.findMany({ where: { rideId: ride.id } });
      assert.equal(offers.length, 2);
      const firstOffer = offers.find((offer) => offer.driverProfileId === first.driverProfileId)!;
      const secondOffer = offers.find((offer) => offer.driverProfileId === second.driverProfileId)!;
      const outcomes = await Promise.allSettled([
        call('POST', `/driver/dispatch/offers/${firstOffer.id}/accept`, first.token),
        call('POST', `/driver/dispatch/offers/${secondOffer.id}/accept`, second.token),
      ]);
      const successResponses = outcomes.filter(
        (outcome): outcome is PromiseFulfilledResult<ApiResult> =>
          outcome.status === 'fulfilled' && outcome.value.status === 200,
      );
      const errorResponses = outcomes.filter(
        (outcome): outcome is PromiseFulfilledResult<ApiResult> =>
          outcome.status === 'fulfilled' && outcome.value.status !== 200,
      );
      assert.equal(successResponses.length, 1, JSON.stringify(outcomes));
      assert.equal(errorResponses.length, 1, JSON.stringify(outcomes));
      const won = await prisma.ride.findUniqueOrThrow({ where: { id: ride.id } });
      assert.equal(won.status, 'DRIVER_ASSIGNED');
      assert.ok(won.driverProfileId === first.driverProfileId || won.driverProfileId === second.driverProfileId);
      assert.equal(await prisma.rideAssignment.count({ where: { rideId: ride.id, status: 'ACTIVE' } }), 1);
      assert.ok(won.driverProfileId);
      const winnerProfileId = won.driverProfileId;
      const winnerOffer = offers.find((offer) => offer.driverProfileId === winnerProfileId)!;
      const loserOffer = offers.find((offer) => offer.driverProfileId !== winnerProfileId)!;
      const offersAfter = await prisma.rideOffer.findMany({ where: { rideId: ride.id } });
      assert.equal(offersAfter.find((offer) => offer.id === winnerOffer.id)?.status, 'ACCEPTED');
      assert.equal(offersAfter.find((offer) => offer.id === loserOffer.id)?.status, 'WITHDRAWN');
      const loserAttempt = await prisma.dispatchAttempt.findFirstOrThrow({
        where: { offerId: loserOffer.id },
      });
      assert.equal(loserAttempt.status, 'WITHDRAWN');
      const session = await prisma.dispatchSession.findFirstOrThrow({ where: { rideId: ride.id } });
      assert.equal(session.status, 'ASSIGNED');
    });

    await test('14D second Driver cannot take over Ride in DRIVER_ASSIGNED / ARRIVING / ARRIVED', async () => {
      overrideDispatchConfig({
        initialRadiusKm: 5,
        radiusStepKm: 5,
        maxRadiusKm: 20,
        maxRounds: 2,
        maxSearchRounds: 2,
        retryDelaySeconds: 0,
        offerTimeoutSeconds: 20,
        offerBatchSize: 2,
      });
      const customer = await makeCustomer('takeover');
      const first = await makeDriver('takeover-one');
      const second = await makeDriver('takeover-two');
      const ride = await createRideViaApi(customer);
      const offers = await prisma.rideOffer.findMany({ where: { rideId: ride.id } });
      const firstOffer = offers.find((offer) => offer.driverProfileId === first.driverProfileId)!;
      const secondOffer = offers.find((offer) => offer.driverProfileId === second.driverProfileId)!;
      const accepted = await call('POST', `/driver/dispatch/offers/${firstOffer.id}/accept`, first.token);
      expectStatus(accepted, 200);

      const scenarios = [
        { path: null, status: 'DRIVER_ASSIGNED' },
        { path: 'arriving', status: 'DRIVER_ARRIVING' },
        { path: 'arrived', status: 'DRIVER_ARRIVED' },
      ] as const;

      for (const scenario of scenarios) {
        if (scenario.path) {
          expectStatus(
            await call('POST', `/driver/rides/${ride.id}/${scenario.path}`, first.token, {
              lat: PICKUP.lat,
              lng: PICKUP.lng,
            }),
            200,
          );
        }
        const takeover = await call('POST', `/driver/dispatch/offers/${secondOffer.id}/accept`, second.token);
        expectStatus(takeover, 409);
        assert.equal(takeover.body.code, 'RIDE_ALREADY_ASSIGNED');
        const compatibility = await call('PATCH', `/rides/${ride.id}/accept`, second.token);
        expectStatus(compatibility, 409);
        assert.equal(compatibility.body.code, 'RIDE_ALREADY_ASSIGNED');
        const stored = await prisma.ride.findUniqueOrThrow({ where: { id: ride.id } });
        assert.equal(stored.status, scenario.status);
        assert.equal(stored.driverProfileId, first.driverProfileId);
        assert.equal(await prisma.rideAssignment.count({ where: { rideId: ride.id, status: 'ACTIVE' } }), 1);
      }
    });

    await test('14D Driver becoming ineligible between offer and accept blocks assignment; ongoing ride is never cancelled', async () => {
      overrideDispatchConfig({
        initialRadiusKm: 5,
        radiusStepKm: 5,
        maxRadiusKm: 20,
        maxRounds: 2,
        maxSearchRounds: 2,
        retryDelaySeconds: 0,
        offerTimeoutSeconds: 20,
        offerBatchSize: 1,
      });
      const customer = await makeCustomer('ineligible');
      const first = await makeDriver('ineligible-one');
      const second = await makeDriver('ineligible-two');
      const ride = await createRideViaApi(customer);
      const offers = await prisma.rideOffer.findMany({ where: { rideId: ride.id } });
      assert.equal(offers.length, 1);
      const offer = offers[0];
      const blockedDriver = offer.driverProfileId === first.driverProfileId ? first : second;
      const nextDriver = blockedDriver.driverProfileId === first.driverProfileId ? second : first;
      await prisma.driverEligibilityOverride.create({
        data: { driverProfileId: blockedDriver.driverProfileId, kind: 'BLOCK', reason: 'Part14 test block' },
      });
      const blocked = await call('POST', `/driver/dispatch/offers/${offer.id}/accept`, blockedDriver.token);
      expectStatus(blocked, 403);
      assert.equal(blocked.body.code, 'DRIVER_NOT_ELIGIBLE');
      const stillSearching = await prisma.ride.findUniqueOrThrow({ where: { id: ride.id } });
      assert.equal(stillSearching.status, 'SEARCHING');
      assert.equal(stillSearching.driverProfileId, null);
      assert.equal(await prisma.rideAssignment.count({ where: { rideId: ride.id } }), 0);

      const reconciled = await reconcileEligibilityForActiveOffers({ limit: 5_000 });
      assert.ok(reconciled.withdrawn >= 1);
      const withdrawn = await prisma.rideOffer.findUniqueOrThrow({ where: { id: offer.id } });
      assert.equal(withdrawn.status, 'WITHDRAWN');
      await advanceDispatchForRide(ride.id);
      const nextOffer = await findOfferForRide(ride.id, nextDriver.driverProfileId);
      assert.ok(nextOffer, 'dispatch continues to next eligible candidate');

      // Ongoing assigned Ride must not be cancelled by a standing eligibility change.
      const accepted = await call('POST', `/driver/dispatch/offers/${nextOffer.id}/accept`, nextDriver.token);
      expectStatus(accepted, 200);
      expectStatus(
        await call('POST', `/driver/rides/${ride.id}/arriving`, nextDriver.token, { lat: PICKUP.lat, lng: PICKUP.lng }),
        200,
      );
      expectStatus(
        await call('POST', `/driver/rides/${ride.id}/arrived`, nextDriver.token, { lat: PICKUP.lat, lng: PICKUP.lng }),
        200,
      );
      expectStatus(await call('POST', `/driver/rides/${ride.id}/start`, nextDriver.token, { lat: PICKUP.lat, lng: PICKUP.lng }), 200);
      await prisma.driverEligibilityOverride.create({
        data: { driverProfileId: nextDriver.driverProfileId, kind: 'BLOCK', reason: 'Part14 ongoing ride check' },
      });
      await reconcileEligibilityForActiveOffers({ limit: 5_000 });
      const ongoing = await prisma.ride.findUniqueOrThrow({ where: { id: ride.id } });
      assert.equal(ongoing.status, 'IN_PROGRESS');
      assert.equal(ongoing.driverProfileId, nextDriver.driverProfileId);
    });

    await test('14D authorized reassignment clears arrival state, reconciles previous Driver and starts new round; IN_PROGRESS protected', async () => {
      overrideDispatchConfig({
        initialRadiusKm: 5,
        radiusStepKm: 5,
        maxRadiusKm: 20,
        maxRounds: 3,
        maxSearchRounds: 3,
        retryDelaySeconds: 0,
        offerTimeoutSeconds: 20,
        offerBatchSize: 1,
      });
      const customer = await makeCustomer('reassign');
      const admin = await makeAdmin();
      const first = await makeDriver('reassign-one');
      const second = await makeDriver('reassign-two', { online: false });
      const ride = await createRideViaApi(customer);
      const firstOffer = await findOfferForRide(ride.id, first.driverProfileId);
      assert.ok(firstOffer);
      await goOnline(second);
      expectStatus(await call('POST', `/driver/dispatch/offers/${firstOffer.id}/accept`, first.token), 200);
      expectStatus(
        await call('POST', `/driver/rides/${ride.id}/arriving`, first.token, { lat: PICKUP.lat, lng: PICKUP.lng }),
        200,
      );
      expectStatus(
        await call('POST', `/driver/rides/${ride.id}/arrived`, first.token, { lat: PICKUP.lat, lng: PICKUP.lng }),
        200,
      );
      const before = await prisma.ride.findUniqueOrThrow({ where: { id: ride.id } });
      assert.ok(before.driverArrivingAt && before.arrivedAt);

      const previousSession = await prisma.dispatchSession.findFirstOrThrow({
        where: { rideId: ride.id },
        orderBy: { createdAt: 'desc' },
      });

      const reassigned = await reassignRideWithNewDispatch({
        rideId: ride.id,
        actor: { id: admin.user.id, role: 'ADMIN' },
        reason: 'Operational reassignment',
      });
      assert.equal(reassigned.previousDriverProfileId, first.driverProfileId);
      const rideAfter = await prisma.ride.findUniqueOrThrow({ where: { id: ride.id } });
      assert.equal(rideAfter.status, 'SEARCHING');
      assert.equal(rideAfter.driverProfileId, null);
      assert.equal(rideAfter.driverArrivingAt, null);
      assert.equal(rideAfter.arrivedAt, null);
      assert.equal(rideAfter.operatorId, null);
      assert.equal(rideAfter.vehicleId, null);

      const firstAssignment = await prisma.rideAssignment.findFirstOrThrow({
        where: { rideId: ride.id, driverProfileId: first.driverProfileId },
      });
      assert.equal(firstAssignment.status, 'REASSIGNED');
      const firstProfile = await prisma.driverProfile.findUniqueOrThrow({ where: { id: first.driverProfileId } });
      assert.equal(firstProfile.isAvailable, true, 'previous Driver availability reconciled');
      assert.equal(firstProfile.resumeOnlineAfterRide, false);
      const newSession = await prisma.dispatchSession.findUniqueOrThrow({ where: { id: reassigned.sessionId! } });
      assert.equal(newSession.status, 'WAITING_FOR_RESPONSE');
      assert.equal(newSession.previousDriverProfileId, first.driverProfileId);
      assert.equal(newSession.restartedFromSessionId, previousSession.id);
      assert.equal(
        await prisma.auditLog.count({ where: { rideId: ride.id, action: 'RIDE_ASSIGNMENT_RELEASED' } }),
        1,
      );
      const secondOffer = await findOfferForRide(ride.id, second.driverProfileId);
      assert.ok(secondOffer, 'new dispatch round offers the other eligible Driver');
      const firstOfferAfter = await prisma.rideOffer.findUniqueOrThrow({ where: { id: firstOffer.id } });
      assert.equal(firstOfferAfter.status, 'WITHDRAWN');
      expectStatus(await call('POST', `/driver/dispatch/offers/${secondOffer.id}/accept`, second.token), 200);

      // Existing Admin reassignment endpoint remains an authoritative boundary.
      const third = await makeDriver('reassign-three');
      const viaAdmin = await call('POST', `/admin/rides/${ride.id}/reassign`, admin.token, {
        driverId: third.driverProfileId,
        reason: 'Admin direct reassign',
      });
      expectStatus(viaAdmin, 200);
      assert.equal(viaAdmin.body.data.reassigned, true);
      const afterDirect = await prisma.ride.findUniqueOrThrow({ where: { id: ride.id } });
      assert.equal(afterDirect.driverProfileId, third.driverProfileId);
      assert.equal(afterDirect.arrivedAt, null);
      const reassignAudit = await prisma.adminAuditLog.findFirst({
        where: { resourceId: ride.id, eventType: 'dispatch.ride.reassigned' },
      });
      assert.equal(reassignAudit?.actorUserId, admin.user.id);
      assert.equal(reassignAudit?.reason, 'Admin direct reassign');

      // IN_PROGRESS is strictly protected from reassignment.
      expectStatus(
        await call('POST', `/driver/rides/${ride.id}/arriving`, third.token, { lat: PICKUP.lat, lng: PICKUP.lng }),
        200,
      );
      expectStatus(
        await call('POST', `/driver/rides/${ride.id}/arrived`, third.token, { lat: PICKUP.lat, lng: PICKUP.lng }),
        200,
      );
      expectStatus(await call('POST', `/driver/rides/${ride.id}/start`, third.token, { lat: PICKUP.lat, lng: PICKUP.lng }), 200);
      const inProgressReassign = await call('POST', `/admin/rides/${ride.id}/reassign`, admin.token, {
        driverId: second.driverProfileId,
        reason: 'Should fail',
      });
      expectStatus(inProgressReassign, 409);
      await assert.rejects(
        reassignRideWithNewDispatch({
          rideId: ride.id,
          actor: { id: admin.user.id, role: 'ADMIN' },
          reason: 'Should fail',
        }),
      );
      const stillProgress = await prisma.ride.findUniqueOrThrow({ where: { id: ride.id } });
      assert.equal(stillProgress.status, 'IN_PROGRESS');
      assert.equal(stillProgress.driverProfileId, third.driverProfileId);
    });

    await test('14D optional configured DRIVER_CANCELLATION starts a new dispatch round instead of cancelling', async () => {
      overrideDispatchConfig({
        initialRadiusKm: 5,
        radiusStepKm: 5,
        maxRadiusKm: 20,
        maxRounds: 3,
        maxSearchRounds: 3,
        retryDelaySeconds: 0,
        offerTimeoutSeconds: 20,
        offerBatchSize: 1,
        autoReassignCases: ['DRIVER_CANCELLATION'],
      });
      const customer = await makeCustomer('auto-reassign');
      const first = await makeDriver('auto-reassign-one');
      const second = await makeDriver('auto-reassign-two', { online: false });
      const ride = await createRideViaApi(customer);
      const firstOffer = await findOfferForRide(ride.id, first.driverProfileId);
      assert.ok(firstOffer);
      expectStatus(await call('POST', `/driver/dispatch/offers/${firstOffer.id}/accept`, first.token), 200);
      await goOnline(second);
      const cancelled = await call('POST', `/driver/rides/${ride.id}/cancel`, first.token, {
        reason: 'Driver cannot complete pickup',
      });
      expectStatus(cancelled, 200);
      assert.equal(cancelled.body.data.ride.status, 'SEARCHING');
      const rideAfter = await prisma.ride.findUniqueOrThrow({ where: { id: ride.id } });
      assert.equal(rideAfter.status, 'SEARCHING');
      assert.equal(rideAfter.driverProfileId, null);
      const previousAssignment = await prisma.rideAssignment.findFirstOrThrow({
        where: { rideId: ride.id, driverProfileId: first.driverProfileId },
      });
      assert.equal(previousAssignment.status, 'REASSIGNED');
      const secondOffer = await findOfferForRide(ride.id, second.driverProfileId);
      assert.ok(secondOffer, 'new dispatch round offers the next Driver after configured driver cancel');
    });

    await test('14D cancellation withdraws offers, marks session cancelled and rejects late accept; cancel/accept race is safe', async () => {
      overrideDispatchConfig({
        initialRadiusKm: 5,
        radiusStepKm: 5,
        maxRadiusKm: 20,
        maxRounds: 2,
        maxSearchRounds: 2,
        retryDelaySeconds: 0,
        offerTimeoutSeconds: 20,
        offerBatchSize: 1,
      });
      const customer = await makeCustomer('cancel');
      const driver = await makeDriver('cancel-driver');
      const ride = await createRideViaApi(customer);
      const offer = await findOfferForRide(ride.id, driver.driverProfileId);
      assert.ok(offer);
      const cancelled = await call('POST', `/rides/${ride.id}/cancel`, customer.token, {
        reason: 'Customer cancelled while searching',
      });
      expectStatus(cancelled, 200);
      assert.equal(cancelled.body.data.ride.status, 'CANCELLED');
      const offerAfter = await prisma.rideOffer.findUniqueOrThrow({ where: { id: offer.id } });
      assert.equal(offerAfter.status, 'WITHDRAWN');
      const attemptAfter = await prisma.dispatchAttempt.findFirstOrThrow({ where: { offerId: offer.id } });
      assert.equal(attemptAfter.status, 'WITHDRAWN');
      const session = await prisma.dispatchSession.findFirstOrThrow({ where: { rideId: ride.id } });
      assert.equal(session.status, 'CANCELLED');
      assert.equal(await prisma.rideAssignment.count({ where: { rideId: ride.id } }), 0);
      const lateAccept = await call('POST', `/driver/dispatch/offers/${offer.id}/accept`, driver.token);
      expectStatus(lateAccept, 409);
      assert.equal(lateAccept.body.code, 'INVALID_RIDE_STATUS');
      const repeatCancel = await call('POST', `/rides/${ride.id}/cancel`, customer.token, { reason: 'Again' });
      expectStatus(repeatCancel, 200);

      // Cancel/accept race (isolate the new driver from the previous scenario's online Driver).
      await prisma.driverProfile.update({
        where: { id: driver.driverProfileId },
        data: { isAvailable: false },
      });
      await redis.flushdb();
      const raceCustomer = await makeCustomer('cancel-race');
      const raceDriver = await makeDriver('cancel-race-driver');
      const raceRide = await createRideViaApi(raceCustomer);
      const raceOffer = await findOfferForRide(raceRide.id, raceDriver.driverProfileId);
      assert.ok(raceOffer);
      const [cancelResult, acceptResult] = await Promise.allSettled([
        call('POST', `/rides/${raceRide.id}/cancel`, raceCustomer.token, { reason: 'Race cancel' }),
        call('POST', `/driver/dispatch/offers/${raceOffer.id}/accept`, raceDriver.token),
      ]);
      assert.equal(cancelResult.status, 'fulfilled');
      assert.equal(acceptResult.status, 'fulfilled');
      const finalRide = await prisma.ride.findUniqueOrThrow({ where: { id: raceRide.id } });
      if (finalRide.status === 'CANCELLED') {
        assert.equal(await prisma.rideAssignment.count({ where: { rideId: raceRide.id, status: 'ACTIVE' } }), 0);
        assert.equal(
          await prisma.rideOffer.count({
            where: { rideId: raceRide.id, status: { in: ['PENDING', 'SENT'] } },
          }),
          0,
        );
      } else {
        assert.equal(finalRide.status, 'DRIVER_ASSIGNED');
        assert.equal(await prisma.rideAssignment.count({ where: { rideId: raceRide.id, status: 'ACTIVE' } }), 1);
        assert.equal(
          await prisma.dispatchSession.count({
            where: { rideId: raceRide.id, status: { in: ['PENDING', 'SEARCHING', 'OFFER_SENT', 'WAITING_FOR_RESPONSE'] } },
          }),
          0,
        );
      }
    });

    // ------------------------------------------------------------------ 14E reliability
    await test('14E worker crash after Ride commit before dispatch start is recovered idempotently', async () => {
      overrideDispatchConfig({
        initialRadiusKm: 5,
        radiusStepKm: 5,
        maxRadiusKm: 20,
        maxRounds: 2,
        maxSearchRounds: 2,
        retryDelaySeconds: 0,
        offerTimeoutSeconds: 20,
        offerBatchSize: 1,
      });
      const customer = await makeCustomer('recovery');
      const driver = await makeDriver('recovery-driver');
      const ride = await prisma.ride.create({
        data: {
          rideReference: `RIDE-TEST-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
          customerId: customer.profile.id,
          vehicleType: 'Sedan',
          vehicleClass: 'ECONOMY',
          pickupAddress: 'Aeroporto de Lisboa',
          pickupLatitude: PICKUP.lat,
          pickupLongitude: PICKUP.lng,
          dropoffAddress: 'Gare do Oriente',
          dropoffLatitude: ORIENTE.lat,
          dropoffLongitude: ORIENTE.lng,
          passengerCount: 1,
          estimatedFare: 10,
          status: 'SEARCHING',
          searchStartedAt: new Date(),
        },
      });
      rideIds.push(ride.id);
      await recordPayment(ride.id);
      assert.equal(await prisma.dispatchSession.count({ where: { rideId: ride.id } }), 0);
      const recovered = await recoverUnstartedDispatchRides({ limit: 5_000 });
      assert.ok(recovered.started >= 1, JSON.stringify(recovered));
      const sessions = await prisma.dispatchSession.findMany({ where: { rideId: ride.id } });
      assert.equal(sessions.length, 1);
      const offer = await findOfferForRide(ride.id, driver.driverProfileId);
      assert.ok(offer);
      // Idempotent repeated start does not create duplicate sessions or offers.
      await startDispatchForRide(ride.id);
      await startDispatchForRide(ride.id);
      assert.equal(await prisma.dispatchSession.count({ where: { rideId: ride.id } }), 1);
      assert.equal(await prisma.rideOffer.count({ where: { rideId: ride.id } }), 1);
      assert.equal(await prisma.dispatchAttempt.count({ where: { rideId: ride.id } }), 1);

      const outbox = await prisma.rideEventOutbox.create({
        data: {
          rideId: ride.id,
          eventType: 'RIDE_SEARCH_STARTED',
          idempotencyKey: `test-duplicate:${ride.id}`,
          payload: { rideId: ride.id },
        },
      });
      const row = {
        id: outbox.id,
        rideId: outbox.rideId,
        eventType: outbox.eventType,
        idempotencyKey: outbox.idempotencyKey,
        payload: outbox.payload as never,
        attempts: outbox.attempts,
        lastError: outbox.lastError,
      };
      await consumeRideDomainEvent(row);
      await consumeRideDomainEvent(row);
      assert.equal(
        await prisma.domainEventInbox.count({ where: { eventId: outbox.id, consumer: 'dispatch-ride-events' } }),
        1,
      );
      assert.equal(await prisma.dispatchSession.count({ where: { rideId: ride.id } }), 1);
      assert.equal(await prisma.rideOffer.count({ where: { rideId: ride.id } }), 1);
    });

    await test('14E Redis failure fails safely and recovers; Socket delivery failure leaves offer durable/acceptable', async () => {
      overrideDispatchConfig({
        initialRadiusKm: 5,
        radiusStepKm: 5,
        maxRadiusKm: 20,
        maxRounds: 2,
        maxSearchRounds: 2,
        retryDelaySeconds: 0,
        offerTimeoutSeconds: 20,
        offerBatchSize: 1,
      });
      const customer = await makeCustomer('redis');
      const driver = await makeDriver('redis-driver');
      const originalSearch = LocationService.searchNearbyDrivers.bind(LocationService);
      (LocationService as unknown as { searchNearbyDrivers: typeof originalSearch }).searchNearbyDrivers =
        async () => {
          throw new Error('redis down');
        };
      let ride: any;
      try {
        ride = await createRideViaApi(customer);
      } finally {
        (LocationService as unknown as { searchNearbyDrivers: typeof originalSearch }).searchNearbyDrivers =
          originalSearch;
      }
      assert.equal(ride.status, 'SEARCHING');
      assert.equal(await prisma.rideOffer.count({ where: { rideId: ride.id } }), 0);
      assert.equal(await prisma.rideAssignment.count({ where: { rideId: ride.id } }), 0);
      const session = await prisma.dispatchSession.findFirstOrThrow({ where: { rideId: ride.id } });
      assert.equal(session.status, 'SEARCHING');
      await advanceDispatchForRide(ride.id);
      const recoveredOffer = await findOfferForRide(ride.id, driver.driverProfileId);
      assert.ok(recoveredOffer, 'dispatch resumes safely after Redis recovers');
      assert.equal(recoveredOffer.status, 'SENT');
      assert.equal(recoveredOffer.deliveryStatus, 'DELIVERY_FAILED', 'socket unavailable keeps durable offer');
      const ownOffers = await call('GET', '/driver/dispatch/offers', driver.token);
      expectStatus(ownOffers, 200);
      assert.equal(ownOffers.body.data.offers.length, 1);
      expectStatus(await call('POST', `/driver/dispatch/offers/${recoveredOffer.id}/accept`, driver.token), 200);
    });

    await test('14E dispatch outbox never falsely publishes, retries recoverable failures and requeues failed rows', async () => {
      overrideDispatchConfig({
        initialRadiusKm: 5,
        radiusStepKm: 5,
        maxRadiusKm: 20,
        maxRounds: 2,
        maxSearchRounds: 2,
        retryDelaySeconds: 0,
        offerTimeoutSeconds: 20,
        offerBatchSize: 1,
        outboxMaxAttempts: 1,
        outboxFailedRequeueMs: 1,
      });
      const customer = await makeCustomer('outbox');
      const driver = await makeDriver('outbox-driver');
      setDispatchEventTransport(null);
      const ride = await createRideViaApi(customer);
      assert.ok(await findOfferForRide(ride.id, driver.driverProfileId));
      let rows = await prisma.dispatchEventOutbox.findMany({ where: { rideId: ride.id } });
      assert.ok(rows.length > 0);
      assert.ok(rows.every((row) => row.status !== 'PUBLISHED'), 'no transport => nothing PUBLISHED');
      await flushDispatchEvents({ rideId: ride.id });
      rows = await prisma.dispatchEventOutbox.findMany({ where: { rideId: ride.id } });
      assert.ok(rows.every((row) => row.status === 'PENDING' && row.lastError === 'DISPATCH_EVENT_TRANSPORT_NOT_CONFIGURED'));

      setDispatchEventTransport(async () => {
        throw new Error('transport down');
      });
      await prisma.dispatchEventOutbox.updateMany({
        where: { rideId: ride.id },
        data: { availableAt: new Date(0), lockedUntil: null },
      });
      await flushDispatchEvents({ rideId: ride.id });
      rows = await prisma.dispatchEventOutbox.findMany({ where: { rideId: ride.id } });
      assert.ok(rows.some((row) => row.status === 'FAILED' && row.attempts === 1), JSON.stringify(rows));

      let delivered = 0;
      setDispatchEventTransport(async () => {
        delivered += 1;
      });
      await requeueFailedDispatchEvents(100, { now: new Date(Date.now() + 1_000) });
      await prisma.dispatchEventOutbox.updateMany({
        where: { rideId: ride.id },
        data: { availableAt: new Date(0) },
      });
      await flushDispatchEvents({ rideId: ride.id, limit: 100 });
      rows = await prisma.dispatchEventOutbox.findMany({ where: { rideId: ride.id } });
      assert.ok(rows.every((row) => row.status === 'PUBLISHED' && row.publishedAt !== null));
      assert.ok(delivered >= rows.length);
    });

    // ------------------------------------------------------------------ Socket.IO
    await test('14F authenticated Socket.IO Driver room delivers offer with ack; unauthorized room join is denied', async () => {
      overrideDispatchConfig({
        initialRadiusKm: 5,
        radiusStepKm: 5,
        maxRadiusKm: 20,
        maxRounds: 2,
        maxSearchRounds: 2,
        retryDelaySeconds: 0,
        offerTimeoutSeconds: 20,
        offerBatchSize: 1,
      });
      const customer = await makeCustomer('socket');
      const driver = await makeDriver('socket-driver');
      const other = await makeDriver('socket-other', { online: false });
      const socket = ioClient(base, { auth: { token: driver.token }, transports: ['websocket'], reconnection: false });
      socketsToClose.push(socket);
      await new Promise<void>((resolve, reject) => {
        socket.once('connect', () => resolve());
        socket.once('connect_error', (err) => reject(err));
      });
      const received: Array<{ payload: any; acknowledged: boolean }> = [];
      socket.on('driver_offer', (payload: any, ack?: (response: { acknowledged: boolean }) => void) => {
        received.push({ payload, acknowledged: true });
        ack?.({ acknowledged: true });
      });
      await new Promise((resolve) => setTimeout(resolve, 100));

      const ride = await createRideViaApi(customer);
      const deadline = Date.now() + 5_000;
      while (received.length === 0 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      assert.equal(received.length, 1, 'Driver receives driver_offer event');
      assert.equal(received[0].payload.rideId, ride.id);
      assert.equal(received[0].payload.ride.pickup.address, 'Aeroporto de Lisboa');
      const offer = await findOfferForRide(ride.id, driver.driverProfileId);
      assert.ok(offer);
      assert.equal(offer.deliveryStatus, 'ACKNOWLEDGED');
      assert.ok(offer.acknowledgedAt);

      // Another Driver cannot join the Ride room via Socket.IO.
      const otherSocket = ioClient(base, { auth: { token: other.token }, transports: ['websocket'], reconnection: false });
      socketsToClose.push(otherSocket);
      await new Promise<void>((resolve, reject) => {
        otherSocket.once('connect', () => resolve());
        otherSocket.once('connect_error', (err) => reject(err));
      });
      const unauthorizedError = new Promise<any>((resolve) => {
        otherSocket.once('error', (payload: any) => resolve(payload));
      });
      otherSocket.emit('join_ride', { rideId: ride.id });
      const errPayload = await Promise.race([
        unauthorizedError,
        new Promise((resolve) => setTimeout(() => resolve({ timeout: true }), 2_000)),
      ]);
      assert.ok(errPayload && !errPayload.timeout, 'unauthorized join_ride must receive an error');
      assert.match(String(errPayload.message), /not allowed|not found/i);
    });

    // ------------------------------------------------------------------ 14F/admin & strict outcomes
    await test('14F admin APIs enforce RBAC, history, retry strictly for active SEARCHING rides, and stop dispatch only', async () => {
      overrideDispatchConfig({
        initialRadiusKm: 5,
        radiusStepKm: 5,
        maxRadiusKm: 20,
        maxRounds: 2,
        maxSearchRounds: 2,
        retryDelaySeconds: 0,
        offerTimeoutSeconds: 20,
        offerBatchSize: 1,
      });
      const customer = await makeCustomer('admin');
      const admin = await makeAdmin();
      const driver = await makeDriver('admin-driver');
      const ride = await createRideViaApi(customer);
      const offer = await findOfferForRide(ride.id, driver.driverProfileId);
      assert.ok(offer);
      const session = await prisma.dispatchSession.findFirstOrThrow({ where: { rideId: ride.id } });

      const driverList = await call('GET', '/admin/dispatch/sessions', driver.token);
      expectStatus(driverList, 403);
      const anonList = await call('GET', '/admin/dispatch/sessions', undefined);
      expectStatus(anonList, 401);

      const list = await call('GET', `/admin/dispatch/sessions?rideId=${ride.id}&page=1&limit=10`, admin.token);
      expectStatus(list, 200);
      assert.equal(list.body.data.sessions.length, 1);
      assert.equal(list.body.meta.total >= 1, true);
      const details = await call('GET', `/admin/dispatch/sessions/${session.id}`, admin.token);
      expectStatus(details, 200);
      assert.equal(details.body.data.session.attempts.length, 1);
      assert.ok(details.body.data.session.history.length >= 1);
      const attempts = await call('GET', `/admin/dispatch/rides/${ride.id}/attempts`, admin.token);
      expectStatus(attempts, 200);
      assert.equal(attempts.body.data.attempts.length, 1);
      assert.equal(attempts.body.data.attempts[0].status, 'SENT');

      const retryWhileActive = await call('POST', `/admin/dispatch/rides/${ride.id}/retry`, admin.token, {
        reason: 'Active retry should fail',
      });
      expectStatus(retryWhileActive, 409);
      assert.equal(retryWhileActive.body.code, 'DISPATCH_ALREADY_ACTIVE');

      const stopped = await call('POST', `/admin/dispatch/rides/${ride.id}/cancel`, admin.token, {
        reason: 'Pause dispatch for investigation',
      });
      expectStatus(stopped, 200);
      assert.equal(stopped.body.data.session.status, 'CANCELLED');
      const rideStillSearching = await prisma.ride.findUniqueOrThrow({ where: { id: ride.id } });
      assert.equal(rideStillSearching.status, 'SEARCHING', 'stop dispatch does not cancel the Ride');
      const offerWithdrawn = await prisma.rideOffer.findUniqueOrThrow({ where: { id: offer.id } });
      assert.equal(offerWithdrawn.status, 'WITHDRAWN');
      const withoutReason = await call('POST', `/admin/dispatch/rides/${ride.id}/cancel`, admin.token, {});
      expectStatus(withoutReason, 422);
      const stopAgain = await call('POST', `/admin/dispatch/rides/${ride.id}/cancel`, admin.token, {
        reason: 'Stop it once more',
      });
      expectStatus(stopAgain, 200);
      assert.equal(stopAgain.body.data.session.id, session.id);

      // Admin retry is allowed for the active SEARCHING Ride after dispatch was stopped.
      await goOnline(driver);
      const retried = await call('POST', `/admin/dispatch/rides/${ride.id}/retry`, admin.token, {
        reason: 'Resume search',
      });
      expectStatus(retried, 200);
      assert.notEqual(retried.body.data.session.id, session.id);
      assert.equal(retried.body.data.session.rideId, ride.id);
      assert.equal(retried.body.data.session.searchRound, 1);
      assert.ok(
        await prisma.auditLog.findFirst({ where: { rideId: ride.id, action: 'DISPATCH_STOPPED' } }),
      );
      assert.ok(
        await prisma.auditLog.findFirst({ where: { rideId: ride.id, action: 'DISPATCH_RETRIED' } }),
      );
      for (const eventType of ['dispatch.ride.stopped', 'dispatch.ride.retried']) {
        const audited = await prisma.adminAuditLog.findFirst({
          where: { resourceId: ride.id, eventType },
        });
        assert.equal(audited?.actorUserId, admin.user.id, eventType);
      }

      // Terminal NO_DRIVER_FOUND / EXPIRED rides are never reopened by retry.
      const terminalCustomer = await makeCustomer('terminal-retry');
      const terminalRide = await prisma.ride.create({
        data: {
          rideReference: `RIDE-TEST-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
          customerId: terminalCustomer.profile.id,
          vehicleType: 'Sedan',
          pickupAddress: 'A',
          pickupLatitude: PICKUP.lat,
          pickupLongitude: PICKUP.lng,
          dropoffAddress: 'B',
          dropoffLatitude: ORIENTE.lat,
          dropoffLongitude: ORIENTE.lng,
          estimatedFare: 10,
          status: 'SEARCHING',
        },
      });
      rideIds.push(terminalRide.id);
      await recordPayment(terminalRide.id);
      await markNoDriverFound({ rideId: terminalRide.id, reason: 'No drivers' });
      const terminalRetry = await call('POST', `/admin/dispatch/rides/${terminalRide.id}/retry`, admin.token, {
        reason: 'Should not reopen terminal ride',
      });
      expectStatus(terminalRetry, 409);
      assert.equal(terminalRetry.body.code, 'DISPATCH_NOT_RETRYABLE');
      const terminalStill = await prisma.ride.findUniqueOrThrow({ where: { id: terminalRide.id } });
      assert.equal(terminalStill.status, 'NO_DRIVER_FOUND');
    });

    await test('14F exhaustion produces NO_DRIVER_FOUND or EXPIRED through Part 13 authoritative transitions', async () => {
      overrideDispatchConfig({
        initialRadiusKm: 5,
        radiusStepKm: 5,
        maxRadiusKm: 20,
        maxRounds: 1,
        maxSearchRounds: 1,
        retryDelaySeconds: 0,
        offerTimeoutSeconds: 20,
        offerBatchSize: 1,
      });
      await redis.del(ACTIVE_DRIVERS_GEO_KEY, 'active_drivers');
      const customer = await makeCustomer('nodriver');
      const ride = await createRideViaApi(customer);
      const noDriverRide = await prisma.ride.findUniqueOrThrow({ where: { id: ride.id } });
      assert.equal(noDriverRide.status, 'NO_DRIVER_FOUND');
      const session = await prisma.dispatchSession.findFirstOrThrow({ where: { rideId: ride.id } });
      assert.equal(session.status, 'NO_DRIVER_FOUND');
      assert.ok(
        await prisma.rideStatusHistory.findFirst({
          where: { rideId: ride.id, action: 'NO_DRIVER_FOUND' },
        }),
      );
      assert.ok(
        await prisma.dispatchEventOutbox.findFirst({
          where: { rideId: ride.id, eventType: 'DISPATCH_FAILED' },
        }),
      );

      const expiredCustomer = await makeCustomer('expired');
      const driver = await makeDriver('expired-driver');
      const expiredRide = await createRideViaApi(expiredCustomer);
      const offer = await findOfferForRide(expiredRide.id, driver.driverProfileId);
      assert.ok(offer);
      await rejectDispatchOffer({
        driverUserId: driver.driverUserId,
        offerId: offer.id,
        rejectionReason: 'Not available',
      });
      // Max duration reached (simulate by advancing with a future clock) -> EXPIRED because offers existed.
      await advanceDispatchForRide(expiredRide.id, { now: new Date(Date.now() + 301_000) });
      const expired = await prisma.ride.findUniqueOrThrow({ where: { id: expiredRide.id } });
      assert.equal(expired.status, 'EXPIRED');
      const expiredSession = await prisma.dispatchSession.findFirstOrThrow({
        where: { rideId: expiredRide.id },
        orderBy: { createdAt: 'desc' },
      });
      assert.equal(expiredSession.status, 'NO_DRIVER_FOUND');
      assert.ok(
        await prisma.rideStatusHistory.findFirst({
          where: { rideId: expiredRide.id, action: 'EXPIRE' },
        }),
      );
    });

    await test('14E dispatch maintenance runs end-to-end idempotently and sweeps stale sessions/presence', async () => {
      overrideDispatchConfig({
        initialRadiusKm: 5,
        radiusStepKm: 5,
        maxRadiusKm: 20,
        maxRounds: 2,
        maxSearchRounds: 2,
        retryDelaySeconds: 0,
        offerTimeoutSeconds: 5,
        offerBatchSize: 1,
      });
      const customer = await makeCustomer('maint');
      const driver = await makeDriver('maint-driver');
      const ride = await createRideViaApi(customer);
      const offer = await findOfferForRide(ride.id, driver.driverProfileId);
      assert.ok(offer);
      const result = await runDispatchMaintenance({ now: new Date(Date.now() + 10_000) });
      assert.ok(result.expiredOffers >= 1);
      assert.ok(result.workerErrors === 0);
      const again = await runDispatchMaintenance({ now: new Date(Date.now() + 10_000) });
      assert.equal(again.workerErrors, 0);
      assert.ok(again.pendingOffersRecovered === 0);
    });

    console.log(`\nPart 14 dispatch suite passed (${passed} checks).`);
  } finally {
    await cleanup().catch((err) => {
      console.error('Cleanup failed:', err);
    });
    if (socketServer) void socketServer.close();
    if (httpServer) {
      httpServer.closeAllConnections?.();
      void httpServer.close();
    }
  }
}

main()
  .then(async () => {
    await prisma.$disconnect().catch(() => undefined);
    redis.disconnect();
    process.exit(0);
  })
  .catch(async (err) => {
    console.error(err);
    await prisma.$disconnect().catch(() => undefined);
    redis.disconnect();
    process.exit(1);
  });
