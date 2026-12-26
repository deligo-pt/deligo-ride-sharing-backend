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
import './helpers/without-step-up';
import './helpers/local-only-env';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import jwt from 'jsonwebtoken';
import type { AddressInfo } from 'node:net';
import type { FleetManagerPermission, User as UserRow, UserRole } from '@prisma/client';
import {
  addQualifications,
  addVehicleDocuments,
  verifiedCompliance,
} from './helpers/compliance-fixtures';
import { grantAdminPermissions } from './helpers/admin-permissions';
import { ConfigProvider } from '../src/modules/settings/config.provider';
import { purgeCancellations } from './helpers/purge-cancellations';
import { purgeWalletData } from './helpers/purge-wallet-ledger';
import { payForRide, recordPayment } from './helpers/prepay';
import { registerDomainEventSubscribers } from '../src/modules/events/subscribers';
import { relayOutboxEvents } from '../src/modules/events/outbox.relay';
import { publishPaymentDomainEvent } from '../src/modules/payment/payment.events';
import { RidePrepaymentService } from '../src/modules/ride/ride.prepayment.service';

/** A user row as the app's Prisma client returns it: `fid` is omitted unless selected. */
type User = Omit<UserRow, 'fid'>;

/* eslint-disable @typescript-eslint/no-require-imports -- the app must load after the test env */
const { createApp } = require('../src/app') as typeof import('../src/app');
const prisma = (require('../src/config/db') as typeof import('../src/config/db')).default;
const { config } = require('../src/config') as typeof import('../src/config');
const { overrideRideConfig, resetSettingOverrides } =
  require('./helpers/setting-overrides') as typeof import('./helpers/setting-overrides');
const { redis } = require('../src/utils/redis') as typeof import('../src/utils/redis');
const { transitionRide } =
  require('../src/modules/ride/ride.lifecycle.service') as typeof import('../src/modules/ride/ride.lifecycle.service');
const { assignDriver, markNoDriverFound, markExpired } =
  require('../src/modules/ride/ride.assignment.service') as typeof import('../src/modules/ride/ride.assignment.service');
const { RideService } =
  require('../src/modules/ride/ride.service') as typeof import('../src/modules/ride/ride.service');
const { canAccessRideRoom } =
  require('../src/modules/ride/ride.access') as typeof import('../src/modules/ride/ride.access');
const { sweepStaleSearches, runRideMaintenance } =
  require('../src/modules/ride/ride.maintenance.service') as typeof import('../src/modules/ride/ride.maintenance.service');
const { processScheduledRide } =
  require('../src/queues/ride.processor') as typeof import('../src/queues/ride.processor');
const { RideMetrics } =
  require('../src/modules/ride/ride.observability') as typeof import('../src/modules/ride/ride.observability');
const { NotificationService } =
  require('../src/modules/notification/notification.service') as typeof import('../src/modules/notification/notification.service');
const { setRideEventTransport, flushPendingRideEvents } =
  require('../src/modules/ride/ride.events') as typeof import('../src/modules/ride/ride.events');

const DAY = 86_400_000;
const FUTURE = new Date(Date.now() + 365 * DAY);
const PAST = new Date(Date.now() - DAY);
const AIRPORT = { lat: 38.7742, lng: -9.1342 };
const ORIENTE = { lat: 38.7678, lng: -9.099 };
const PORTO = { lat: 41.1579, lng: -8.6291 };
const DOC_URL = 'http://localhost:9001/deligo-ride-sharing/part13-doc.pdf';

const RUN = crypto.randomBytes(4).toString('hex');
let seq = 0;
let base = '';
let passed = 0;
const rideIds: string[] = [];
const operatorIds: string[] = [];
const vehicleIds: string[] = [];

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
  // As a client does, pay right after booking: that starts the Driver search.
  const booked = method === 'POST' && (path === '/rides' || path === '/rides/request');
  if (booked && response.status === 201 && json.data.ride.status === 'REQUESTED') {
    await payForRide(json.data.ride.id);
  }
  return {
    status: response.status,
    body: json,
    text: JSON.stringify(json),
    headers: response.headers,
  };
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

const sentOfferFields = () => ({
  status: 'SENT' as const,
  sentAt: new Date(),
  expiresAt: new Date(Date.now() + 120_000),
  deliveryStatus: 'DELIVERED' as const,
  deliveredAt: new Date(),
});

const makeDirectRide = async (
  customerProfileId: string,
  status:
    | 'SCHEDULED'
    | 'REQUESTED'
    | 'SEARCHING'
    | 'DRIVER_ASSIGNED'
    | 'DRIVER_ARRIVED'
    | 'IN_PROGRESS'
    | 'COMPLETED'
    | 'CANCELLED',
  extra: {
    driverProfileId?: string;
    finalFare?: number;
    scheduledAt?: Date;
    requestedAt?: Date;
    searchStartedAt?: Date;
  } = {},
) => {
  const ride = await prisma.ride.create({
    data: {
      rideReference: `RIDE-TEST-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
      customerId: customerProfileId,
      driverProfileId: extra.driverProfileId ?? null,
      vehicleType: 'Sedan',
      pickupAddress: 'A',
      pickupLatitude: AIRPORT.lat,
      pickupLongitude: AIRPORT.lng,
      dropoffAddress: 'B',
      dropoffLatitude: ORIENTE.lat,
      dropoffLongitude: ORIENTE.lng,
      estimatedFare: 10,
      finalFare: extra.finalFare,
      status,
      scheduledAt: extra.scheduledAt,
      requestedAt: extra.requestedAt,
      searchStartedAt: extra.searchStartedAt,
    },
  });
  rememberRide(ride.id);
  await recordPayment(ride.id);
  return ride;
};

const cleanupRide = async (rideId: string): Promise<void> => {
  await prisma.rideIdempotencyRecord.deleteMany({ where: { rideId } });
  await prisma.rideEventOutbox.deleteMany({ where: { rideId } });
  await prisma.rideAssignment.deleteMany({ where: { rideId } });
  await prisma.rideStatusHistory.deleteMany({ where: { rideId } });
  await purgeCancellations(prisma, [rideId]);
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
    await purgeWalletData(prisma, [userId]);
    await prisma.wallet.deleteMany({ where: { id: wallet.id } });
  }
  await prisma.session.deleteMany({ where: { userId } });
  await prisma.user.deleteMany({ where: { id: userId } });
};

interface DriverFixture {
  operatorId: string;
  operatorUserId: string;
  vehicleId: string;
  driverUserId: string;
  driverProfileId: string;
  driverEmail: string;
}

const makeDriverFixture = async (
  options: {
    online?: boolean;
    associationStatus?: 'ACTIVE' | 'SUSPENDED';
    licenceExpiresAt?: Date | null;
    vehicleType?: 'Sedan' | 'SUV' | 'Hatchback';
  } = {},
): Promise<DriverFixture> => {
  const owner = await makeUser('TVDE_OPERATOR');
  const operator = await prisma.tvdeOperator.create({
    data: {
      userId: owner.id,
      tradingName: next('Part13 Operator'),
      imtLicenceNumber: next('IMT-OP'),
      licenceIssuedAt: PAST,
      licenceExpiresAt: options.licenceExpiresAt ?? FUTURE,
      status: 'APPROVED',
    },
  });
  operatorIds.push(operator.id);

  const driverUser = await makeUser('DRIVER');
  const profile = await prisma.driverProfile.create({
    data: {
      userId: driverUser.id,
      kycStatus: 'APPROVED',
      licenseNumber: next('DL'),
      licenseExpiresAt: FUTURE,
      imtDriverRegistrationNumber: next('IMT-DRV'),
      ...verifiedCompliance(),
      isAvailable: options.online ?? true,
    },
  });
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
  await prisma.driverOperatorAssociation.create({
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
      vehicleClass: 'ECONOMY',
      vehicleType: options.vehicleType ?? 'Sedan',
      brand: 'Toyota',
      model: 'Corolla',
      year: 2023,
      color: 'White',
      licensePlate: next('PL'),
      capacity: 4,
      vin: next('VIN'),
      registrationNumber: next('REG'),
      registrationAuthority: 'IMT',
      registrationDate: PAST,
      registrationExpiryDate: FUTURE,
      registrationDocumentUrl: DOC_URL,
      insuranceProvider: 'Part13 Insurer',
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
      approvalStatus: 'APPROVED',
      submittedAt: new Date(),
      approvedAt: new Date(),
      createdById: driverUser.id,
    },
  });
  vehicleIds.push(vehicle.id);
  await addVehicleDocuments(prisma, vehicle.id, driverUser.id);

  await prisma.driverVehicleAssignment.create({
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

  return {
    operatorId: operator.id,
    operatorUserId: owner.id,
    vehicleId: vehicle.id,
    driverUserId: driverUser.id,
    driverProfileId: profile.id,
    driverEmail: driverUser.email ?? '',
  };
};

const cleanupDriverFixture = async (fixture: DriverFixture): Promise<void> => {
  const operatorUser = await prisma.tvdeOperator.findUnique({
    where: { id: fixture.operatorId },
    select: { userId: true },
  });
  await prisma.rideAssignment.deleteMany({ where: { driverProfileId: fixture.driverProfileId } });
  await prisma.driverVehicleAssignment.deleteMany({
    where: { driverProfileId: fixture.driverProfileId },
  });
  await prisma.driverVehicleAssignmentHistory.deleteMany({
    where: { assignment: { driverProfileId: fixture.driverProfileId } },
  });
  await prisma.driverOperatorAssociation.deleteMany({
    where: { driverProfileId: fixture.driverProfileId },
  });
  await prisma.driverDocument.deleteMany({ where: { driverProfileId: fixture.driverProfileId } });
  await prisma.driverDocumentRecord.deleteMany({
    where: { driverProfileId: fixture.driverProfileId },
  });
  await prisma.driverEligibility.deleteMany({
    where: { driverProfileId: fixture.driverProfileId },
  });
  await prisma.driverEligibilityHistory.deleteMany({
    where: { driverProfileId: fixture.driverProfileId },
  });
  await prisma.driverEligibilityAudit.deleteMany({
    where: { driverProfileId: fixture.driverProfileId },
  });
  await prisma.driverProfile.deleteMany({ where: { id: fixture.driverProfileId } });
  await prisma.vehicleDocument.deleteMany({ where: { vehicleId: fixture.vehicleId } });
  await prisma.vehicleHistory.deleteMany({ where: { vehicleId: fixture.vehicleId } });
  await prisma.vehicle.deleteMany({ where: { id: fixture.vehicleId } });
  await prisma.operatorMember.deleteMany({ where: { tvdeOperatorId: fixture.operatorId } });
  await prisma.tvdeOperator.deleteMany({ where: { id: fixture.operatorId } });
  await prisma.user.deleteMany({
    where: {
      id: { in: [fixture.driverUserId, ...(operatorUser ? [operatorUser.userId] : [])] },
    },
  });
};

const tokenForUserId = async (userId: string): Promise<string> =>
  tokenFor(await prisma.user.findUniqueOrThrow({ where: { id: userId } }));

const makeAdminUser = async () => {
  const user = await makeUser('ADMIN');
  await grantAdminPermissions(user.id);
  return { user, token: await tokenFor(user) };
};

const makeFleetManager = async (
  operatorId: string,
  permissions: FleetManagerPermission[] = ['DRIVER_VIEW'],
  status: 'ACTIVE' | 'SUSPENDED' = 'ACTIVE',
) => {
  const user = await makeUser('FLEET_MANAGER');
  await prisma.operatorMember.create({
    data: {
      userId: user.id,
      tvdeOperatorId: operatorId,
      status,
      permissions,
      activatedAt: status === 'ACTIVE' ? new Date() : null,
    },
  });
  return { user, token: await tokenFor(user) };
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
      assert.equal(ride.status, 'REQUESTED', 'it waits for the payment');
      const paid = await prisma.ride.findUniqueOrThrow({ where: { id: ride.id } });
      assert.equal(paid.status, 'SEARCHING');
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
      assert.deepEqual(events.map((event) => event.eventType).sort(), [
        'RIDE_REQUESTED',
        'RIDE_SEARCH_STARTED',
      ]);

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
      assert.equal(res.body.data.ride.status, 'REQUESTED');

      await cleanupCustomer(customer.user.id);
    });

    await test('13B rejects invalid coordinates, identical points and bad passenger counts', async () => {
      const customer = await makeCustomer();

      const badPickup = await call(
        'POST',
        '/rides',
        customer.token,
        requestBody({ pickup: { address: 'x', lat: 91, lng: 0 } }),
      );
      expectStatus(badPickup, 400);
      expectCode(badPickup, 'INVALID_PICKUP_LOCATION');

      const badDestination = await call(
        'POST',
        '/rides',
        customer.token,
        requestBody({ destination: { address: 'x', lat: 0, lng: 181 } }),
      );
      expectStatus(badDestination, 400);
      expectCode(badDestination, 'INVALID_DESTINATION');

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
      try {
        overrideRideConfig({ serviceAreaEnforced: true });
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

        overrideRideConfig({ serviceAreaEnforced: false, supportedServiceAreas: ['Lisbon'] });
        const unsupported = await call(
          'POST',
          '/rides',
          customer.token,
          requestBody({ serviceArea: 'Porto' }),
        );
        expectStatus(unsupported, 400);
        expectCode(unsupported, 'RIDE_SERVICE_AREA_UNAVAILABLE');

        overrideRideConfig({ supportedServiceAreas: [], requirePaymentMethod: true });
        const noMethod = await call('POST', '/rides', customer.token, requestBody());
        expectStatus(noMethod, 400);
        expectCode(noMethod, 'PAYMENT_METHOD_REQUIRED');
      } finally {
        resetSettingOverrides();
      }

      await cleanupCustomer(customer.user.id);

      const funded = await makeCustomer({ walletBalance: 0 });
      try {
        overrideRideConfig({ requirePaymentMethod: false });
        const wallet = await call(
          'POST',
          '/rides',
          funded.token,
          requestBody({ paymentMethod: 'WALLET' }),
        );
        expectStatus(wallet, 409);
        expectCode(wallet, 'PAYMENT_NOT_READY');
      } finally {
        resetSettingOverrides();
      }
      await cleanupCustomer(funded.user.id);
    });

    await test('13B is prepaid-only: cash is refused and an unpaid ride reaches no Driver', async () => {
      const customer = await makeCustomer();
      const cash = await call(
        'POST',
        '/rides',
        customer.token,
        requestBody({ paymentMethod: 'CASH' }),
      );
      expectStatus(cash, 422);
      expectCode(cash, 'RIDE_CASH_NOT_SUPPORTED');

      const ride = await makeDirectRide(customer.profile.id, 'REQUESTED');
      await prisma.payment.deleteMany({ where: { rideId: ride.id } });
      const driver = await makeDriverFixture();
      await assert.rejects(
        assignDriver({
          rideId: ride.id,
          driverUserId: driver.driverUserId,
          actor: { id: null, role: 'DISPATCH' },
          source: 'DISPATCH',
        }),
        { code: 'RIDE_PAYMENT_REQUIRED' },
      );
      assert.equal(await RidePrepaymentService.startSearchForPaidRide(ride.id), false);
      const statusOf = async (id: string) =>
        (await prisma.ride.findUniqueOrThrow({ where: { id } })).status;
      await RidePrepaymentService.settleAwaitingPayment();
      assert.equal(await statusOf(ride.id), 'REQUESTED', 'still within the payment window');
      await RidePrepaymentService.settleAwaitingPayment(new Date(Date.now() + 86_400_000));
      assert.equal(await statusOf(ride.id), 'CANCELLED');

      // The Part 17 event starts the search, through the real subscriber.
      const next = await makeDirectRide(customer.profile.id, 'REQUESTED');
      const payment = await prisma.payment.findUniqueOrThrow({ where: { rideId: next.id } });
      registerDomainEventSubscribers();
      await publishPaymentDomainEvent(prisma, payment, 'payment.succeeded');
      await relayOutboxEvents(1000);
      assert.equal(await statusOf(next.id), 'SEARCHING');

      await cleanupCustomer(customer.user.id);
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

    await test('13B replays an expired fare-cache request and rejects key reuse', async () => {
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
      const key = `idem-expired-${RUN}-${crypto.randomUUID()}`;
      const body = requestBody({ estimatedFare: quote.grandTotal });

      const first = await call('POST', '/rides', customer.token, body, {
        'Idempotency-Key': key,
      });
      expectStatus(first, 201);
      rememberRide(first.body.data.ride.id);

      await redis.del(`fare_estimate:${customer.user.id}`);

      const replay = await call('POST', '/rides', customer.token, body, {
        'Idempotency-Key': key,
      });
      expectStatus(replay, 201);
      assert.equal(replay.body.data.ride.id, first.body.data.ride.id);
      assert.equal(replay.headers.get('idempotent-replay'), 'true');

      const reused = await call(
        'POST',
        '/rides',
        customer.token,
        requestBody({ estimatedFare: quote.grandTotal, passengerCount: 3 }),
        { 'Idempotency-Key': key },
      );
      expectStatus(reused, 409);
      expectCode(reused, 'DUPLICATE_RIDE_REQUEST');
      assert.equal(
        await prisma.ride.count({ where: { customerId: customer.profile.id } }),
        1,
        'neither the replay nor the rejected reuse creates a second ride',
      );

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

    /* --------------------------------------------------------------------------------- 13C */

    await test('13C enforces the transition matrix and records every transition', async () => {
      const customer = await makeCustomer();
      const ride = await makeDirectRide(customer.profile.id, 'SEARCHING');

      await assert.rejects(
        prisma.$transaction((tx) =>
          transitionRide({
            tx,
            ride,
            action: 'START',
            actor: { id: null, role: 'SYSTEM' },
            source: 'SYSTEM',
          }),
        ),
        (err: any) => err?.code === 'INVALID_RIDE_TRANSITION',
      );

      const cancelled = await prisma.$transaction((tx) =>
        transitionRide({
          tx,
          ride,
          action: 'CANCEL',
          actor: { id: customer.user.id, role: 'CUSTOMER' },
          source: 'CUSTOMER_APP',
          reason: 'Customer changed their mind',
        }),
      );
      assert.equal(cancelled.ride.status, 'CANCELLED');
      assert.equal(cancelled.changed, true);

      const history = await prisma.rideStatusHistory.findMany({
        where: { rideId: ride.id },
        orderBy: { createdAt: 'asc' },
      });
      assert.equal(history.length, 1);
      assert.equal(history[0].previousStatus, 'SEARCHING');
      assert.equal(history[0].newStatus, 'CANCELLED');
      assert.equal(history[0].actorRole, 'CUSTOMER');
      assert.equal(history[0].actionSource, 'CUSTOMER_APP');

      await cleanupRide(ride.id);
      await cleanupCustomer(customer.user.id);
    });

    await test('13C rejects unauthorized actors and protects terminal statuses', async () => {
      const customer = await makeCustomer();
      const ride = await makeDirectRide(customer.profile.id, 'DRIVER_ARRIVED');

      await assert.rejects(
        prisma.$transaction((tx) =>
          transitionRide({
            tx,
            ride,
            action: 'START',
            actor: { id: customer.user.id, role: 'CUSTOMER' },
            source: 'CUSTOMER_APP',
          }),
        ),
        (err: any) => err?.statusCode === 403,
      );

      const cancelled = await prisma.$transaction(async (tx) =>
        transitionRide({
          tx,
          ride: await tx.ride.findUniqueOrThrow({ where: { id: ride.id } }),
          action: 'CANCEL',
          actor: { id: null, role: 'ADMIN' },
          source: 'ADMIN_API',
          reason: 'Operational cancellation',
        }),
      );

      await assert.rejects(
        prisma.$transaction((tx) =>
          transitionRide({
            tx,
            ride: cancelled.ride,
            action: 'START',
            actor: { id: null, role: 'SYSTEM' },
            source: 'SYSTEM',
          }),
        ),
        (err: any) => err?.code === 'INVALID_RIDE_TRANSITION',
      );

      const corrected = await prisma.$transaction((tx) =>
        transitionRide({
          tx,
          ride: cancelled.ride,
          action: 'CORRECT',
          to: 'REQUESTED',
          actor: { id: null, role: 'ADMIN' },
          source: 'ADMIN_API',
          reason: 'Explicit administrative correction with preserved history',
          allowTerminalCorrection: true,
        }),
      );
      assert.equal(corrected.ride.status, 'REQUESTED');
      const history = await prisma.rideStatusHistory.findMany({ where: { rideId: ride.id } });
      assert.ok(history.some((row) => row.action === 'CORRECT' && row.newStatus === 'REQUESTED'));

      await cleanupRide(ride.id);
      await cleanupCustomer(customer.user.id);
    });

    await test('13C optimistic concurrency prevents two conflicting transitions', async () => {
      const customer = await makeCustomer();
      const ride = await makeDirectRide(customer.profile.id, 'REQUESTED');

      const outcomes = await Promise.allSettled([
        prisma.$transaction((tx) =>
          transitionRide({
            tx,
            ride,
            action: 'START_SEARCH',
            actor: { id: null, role: 'SYSTEM' },
            source: 'SYSTEM',
          }),
        ),
        prisma.$transaction((tx) =>
          transitionRide({
            tx,
            ride,
            action: 'START_SEARCH',
            actor: { id: null, role: 'SYSTEM' },
            source: 'SYSTEM',
          }),
        ),
      ]);

      const fulfilled = outcomes.filter((outcome) => outcome.status === 'fulfilled');
      const rejected = outcomes.filter(
        (outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected',
      );
      assert.equal(fulfilled.length, 1);
      assert.equal(rejected.length, 1);
      assert.equal((rejected[0].reason as { code?: string }).code, 'RIDE_OPERATION_CONFLICT');

      const history = await prisma.rideStatusHistory.findMany({ where: { rideId: ride.id } });
      assert.equal(history.length, 1, 'only the winning transition may write history');

      await cleanupRide(ride.id);
      await cleanupCustomer(customer.user.id);
    });

    /* --------------------------------------------------------------------------------- 13D */

    await test('13D assigns an eligible Driver and preserves the assignment snapshot', async () => {
      const customer = await makeCustomer();
      const driver = await makeDriverFixture();
      const created = await call('POST', '/rides', customer.token, requestBody());
      expectStatus(created, 201);
      const rideId = created.body.data.ride.id;
      rememberRide(rideId);

      const result = await assignDriver({
        rideId,
        driverUserId: driver.driverUserId,
        actor: { id: null, role: 'DISPATCH' },
        source: 'DISPATCH',
        requireAvailable: true,
        reason: 'Dispatch matched this driver',
      });

      assert.equal(result.ride.status, 'DRIVER_ASSIGNED');
      assert.equal(result.ride.driverProfileId, driver.driverProfileId);
      assert.equal(result.ride.vehicleId, driver.vehicleId);
      assert.equal(result.ride.operatorId, driver.operatorId);
      assert.equal(result.ride.assignedAt !== null, true);

      const assignment = await prisma.rideAssignment.findUniqueOrThrow({
        where: { id: result.assignmentId },
      });
      assert.equal(assignment.status, 'ACTIVE');
      assert.equal(assignment.previousAssignmentId, null);

      const history = await prisma.rideStatusHistory.findMany({
        where: { rideId, action: 'ASSIGN_DRIVER' },
      });
      assert.equal(history.length, 1);
      assert.equal(history[0].newStatus, 'DRIVER_ASSIGNED');

      const event = await prisma.rideEventOutbox.findFirst({
        where: { rideId, eventType: 'RIDE_DRIVER_ASSIGNED' },
      });
      assert.ok(event);
      assert.equal(
        (await prisma.driverProfile.findUniqueOrThrow({ where: { id: driver.driverProfileId } }))
          .isAvailable,
        false,
        'an assigned driver is taken offline',
      );

      // A duplicate assignment event is a no-op.
      const duplicate = await assignDriver({
        rideId,
        driverUserId: driver.driverUserId,
        actor: { id: null, role: 'DISPATCH' },
        source: 'DISPATCH',
      });
      assert.equal(duplicate.ride.status, 'DRIVER_ASSIGNED');
      assert.equal(
        await prisma.rideStatusHistory.count({ where: { rideId, action: 'ASSIGN_DRIVER' } }),
        1,
        'a duplicate assignment event must not write a second history row',
      );
      assert.equal(
        await prisma.rideEventOutbox.count({
          where: { rideId, eventType: 'RIDE_DRIVER_ASSIGNED' },
        }),
        1,
      );

      await cleanupRide(rideId);
      await cleanupDriverFixture(driver);
      await cleanupCustomer(customer.user.id);
    });

    await test('13D rejects unavailable and ineligible Drivers', async () => {
      const customer = await makeCustomer();
      const offlineDriver = await makeDriverFixture({ online: false });
      const suspendedAssociation = await makeDriverFixture({ associationStatus: 'SUSPENDED' });
      const expiredLicence = await makeDriverFixture({ licenceExpiresAt: PAST });

      const created = await call('POST', '/rides', customer.token, requestBody());
      expectStatus(created, 201);
      const rideId = created.body.data.ride.id;
      rememberRide(rideId);

      await assert.rejects(
        assignDriver({
          rideId,
          driverUserId: offlineDriver.driverUserId,
          actor: { id: null, role: 'DISPATCH' },
          source: 'DISPATCH',
          requireAvailable: true,
        }),
        (err: any) => err?.code === 'DRIVER_NOT_AVAILABLE',
      );

      await assert.rejects(
        assignDriver({
          rideId,
          driverUserId: suspendedAssociation.driverUserId,
          actor: { id: null, role: 'DISPATCH' },
          source: 'DISPATCH',
        }),
        (err: any) =>
          err?.code === 'DRIVER_NOT_ELIGIBLE' ||
          (err?.details ?? []).some(
            (detail: any) => detail.path === 'OPERATOR_ASSOCIATION_SUSPENDED',
          ),
      );

      await assert.rejects(
        assignDriver({
          rideId,
          driverUserId: expiredLicence.driverUserId,
          actor: { id: null, role: 'DISPATCH' },
          source: 'DISPATCH',
        }),
        (err: any) => err?.code === 'DRIVER_NOT_ELIGIBLE',
      );

      assert.equal(
        (await prisma.ride.findUniqueOrThrow({ where: { id: rideId } })).status,
        'SEARCHING',
        'a rejected assignment must not change the ride',
      );

      await cleanupRide(rideId);
      await cleanupDriverFixture(offlineDriver);
      await cleanupDriverFixture(suspendedAssociation);
      await cleanupDriverFixture(expiredLicence);
      await cleanupCustomer(customer.user.id);
    });

    await test('13D allows exactly one Driver to win concurrent acceptance', async () => {
      const customer = await makeCustomer();
      const drivers = await Promise.all([makeDriverFixture(), makeDriverFixture()]);
      const ride = await makeDirectRide(customer.profile.id, 'REQUESTED');
      for (const driver of drivers) {
        await prisma.rideOffer.create({
          data: { rideId: ride.id, driverProfileId: driver.driverProfileId, ...sentOfferFields() },
        });
      }

      const outcomes = await Promise.allSettled(
        drivers.map((driver) => RideService.acceptRide(driver.driverUserId, ride.id)),
      );
      assert.equal(outcomes.filter((outcome) => outcome.status === 'fulfilled').length, 1);
      assert.equal(outcomes.filter((outcome) => outcome.status === 'rejected').length, 1);

      const won = await prisma.ride.findUniqueOrThrow({ where: { id: ride.id } });
      assert.equal(won.status, 'DRIVER_ASSIGNED');
      assert.equal(
        await prisma.rideAssignment.count({ where: { rideId: ride.id, status: 'ACTIVE' } }),
        1,
      );

      const loser = drivers.find((driver) => driver.driverProfileId !== won.driverProfileId)!;
      assert.equal(
        (await prisma.driverProfile.findUniqueOrThrow({ where: { id: loser.driverProfileId } }))
          .isAvailable,
        true,
        'the losing driver stays online',
      );

      await cleanupRide(ride.id);
      for (const driver of drivers) await cleanupDriverFixture(driver);
      await cleanupCustomer(customer.user.id);
    });

    await test('13D reassigns a Driver and preserves the previous assignment history', async () => {
      const customer = await makeCustomer();
      const first = await makeDriverFixture();
      const second = await makeDriverFixture();
      const created = await call('POST', '/rides', customer.token, requestBody());
      expectStatus(created, 201);
      const rideId = created.body.data.ride.id;
      rememberRide(rideId);

      const initial = await assignDriver({
        rideId,
        driverUserId: first.driverUserId,
        actor: { id: null, role: 'DISPATCH' },
        source: 'DISPATCH',
      });

      const reassigned = await assignDriver({
        rideId,
        driverUserId: second.driverUserId,
        actor: { id: null, role: 'ADMIN' },
        source: 'ADMIN_API',
        requireAvailable: true,
        reason: 'Operational reassignment',
      });

      assert.equal(reassigned.reassigned, true);
      assert.equal(reassigned.previousDriverProfileId, first.driverProfileId);
      assert.equal(reassigned.ride.driverProfileId, second.driverProfileId);

      const assignments = await prisma.rideAssignment.findMany({
        where: { rideId },
        orderBy: { createdAt: 'asc' },
      });
      assert.equal(assignments.length, 2);
      assert.equal(assignments[0].status, 'REASSIGNED');
      assert.equal(assignments[1].status, 'ACTIVE');
      assert.equal(assignments[1].previousAssignmentId, initial.assignmentId);
      assert.equal(
        await prisma.rideStatusHistory.count({ where: { rideId, action: 'ASSIGN_DRIVER' } }),
        2,
      );
      assert.ok(
        await prisma.rideEventOutbox.findFirst({
          where: { rideId, eventType: 'RIDE_DRIVER_REASSIGNED' },
        }),
      );
      assert.ok(
        await prisma.auditLog.findFirst({
          where: { rideId, action: 'RIDE_REASSIGNED' },
        }),
      );

      await cleanupRide(rideId);
      await cleanupDriverFixture(first);
      await cleanupDriverFixture(second);
      await cleanupCustomer(customer.user.id);
    });

    await test('13D blocks a second Driver from taking over an active assignment', async () => {
      const customer = await makeCustomer();
      const first = await makeDriverFixture();
      const second = await makeDriverFixture();
      const firstToken = await tokenForUserId(first.driverUserId);
      const secondToken = await tokenForUserId(second.driverUserId);

      const created = await call('POST', '/rides', customer.token, requestBody());
      expectStatus(created, 201);
      const rideId = created.body.data.ride.id;
      rememberRide(rideId);

      await prisma.rideOffer.createMany({
        data: [
          { rideId, driverProfileId: first.driverProfileId, ...sentOfferFields() },
          { rideId, driverProfileId: second.driverProfileId, ...sentOfferFields() },
        ],
      });
      await assignDriver({
        rideId,
        driverUserId: first.driverUserId,
        actor: { id: null, role: 'DISPATCH' },
        source: 'DISPATCH',
      });

      const offers = await prisma.rideOffer.findMany({ where: { rideId } });
      assert.equal(
        offers.find((offer) => offer.driverProfileId === first.driverProfileId)?.status,
        'ACCEPTED',
      );
      assert.equal(
        offers.find((offer) => offer.driverProfileId === second.driverProfileId)?.status,
        'WITHDRAWN',
      );

      const scenarios = [
        { action: null, status: 'DRIVER_ASSIGNED' as const },
        { action: 'arriving', status: 'DRIVER_ARRIVING' as const },
        { action: 'arrived', status: 'DRIVER_ARRIVED' as const },
      ];

      for (const scenario of scenarios) {
        if (scenario.action) {
          expectStatus(
            await call('POST', `/driver/rides/${rideId}/${scenario.action}`, firstToken, {
              lat: AIRPORT.lat,
              lng: AIRPORT.lng,
            }),
            200,
          );
        }

        const takeover = await call('PATCH', `/rides/${rideId}/accept`, secondToken);
        expectStatus(takeover, 409);
        expectCode(takeover, 'RIDE_ALREADY_ASSIGNED');

        const stored = await prisma.ride.findUniqueOrThrow({ where: { id: rideId } });
        assert.equal(stored.status, scenario.status, 'the ride status must not change');
        assert.equal(stored.driverProfileId, first.driverProfileId, 'the Driver must not change');
        assert.equal(
          await prisma.rideAssignment.count({ where: { rideId, status: 'ACTIVE' } }),
          1,
          'the original assignment stays the only active one',
        );
        assert.equal(
          await prisma.rideAssignment.count({
            where: { rideId, driverProfileId: second.driverProfileId },
          }),
          0,
          'the rejected Driver gets no assignment row',
        );
        assert.equal(
          await prisma.rideStatusHistory.count({ where: { rideId, action: 'ASSIGN_DRIVER' } }),
          1,
          'the rejected takeover writes no assignment history',
        );
        assert.equal(
          (await prisma.driverProfile.findUniqueOrThrow({ where: { id: second.driverProfileId } }))
            .isAvailable,
          true,
          'the rejected Driver stays online',
        );
      }

      await cleanupRide(rideId);
      await cleanupDriverFixture(first);
      await cleanupDriverFixture(second);
      await cleanupCustomer(customer.user.id);
    });

    await test('13D records NO_DRIVER_FOUND and EXPIRED without assigning anyone', async () => {
      const noDriverCustomer = await makeCustomer();
      const expiredCustomer = await makeCustomer();
      const noDriverRide = await makeDirectRide(noDriverCustomer.profile.id, 'SEARCHING');
      const expiredRide = await makeDirectRide(expiredCustomer.profile.id, 'SEARCHING');

      const noDriver = await markNoDriverFound({ rideId: noDriverRide.id });
      assert.equal(noDriver.status, 'NO_DRIVER_FOUND');
      assert.ok(
        await prisma.rideEventOutbox.findFirst({
          where: { rideId: noDriverRide.id, eventType: 'RIDE_NO_DRIVER_FOUND' },
        }),
      );

      const expired = await markExpired({ rideId: expiredRide.id });
      assert.equal(expired.status, 'EXPIRED');
      assert.ok(
        await prisma.rideEventOutbox.findFirst({
          where: { rideId: expiredRide.id, eventType: 'RIDE_EXPIRED' },
        }),
      );

      await cleanupRide(noDriverRide.id);
      await cleanupRide(expiredRide.id);
      await cleanupCustomer(noDriverCustomer.user.id);
      await cleanupCustomer(expiredCustomer.user.id);
    });

    /* --------------------------------------------------------------------------------- 13E/F */

    await test('13E/F runs arriving → arrived → start → complete, idempotently and payment-decoupled', async () => {
      const customer = await makeCustomer();
      const driver = await makeDriverFixture();
      const driverToken = await tokenForUserId(driver.driverUserId);

      const created = await call('POST', '/rides', customer.token, requestBody());
      expectStatus(created, 201);
      const rideId = created.body.data.ride.id;
      rememberRide(rideId);
      await assignDriver({
        rideId,
        driverUserId: driver.driverUserId,
        actor: { id: null, role: 'DISPATCH' },
        source: 'DISPATCH',
      });

      const arriving = await call('POST', `/driver/rides/${rideId}/arriving`, driverToken, {
        lat: AIRPORT.lat,
        lng: AIRPORT.lng,
      });
      expectStatus(arriving, 200);
      assert.equal(arriving.body.data.ride.status, 'DRIVER_ARRIVING');

      const arrived = await call('POST', `/driver/rides/${rideId}/arrived`, driverToken, {
        lat: AIRPORT.lat,
        lng: AIRPORT.lng,
      });
      expectStatus(arrived, 200);
      assert.equal(arrived.body.data.ride.status, 'DRIVER_ARRIVED');
      assert.ok(arrived.body.data.ride.arrivedAt);

      await prisma.payment.deleteMany({ where: { rideId } });
      const unpaid = await call('POST', `/driver/rides/${rideId}/start`, driverToken);
      expectStatus(unpaid, 409);
      expectCode(unpaid, 'RIDE_PAYMENT_REQUIRED');
      await recordPayment(rideId);

      const started = await call('POST', `/driver/rides/${rideId}/start`, driverToken, {
        lat: AIRPORT.lat,
        lng: AIRPORT.lng,
      });
      expectStatus(started, 200);
      assert.equal(started.body.data.ride.status, 'IN_PROGRESS');
      assert.ok(started.body.data.ride.startedAt);

      const duplicateStart = await call('POST', `/driver/rides/${rideId}/start`, driverToken);
      expectStatus(duplicateStart, 409);
      expectCode(duplicateStart, 'RIDE_ALREADY_STARTED');

      const completed = await call('POST', `/driver/rides/${rideId}/complete`, driverToken, {
        actualDistanceKm: 10,
        actualDurationMinutes: 20,
        tolls: 1.5,
      });
      expectStatus(completed, 200);
      const completedRide = completed.body.data.ride;
      assert.equal(completedRide.status, 'COMPLETED');
      assert.ok(completedRide.completedAt);
      assert.ok(Number(completedRide.finalFare) > 0);
      assert.equal(completedRide.ratingEligible, true);
      assert.ok(completed.body.data.fareBreakdown);

      const history = await prisma.rideStatusHistory.findMany({
        where: { rideId },
        orderBy: { createdAt: 'asc' },
      });
      assert.deepEqual(
        history.map((row) => row.action),
        [
          'CREATE',
          'START_SEARCH',
          'ASSIGN_DRIVER',
          'DRIVER_ARRIVING',
          'DRIVER_ARRIVED',
          'START',
          'COMPLETE',
        ],
      );

      assert.ok(
        await prisma.rideEventOutbox.findFirst({ where: { rideId, eventType: 'RIDE_STARTED' } }),
      );
      const completedEvent = await prisma.rideEventOutbox.findFirstOrThrow({
        where: { rideId, eventType: 'RIDE_COMPLETED' },
      });
      assert.equal((completedEvent.payload as { paymentStatus?: string }).paymentStatus, 'PENDING');

      const duplicate = await call('POST', `/driver/rides/${rideId}/complete`, driverToken, {
        actualDistanceKm: 10,
        actualDurationMinutes: 20,
      });
      expectStatus(duplicate, 200);
      assert.equal(duplicate.body.data.alreadyCompleted, true);
      assert.equal(
        await prisma.rideStatusHistory.count({ where: { rideId, action: 'COMPLETE' } }),
        1,
        'completion history is written once',
      );
      assert.equal(
        await prisma.rideEventOutbox.count({ where: { rideId, eventType: 'RIDE_COMPLETED' } }),
        1,
        'completion event is published once',
      );
      assert.equal(
        await prisma.payment.count({ where: { rideId } }),
        1,
        'completion adds no payment row to the one paid at booking',
      );
      assert.equal(
        (await prisma.ride.findUniqueOrThrow({ where: { id: rideId } })).status,
        'COMPLETED',
        'a downstream failure never reverses completion',
      );

      const current = await call('GET', '/driver/rides/current', driverToken);
      expectStatus(current, 200);
      assert.equal(current.body.data.ride, null);

      const driverHistory = await call('GET', '/driver/rides/history?limit=50', driverToken);
      expectStatus(driverHistory, 200);
      assert.ok(driverHistory.body.data.rides.some((ride: { id: string }) => ride.id === rideId));

      await cleanupRide(rideId);
      await cleanupDriverFixture(driver);
      await cleanupCustomer(customer.user.id);
    });

    await test('13E validates the Driver arrival location against the pickup radius', async () => {
      const customer = await makeCustomer();
      const driver = await makeDriverFixture();
      const driverToken = await tokenForUserId(driver.driverUserId);

      const created = await call('POST', '/rides', customer.token, requestBody());
      expectStatus(created, 201);
      const rideId = created.body.data.ride.id;
      rememberRide(rideId);
      await assignDriver({
        rideId,
        driverUserId: driver.driverUserId,
        actor: { id: null, role: 'DISPATCH' },
        source: 'DISPATCH',
      });
      expectStatus(
        await call('POST', `/driver/rides/${rideId}/arriving`, driverToken, {
          lat: AIRPORT.lat,
          lng: AIRPORT.lng,
        }),
        200,
      );

      const farAway = await call('POST', `/driver/rides/${rideId}/arrived`, driverToken, {
        lat: PORTO.lat,
        lng: PORTO.lng,
      });
      expectStatus(farAway, 400);
      expectCode(farAway, 'RIDE_DRIVER_NOT_AT_PICKUP');

      const missing = await call('POST', `/driver/rides/${rideId}/arrived`, driverToken);
      expectStatus(missing, 400);
      expectCode(missing, 'RIDE_ARRIVAL_LOCATION_REQUIRED');

      const rejected = await prisma.ride.findUniqueOrThrow({ where: { id: rideId } });
      assert.equal(rejected.status, 'DRIVER_ARRIVING');
      assert.equal(rejected.arrivedAt, null);
      assert.equal(
        await prisma.rideStatusHistory.count({ where: { rideId, action: 'DRIVER_ARRIVED' } }),
        0,
      );

      const nearPickup = await call('POST', `/driver/rides/${rideId}/arrived`, driverToken, {
        lat: AIRPORT.lat + 0.0005,
        lng: AIRPORT.lng,
      });
      expectStatus(nearPickup, 200);
      assert.equal(nearPickup.body.data.ride.status, 'DRIVER_ARRIVED');

      await cleanupRide(rideId);
      await cleanupDriverFixture(driver);
      await cleanupCustomer(customer.user.id);
    });

    await test('13E falls back to the last recorded Driver location when arrival has no body', async () => {
      const customer = await makeCustomer();
      const driver = await makeDriverFixture();
      const driverToken = await tokenForUserId(driver.driverUserId);
      const created = await call('POST', '/rides', customer.token, requestBody());
      expectStatus(created, 201);
      const rideId = created.body.data.ride.id;
      rememberRide(rideId);
      await assignDriver({
        rideId,
        driverUserId: driver.driverUserId,
        actor: { id: null, role: 'DISPATCH' },
        source: 'DISPATCH',
      });
      await prisma.driverProfile.update({
        where: { id: driver.driverProfileId },
        data: { currentLatitude: AIRPORT.lat, currentLongitude: AIRPORT.lng },
      });
      expectStatus(
        await call('POST', `/driver/rides/${rideId}/arriving`, driverToken, {
          lat: AIRPORT.lat,
          lng: AIRPORT.lng,
        }),
        200,
      );
      const arrived = await call('POST', `/driver/rides/${rideId}/arrived`, driverToken);
      expectStatus(arrived, 200);
      assert.equal(arrived.body.data.ride.status, 'DRIVER_ARRIVED');

      await cleanupRide(rideId);
      await cleanupDriverFixture(driver);
      await cleanupCustomer(customer.user.id);
    });

    await test('13F rejects untrusted final distance/duration and keeps pricing via PricingService', async () => {
      const { PricingService } =
        require('../src/modules/ride/pricing.service') as typeof import('../src/modules/ride/pricing.service');
      const customer = await makeCustomer();
      const driver = await makeDriverFixture();
      const driverToken = await tokenForUserId(driver.driverUserId);

      const created = await call('POST', '/rides', customer.token, requestBody());
      expectStatus(created, 201);
      const rideId = created.body.data.ride.id;
      rememberRide(rideId);
      await assignDriver({
        rideId,
        driverUserId: driver.driverUserId,
        actor: { id: null, role: 'DISPATCH' },
        source: 'DISPATCH',
      });
      for (const path of ['arriving', 'arrived', 'start']) {
        expectStatus(
          await call('POST', `/driver/rides/${rideId}/${path}`, driverToken, {
            lat: AIRPORT.lat,
            lng: AIRPORT.lng,
          }),
          200,
        );
      }

      const tooFar = await call('POST', `/driver/rides/${rideId}/complete`, driverToken, {
        actualDistanceKm: 9_999,
        actualDurationMinutes: 20,
      });
      expectStatus(tooFar, 400);
      expectCode(tooFar, 'RIDE_FINAL_TELEMETRY_INVALID');

      const deviation = await call('POST', `/driver/rides/${rideId}/complete`, driverToken, {
        actualDistanceKm: 100,
        actualDurationMinutes: 20,
      });
      expectStatus(deviation, 400);
      expectCode(deviation, 'RIDE_FINAL_TELEMETRY_INVALID');

      const negative = await call('POST', `/driver/rides/${rideId}/complete`, driverToken, {
        actualDistanceKm: -1,
        actualDurationMinutes: 20,
      });
      expectStatus(negative, 422);

      const rejected = await prisma.ride.findUniqueOrThrow({ where: { id: rideId } });
      assert.equal(
        rejected.status,
        'IN_PROGRESS',
        'a rejected telemetry payload must not close it',
      );
      assert.equal(rejected.finalFare, null);

      const expected = await PricingService.calculateFinalFare(rejected.vehicleType, 6, 14, {
        zoneSurcharges: PricingService.parseZoneSurcharges(rejected.zoneSurcharges),
      });
      // Part 16 uses verified Part 15 tracking for final distance and authoritative timestamps for
      // duration. Seed a 6 km, ~14 minute GPS trail so the completion verifies deterministically.
      const startedAt = new Date(Date.now() - (14 * 60_000 - 2_000));
      await prisma.ride.update({ where: { id: rideId }, data: { startedAt } });
      const deltaLat = 6 / 111.195;
      for (let index = 0; index <= 14; index += 1) {
        const recordedAt = new Date(startedAt.getTime() + index * 55_000);
        await prisma.driverLocationHistory.create({
          data: {
            driverProfileId: rejected.driverProfileId!,
            rideId,
            latitude: AIRPORT.lat + (deltaLat * index) / 14,
            longitude: AIRPORT.lng,
            accuracy: 10,
            recordedAt,
            receivedAt: recordedAt,
            sequence: index + 1,
            source: 'GPS',
            dedupeKey: `part13:verified:${rideId}:${index}`,
          },
        });
      }
      const completed = await call('POST', `/driver/rides/${rideId}/complete`, driverToken, {
        actualDistanceKm: 6,
        actualDurationMinutes: 14,
      });
      expectStatus(completed, 200);
      assert.equal(completed.body.data.ride.status, 'COMPLETED');
      assert.equal(Number(completed.body.data.ride.finalFare), expected.grandTotal);
      assert.equal(completed.body.data.fareBreakdown.grandTotal, expected.grandTotal);

      await cleanupRide(rideId);
      await cleanupDriverFixture(driver);
      await cleanupCustomer(customer.user.id);
    });

    await test('13F rejects completion before the ride has started and by another Driver', async () => {
      const customer = await makeCustomer();
      const assignedDriver = await makeDriverFixture();
      const otherDriver = await makeDriverFixture();
      const otherToken = await tokenForUserId(otherDriver.driverUserId);

      const created = await call('POST', '/rides', customer.token, requestBody());
      expectStatus(created, 201);
      const rideId = created.body.data.ride.id;
      rememberRide(rideId);
      await assignDriver({
        rideId,
        driverUserId: assignedDriver.driverUserId,
        actor: { id: null, role: 'DISPATCH' },
        source: 'DISPATCH',
      });

      const premature = await call(
        'POST',
        `/driver/rides/${rideId}/complete`,
        await tokenForUserId(assignedDriver.driverUserId),
        { actualDistanceKm: 3, actualDurationMinutes: 9 },
      );
      expectStatus(premature, 409);
      expectCode(premature, 'INVALID_RIDE_STATUS');

      const notMine = await call('POST', `/driver/rides/${rideId}/start`, otherToken);
      expectStatus(notMine, 403);
      expectCode(notMine, 'RIDE_DRIVER_NOT_ASSIGNED');

      await cleanupRide(rideId);
      await cleanupDriverFixture(assignedDriver);
      await cleanupDriverFixture(otherDriver);
      await cleanupCustomer(customer.user.id);
    });

    /* --------------------------------------------------------------------------------- 13G */

    await test('13G cancels at the Customer, Driver and Admin stages with the right history', async () => {
      // Customer cancels while searching (before assignment).
      const searchingCustomer = await makeCustomer();
      const searchingRide = await call('POST', '/rides', searchingCustomer.token, requestBody());
      expectStatus(searchingRide, 201);
      const searchingId = searchingRide.body.data.ride.id;
      rememberRide(searchingId);
      const customerCancel = await call(
        'POST',
        `/rides/${searchingId}/cancel`,
        searchingCustomer.token,
        {
          reason: 'Plans changed',
          note: 'No longer needed',
        },
      );
      expectStatus(customerCancel, 200);
      assert.equal(customerCancel.body.data.ride.status, 'CANCELLED');
      assert.equal(customerCancel.body.data.ride.cancellationReason, 'Plans changed');
      assert.equal(customerCancel.body.data.ride.cancelledByRole, 'CUSTOMER');
      assert.ok(
        await prisma.rideEventOutbox.findFirst({
          where: { rideId: searchingId, eventType: 'RIDE_CANCELLED' },
        }),
      );

      const duplicate = await call(
        'POST',
        `/rides/${searchingId}/cancel`,
        searchingCustomer.token,
        {
          reason: 'Again',
        },
      );
      expectStatus(duplicate, 200);
      assert.equal(duplicate.body.data.ride.status, 'CANCELLED');
      assert.equal(
        await prisma.rideStatusHistory.count({ where: { rideId: searchingId, action: 'CANCEL' } }),
        1,
      );

      // Driver cancels after assignment.
      const driverCustomer = await makeCustomer();
      const driver = await makeDriverFixture();
      const driverToken = await tokenForUserId(driver.driverUserId);
      const driverRide = await call('POST', '/rides', driverCustomer.token, requestBody());
      expectStatus(driverRide, 201);
      const driverRideId = driverRide.body.data.ride.id;
      rememberRide(driverRideId);
      await assignDriver({
        rideId: driverRideId,
        driverUserId: driver.driverUserId,
        actor: { id: null, role: 'DISPATCH' },
        source: 'DISPATCH',
      });
      const driverCancel = await call('POST', `/driver/rides/${driverRideId}/cancel`, driverToken, {
        reason: 'Vehicle problem',
      });
      expectStatus(driverCancel, 200);
      assert.equal(driverCancel.body.data.ride.status, 'CANCELLED');
      assert.equal(driverCancel.body.data.ride.cancelledByRole, 'DRIVER');
      assert.equal(
        (await prisma.driverProfile.findUniqueOrThrow({ where: { id: driver.driverProfileId } }))
          .isAvailable,
        true,
        'the driver returns online after a cancellation if still eligible',
      );

      // A ride in progress ends only when one administrator asks and a second approves (ADR-015).
      const admin = await makeAdminUser();
      const adminCustomer = await makeCustomer();
      const adminDriver = await makeDriverFixture();
      const adminDriverToken = await tokenForUserId(adminDriver.driverUserId);
      const adminRide = await call('POST', '/rides', adminCustomer.token, requestBody());
      expectStatus(adminRide, 201);
      const adminRideId = adminRide.body.data.ride.id;
      rememberRide(adminRideId);
      await assignDriver({
        rideId: adminRideId,
        driverUserId: adminDriver.driverUserId,
        actor: { id: null, role: 'DISPATCH' },
        source: 'DISPATCH',
      });
      for (const path of ['arriving', 'arrived', 'start']) {
        const response = await call(
          'POST',
          `/driver/rides/${adminRideId}/${path}`,
          adminDriverToken,
          { lat: AIRPORT.lat, lng: AIRPORT.lng },
        );
        expectStatus(response, 200);
      }

      const customerInProgress = await call(
        'POST',
        `/rides/${adminRideId}/cancel`,
        adminCustomer.token,
        { reason: 'I want to cancel' },
      );
      expectStatus(customerInProgress, 403);
      expectCode(customerInProgress, 'RIDE_CANCELLATION_NOT_ALLOWED');

      const noException = await call('POST', `/admin/rides/${adminRideId}/cancel`, admin.token, {
        reason: 'Operational cancellation',
      });
      expectStatus(noException, 403);
      expectCode(noException, 'RIDE_CANCELLATION_NOT_ALLOWED');

      // The former single-administrator switch is gone, whatever the request says.
      const oneAdmin = await call('POST', `/admin/rides/${adminRideId}/cancel`, admin.token, {
        reason: 'Safety incident reported',
        exceptional: true,
        exceptionalApprovalReference: `CASE-${RUN}`,
      });
      expectStatus(oneAdmin, 403);
      expectCode(oneAdmin, 'RIDE_CANCELLATION_NOT_ALLOWED');

      const second = await makeAdminUser();
      ConfigProvider.setOverride('rides.in_progress_cancellation.enabled', true);
      try {
        const requested = await call('POST', `/admin/rides/${adminRideId}/terminate`, admin.token, {
          outcome: 'CANCELLED',
          reason: 'Safety incident reported',
        });
        expectStatus(requested, 202);
        const approved = await call(
          'POST',
          `/admin/approvals/${requested.body.data.approvalId}/approve`,
          second.token,
          { expectedPayloadHash: requested.body.data.payloadHash },
        );
        expectStatus(approved, 200);
      } finally {
        ConfigProvider.clearOverrides();
      }
      const terminated = await prisma.ride.findUniqueOrThrow({ where: { id: adminRideId } });
      assert.equal(terminated.status, 'CANCELLED');
      assert.equal(terminated.cancelledByRole, 'ADMIN');
      assert.ok(
        await prisma.auditLog.findFirst({
          where: { rideId: adminRideId, action: 'RIDE_CANCELLED' },
        }),
      );

      await cleanupRide(searchingId);
      await cleanupRide(driverRideId);
      await cleanupRide(adminRideId);
      await cleanupDriverFixture(driver);
      await cleanupDriverFixture(adminDriver);
      await cleanupCustomer(searchingCustomer.user.id);
      await cleanupCustomer(driverCustomer.user.id);
      await cleanupCustomer(adminCustomer.user.id);
    });

    await test('13G keeps internal cancellation notes and actor ids Admin-only', async () => {
      const admin = await makeAdminUser();
      const customer = await makeCustomer();
      const driver = await makeDriverFixture();
      const driverToken = await tokenForUserId(driver.driverUserId);

      const created = await call('POST', '/rides', customer.token, requestBody());
      expectStatus(created, 201);
      const rideId = created.body.data.ride.id;
      rememberRide(rideId);
      await assignDriver({
        rideId,
        driverUserId: driver.driverUserId,
        actor: { id: null, role: 'DISPATCH' },
        source: 'DISPATCH',
      });

      const cancelled = await call('POST', `/admin/rides/${rideId}/cancel`, admin.token, {
        reason: 'Operational cancellation',
        note: 'Internal support note',
        cancellationFeeReference: 'FEE-PRIVATE-1',
      });
      expectStatus(cancelled, 200);
      assert.equal(cancelled.body.data.ride.cancellationNote, 'Internal support note');
      assert.equal(cancelled.body.data.ride.cancelledById, admin.user.id);

      const customerView = await call('GET', `/rides/${rideId}`, customer.token);
      expectStatus(customerView, 200);
      assert.equal('cancellationNote' in customerView.body.data.ride, false);
      assert.equal('cancelledById' in customerView.body.data.ride, false);
      assert.equal(customerView.body.data.ride.cancelledByRole, 'ADMIN');

      const customerList = await call('GET', '/rides?limit=50', customer.token);
      expectStatus(customerList, 200);
      const customerRow = customerList.body.data.rides.find(
        (ride: { id: string }) => ride.id === rideId,
      );
      assert.ok(customerRow);
      assert.equal('cancellationNote' in customerRow, false);
      assert.equal('cancelledById' in customerRow, false);

      const driverView = await call('GET', `/rides/${rideId}`, driverToken);
      expectStatus(driverView, 200);
      assert.equal('cancellationNote' in driverView.body.data.ride, false);
      assert.equal('cancelledById' in driverView.body.data.ride, false);

      const driverHistory = await call('GET', '/driver/rides/history?limit=50', driverToken);
      expectStatus(driverHistory, 200);
      const driverRow = driverHistory.body.data.rides.find(
        (ride: { id: string }) => ride.id === rideId,
      );
      assert.ok(driverRow);
      assert.equal('cancellationNote' in driverRow, false);
      assert.equal('cancelledById' in driverRow, false);

      // The cancellation endpoint itself returns the role projection, not the raw row.
      const customerCancelRide = await call('POST', '/rides', customer.token, requestBody());
      expectStatus(customerCancelRide, 201);
      const customerCancelId = customerCancelRide.body.data.ride.id;
      rememberRide(customerCancelId);
      const customerCancel = await call(
        'POST',
        `/rides/${customerCancelId}/cancel`,
        customer.token,
        { reason: 'Plans changed', note: 'Customer-visible? no' },
      );
      expectStatus(customerCancel, 200);
      assert.equal('cancellationNote' in customerCancel.body.data.ride, false);
      assert.equal('cancelledById' in customerCancel.body.data.ride, false);

      const adminView = await call('GET', `/admin/rides/${rideId}`, admin.token);
      expectStatus(adminView, 200);
      assert.equal(adminView.body.data.ride.cancellationNote, 'Internal support note');
      assert.equal(adminView.body.data.ride.cancelledById, admin.user.id);

      await cleanupRide(rideId);
      await cleanupRide(customerCancelId);
      await cleanupDriverFixture(driver);
      await cleanupCustomer(customer.user.id);
      await prisma.user.deleteMany({ where: { id: admin.user.id } });
    });

    await test('13G rolls back an Admin cancellation when its audit insert fails', async () => {
      const admin = await makeAdminUser();
      const customer = await makeCustomer();
      const driver = await makeDriverFixture();
      const created = await call('POST', '/rides', customer.token, requestBody());
      expectStatus(created, 201);
      const rideId = created.body.data.ride.id;
      rememberRide(rideId);
      await assignDriver({
        rideId,
        driverUserId: driver.driverUserId,
        actor: { id: null, role: 'DISPATCH' },
        source: 'DISPATCH',
      });

      const fn = `test_fail_audit_${RUN}`;
      await prisma.$executeRawUnsafe(
        `CREATE OR REPLACE FUNCTION "${fn}"() RETURNS trigger AS $$ BEGIN IF NEW."rideId" = '${rideId}' THEN RAISE EXCEPTION 'simulated audit insert failure'; END IF; RETURN NEW; END; $$ LANGUAGE plpgsql`,
      );
      await prisma.$executeRawUnsafe(
        `CREATE TRIGGER "${fn}_trg" BEFORE INSERT ON "audit_logs" FOR EACH ROW EXECUTE FUNCTION "${fn}"()`,
      );

      try {
        const failed = await call('POST', `/admin/rides/${rideId}/cancel`, admin.token, {
          reason: 'Operational cancellation',
          note: 'This audit must roll back',
        });
        assert.ok(failed.status >= 500, failed.text);

        const stored = await prisma.ride.findUniqueOrThrow({ where: { id: rideId } });
        assert.equal(stored.status, 'DRIVER_ASSIGNED', 'the cancellation rolled back');
        assert.equal(stored.cancelledAt, null);
        assert.equal(
          await prisma.rideStatusHistory.count({ where: { rideId, action: 'CANCEL' } }),
          0,
        );
        assert.equal(
          await prisma.rideEventOutbox.count({ where: { rideId, eventType: 'RIDE_CANCELLED' } }),
          0,
        );
        assert.equal(
          await prisma.auditLog.count({ where: { rideId, action: 'RIDE_CANCELLED' } }),
          0,
        );
      } finally {
        await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS "${fn}_trg" ON "audit_logs"`);
        await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS "${fn}"()`);
      }

      const retry = await call('POST', `/admin/rides/${rideId}/cancel`, admin.token, {
        reason: 'Operational cancellation',
      });
      expectStatus(retry, 200);
      assert.equal(retry.body.data.ride.status, 'CANCELLED');
      assert.ok(await prisma.auditLog.findFirst({ where: { rideId, action: 'RIDE_CANCELLED' } }));

      await cleanupRide(rideId);
      await cleanupDriverFixture(driver);
      await cleanupCustomer(customer.user.id);
      await prisma.user.deleteMany({ where: { id: admin.user.id } });
    });

    await test('13G withdraws outstanding offers on cancellation and tells offered Drivers', async () => {
      const customer = await makeCustomer();
      const first = await makeDriverFixture();
      const second = await makeDriverFixture();
      const secondToken = await tokenForUserId(second.driverUserId);
      const created = await call('POST', '/rides', customer.token, requestBody());
      expectStatus(created, 201);
      const rideId = created.body.data.ride.id;
      rememberRide(rideId);

      await prisma.rideOffer.createMany({
        data: [
          { rideId, driverProfileId: first.driverProfileId, ...sentOfferFields() },
          { rideId, driverProfileId: second.driverProfileId, ...sentOfferFields() },
        ],
      });

      const originalDispatch = NotificationService.dispatch;
      const notified: Array<{ userId: string; title: string }> = [];
      const captureDispatch: typeof originalDispatch = async (input) => {
        notified.push({ userId: input.userId, title: input.title });
      };
      (NotificationService as unknown as { dispatch: typeof originalDispatch }).dispatch =
        captureDispatch;

      try {
        const cancelled = await call('POST', `/rides/${rideId}/cancel`, customer.token, {
          reason: 'Customer cancelled while searching',
        });
        expectStatus(cancelled, 200);
      } finally {
        (NotificationService as unknown as { dispatch: typeof originalDispatch }).dispatch =
          originalDispatch;
      }

      const offers = await prisma.rideOffer.findMany({ where: { rideId } });
      assert.equal(offers.length, 2);
      assert.ok(offers.every((offer) => offer.status === 'WITHDRAWN'));
      assert.ok(offers.every((offer) => offer.withdrawnAt !== null));

      const event = await prisma.rideEventOutbox.findFirstOrThrow({
        where: { rideId, eventType: 'RIDE_CANCELLED' },
      });
      const payload = event.payload as {
        stoppedDispatch?: boolean;
        withdrawnOfferCount?: number;
        withdrawnOfferDriverProfileIds?: string[];
      };
      assert.equal(payload.stoppedDispatch, true);
      assert.equal(payload.withdrawnOfferCount, 2);
      assert.deepEqual(
        [...(payload.withdrawnOfferDriverProfileIds ?? [])].sort(),
        [first.driverProfileId, second.driverProfileId].sort(),
      );

      const acceptedAfterCancel = await call('PATCH', `/rides/${rideId}/accept`, secondToken);
      expectStatus(acceptedAfterCancel, 409);
      expectCode(acceptedAfterCancel, 'INVALID_RIDE_STATUS');
      assert.equal(await prisma.rideAssignment.count({ where: { rideId } }), 0);

      const { DispatchEligibilityService } =
        require('../src/modules/dispatch/dispatch.service') as typeof import('../src/modules/dispatch/dispatch.service');
      await DispatchEligibilityService.recordOffers(rideId, [
        first.driverUserId,
        second.driverUserId,
      ]);
      assert.equal(
        await prisma.rideOffer.count({ where: { rideId } }),
        2,
        'a cancelled ride cannot receive new offers',
      );

      assert.ok(notified.some((entry) => entry.userId === first.driverUserId));
      assert.ok(notified.some((entry) => entry.userId === second.driverUserId));

      await cleanupRide(rideId);
      await cleanupDriverFixture(first);
      await cleanupDriverFixture(second);
      await cleanupCustomer(customer.user.id);
    });

    await test('13G refuses cancellation after completion and duplicate effects', async () => {
      const customer = await makeCustomer();
      const driver = await makeDriverFixture();
      const driverToken = await tokenForUserId(driver.driverUserId);
      const created = await call('POST', '/rides', customer.token, requestBody());
      expectStatus(created, 201);
      const rideId = created.body.data.ride.id;
      rememberRide(rideId);
      await assignDriver({
        rideId,
        driverUserId: driver.driverUserId,
        actor: { id: null, role: 'DISPATCH' },
        source: 'DISPATCH',
      });
      for (const path of ['arriving', 'arrived', 'start']) {
        expectStatus(
          await call('POST', `/driver/rides/${rideId}/${path}`, driverToken, {
            lat: AIRPORT.lat,
            lng: AIRPORT.lng,
          }),
          200,
        );
      }
      expectStatus(
        await call('POST', `/driver/rides/${rideId}/complete`, driverToken, {
          actualDistanceKm: 4,
          actualDurationMinutes: 11,
        }),
        200,
      );

      const cancel = await call('POST', `/rides/${rideId}/cancel`, customer.token, {
        reason: 'Too late',
      });
      expectStatus(cancel, 409);
      expectCode(cancel, 'RIDE_ALREADY_COMPLETED');

      await cleanupRide(rideId);
      await cleanupDriverFixture(driver);
      await cleanupCustomer(customer.user.id);
    });

    /* --------------------------------------------------------------------------------- 13H */

    await test('13H enforces Customer/Driver IDOR protection and Admin access', async () => {
      const owner = await makeCustomer();
      const intruder = await makeCustomer();
      const driver = await makeDriverFixture();
      const otherDriver = await makeDriverFixture();
      const admin = await makeAdminUser();

      const created = await call('POST', '/rides', owner.token, requestBody());
      expectStatus(created, 201);
      const rideId = created.body.data.ride.id;
      rememberRide(rideId);
      await assignDriver({
        rideId,
        driverUserId: driver.driverUserId,
        actor: { id: null, role: 'DISPATCH' },
        source: 'DISPATCH',
      });

      const customerIdor = await call('GET', `/rides/${rideId}`, intruder.token);
      expectStatus(customerIdor, 404);

      const driverIdor = await call(
        'GET',
        `/rides/${rideId}`,
        await tokenForUserId(otherDriver.driverUserId),
      );
      expectStatus(driverIdor, 404);

      const adminGet = await call('GET', `/admin/rides/${rideId}`, admin.token);
      expectStatus(adminGet, 200);
      assert.equal(adminGet.body.data.ride.id, rideId);
      assert.equal(adminGet.body.data.ride.customerProfile.user.email !== undefined, true);

      const adminHistory = await call('GET', `/admin/rides/${rideId}/history`, admin.token);
      expectStatus(adminHistory, 200);
      assert.ok(adminHistory.body.data.history.length >= 3);

      const adminSearch = await call(
        'GET',
        `/admin/rides?rideReference=${encodeURIComponent(created.body.data.ride.rideReference)}`,
        admin.token,
      );
      expectStatus(adminSearch, 200);
      assert.equal(adminSearch.body.data.rides.length, 1);

      const metrics = await call('GET', '/admin/rides/metrics', admin.token);
      expectStatus(metrics, 200);
      assert.ok(metrics.body.data.created >= 1);

      await cleanupRide(rideId);
      await cleanupDriverFixture(driver);
      await cleanupDriverFixture(otherDriver);
      await cleanupCustomer(owner.user.id);
      await cleanupCustomer(intruder.user.id);
    });

    await test('13H scopes Operator and Fleet Manager reads, masks PII and enforces permissions', async () => {
      const customer = await makeCustomer();
      const fixture = await makeDriverFixture();
      const operatorToken = await tokenForUserId(fixture.operatorUserId);

      const otherFixture = await makeDriverFixture();
      const otherOperatorToken = await tokenForUserId(otherFixture.operatorUserId);

      const fleet = await makeFleetManager(fixture.operatorId);
      const limitedFleet = await makeFleetManager(fixture.operatorId, ['VEHICLE_VIEW']);
      const suspendedFleet = await makeFleetManager(
        fixture.operatorId,
        ['DRIVER_VIEW'],
        'SUSPENDED',
      );

      const created = await call('POST', '/rides', customer.token, requestBody());
      expectStatus(created, 201);
      const rideId = created.body.data.ride.id;
      rememberRide(rideId);
      await assignDriver({
        rideId,
        driverUserId: fixture.driverUserId,
        actor: { id: null, role: 'DISPATCH' },
        source: 'DISPATCH',
      });

      const ownList = await call('GET', '/operator/rides', operatorToken);
      expectStatus(ownList, 200);
      assert.ok(ownList.body.data.rides.some((ride: { id: string }) => ride.id === rideId));

      const otherList = await call('GET', '/operator/rides', otherOperatorToken);
      expectStatus(otherList, 200);
      assert.ok(!otherList.body.data.rides.some((ride: { id: string }) => ride.id === rideId));

      const otherGet = await call('GET', `/operator/rides/${rideId}`, otherOperatorToken);
      expectStatus(otherGet, 403);
      expectCode(otherGet, 'RIDE_ACCESS_DENIED');

      const ownGet = await call('GET', `/operator/rides/${rideId}`, operatorToken);
      expectStatus(ownGet, 200);
      const masked = ownGet.body.data.ride;
      assert.equal(masked.piiMasked, true);
      assert.equal(masked.customerProfile.user.email, undefined);
      assert.equal(masked.customerProfile.user.lastName, `${customer.user.lastName?.charAt(0)}.`);
      assert.equal(masked.pickupLatitude, Math.round(AIRPORT.lat * 1_000) / 1_000);

      const fleetList = await call('GET', '/fleet-manager/rides', fleet.token);
      expectStatus(fleetList, 200);
      assert.ok(fleetList.body.data.rides.some((ride: { id: string }) => ride.id === rideId));

      const deniedPermission = await call('GET', '/fleet-manager/rides', limitedFleet.token);
      expectStatus(deniedPermission, 403);

      const suspendedMembership = await call('GET', '/fleet-manager/rides', suspendedFleet.token);
      expectStatus(suspendedMembership, 403);

      assert.equal(
        await canAccessRideRoom({ id: customer.user.id, role: 'CUSTOMER' }, rideId),
        true,
      );
      assert.equal(
        await canAccessRideRoom({ id: fixture.operatorUserId, role: 'TVDE_OPERATOR' }, rideId),
        true,
      );
      assert.equal(
        await canAccessRideRoom({ id: otherFixture.operatorUserId, role: 'TVDE_OPERATOR' }, rideId),
        false,
      );
      assert.equal(
        await canAccessRideRoom({ id: fleet.user.id, role: 'FLEET_MANAGER' }, rideId),
        true,
      );
      assert.equal(
        await canAccessRideRoom({ id: limitedFleet.user.id, role: 'FLEET_MANAGER' }, rideId),
        false,
      );

      await cleanupRide(rideId);
      for (const user of [fleet.user, limitedFleet.user, suspendedFleet.user]) {
        await prisma.operatorMember.deleteMany({ where: { userId: user.id } });
        await prisma.user.deleteMany({ where: { id: user.id } });
      }
      await cleanupDriverFixture(fixture);
      await cleanupDriverFixture(otherFixture);
      await cleanupCustomer(customer.user.id);
    });

    await test('13H outbox survives a publishing failure and a retry publishes it exactly once', async () => {
      const { setRideEventTransport, flushPendingRideEvents } =
        require('../src/modules/ride/ride.events') as typeof import('../src/modules/ride/ride.events');
      const customer = await makeCustomer();

      setRideEventTransport(() => {
        throw new Error('event transport unavailable');
      });
      try {
        const created = await call('POST', '/rides', customer.token, requestBody());
        expectStatus(created, 201);
        const rideId = created.body.data.ride.id;
        rememberRide(rideId);

        const failed = await prisma.rideEventOutbox.findFirstOrThrow({
          where: { rideId, eventType: 'RIDE_REQUESTED' },
        });
        assert.notEqual(failed.status, 'PUBLISHED');
        assert.ok(failed.lastError?.includes('event transport unavailable'));

        setRideEventTransport(() => undefined);
        await prisma.rideEventOutbox.update({
          where: { id: failed.id },
          data: { availableAt: new Date(Date.now() - 1_000) },
        });
        await flushPendingRideEvents();
        const published = await prisma.rideEventOutbox.findUniqueOrThrow({
          where: { id: failed.id },
        });
        assert.equal(published.status, 'PUBLISHED');
        assert.ok(published.publishedAt);

        await cleanupRide(rideId);
      } finally {
        setRideEventTransport(null);
      }
      await cleanupCustomer(customer.user.id);
    });

    await test('13H never publishes without a transport and delivers once one is configured', async () => {
      const { setRideEventTransport, flushPendingRideEvents, RIDE_EVENT_TRANSPORT_MISSING } =
        require('../src/modules/ride/ride.events') as typeof import('../src/modules/ride/ride.events');
      const customer = await makeCustomer();
      const delivered = new Set<string>();

      setRideEventTransport(null);
      const created = await call('POST', '/rides', customer.token, requestBody());
      expectStatus(created, 201);
      const rideId = created.body.data.ride.id;
      rememberRide(rideId);

      const before = await prisma.rideEventOutbox.findMany({ where: { rideId } });
      assert.ok(before.length > 0);
      assert.ok(before.every((event) => event.status !== 'PUBLISHED'));
      assert.ok(before.every((event) => event.lastError === RIDE_EVENT_TRANSPORT_MISSING));

      setRideEventTransport((event) => {
        delivered.add(event.idempotencyKey);
      });
      try {
        await flushPendingRideEvents();
        const after = await prisma.rideEventOutbox.findMany({ where: { rideId } });
        assert.ok(after.every((event) => event.status === 'PUBLISHED'));
        assert.equal(delivered.size, after.length, 'each event is delivered once');

        await flushPendingRideEvents();
        assert.equal(delivered.size, after.length, 'a re-flush must not redeliver PUBLISHED rows');
      } finally {
        setRideEventTransport(null);
        await cleanupRide(rideId);
      }
      await cleanupCustomer(customer.user.id);
    });

    await test('13H recovers an event that reached FAILED after the retry limit', async () => {
      const { setRideEventTransport, flushPendingRideEvents, requeueFailedRideEvents } =
        require('../src/modules/ride/ride.events') as typeof import('../src/modules/ride/ride.events');
      const customer = await makeCustomer();

      setRideEventTransport(() => {
        throw new Error('event transport unavailable');
      });
      try {
        const created = await call('POST', '/rides', customer.token, requestBody());
        expectStatus(created, 201);
        const rideId = created.body.data.ride.id;
        rememberRide(rideId);

        for (let attempt = 0; attempt < 3; attempt += 1) {
          await prisma.rideEventOutbox.updateMany({
            where: { rideId, status: { in: ['PENDING', 'FAILED'] } },
            data: { availableAt: new Date(Date.now() - 1_000) },
          });
          await flushPendingRideEvents();
        }

        const failed = await prisma.rideEventOutbox.findFirstOrThrow({
          where: { rideId, eventType: 'RIDE_REQUESTED' },
        });
        assert.equal(failed.status, 'FAILED');
        assert.equal(failed.attempts, 3);

        await prisma.rideEventOutbox.update({
          where: { id: failed.id },
          data: { availableAt: new Date(Date.now() - 1_000) },
        });
        const requeued = await requeueFailedRideEvents();
        assert.ok(requeued >= 1);

        setRideEventTransport(() => undefined);
        await flushPendingRideEvents();
        const recovered = await prisma.rideEventOutbox.findUniqueOrThrow({
          where: { id: failed.id },
        });
        assert.equal(recovered.status, 'PUBLISHED');
        assert.ok(recovered.publishedAt);

        await cleanupRide(rideId);
      } finally {
        setRideEventTransport(null);
      }
      await cleanupCustomer(customer.user.id);
    });

    /* --------------------------------------------------------------------------------- 13I gaps */

    await test('13I persists place references and location metadata', async () => {
      const customer = await makeCustomer();
      const created = await call(
        'POST',
        '/rides',
        customer.token,
        requestBody({
          pickup: {
            address: 'Aeroporto de Lisboa',
            lat: AIRPORT.lat,
            lng: AIRPORT.lng,
            placeReference: 'place-airport',
            metadata: { terminal: 'T1', gate: 'A12' },
          },
          destination: {
            address: 'Gare do Oriente',
            lat: ORIENTE.lat,
            lng: ORIENTE.lng,
            placeReference: 'place-oriente',
            metadata: { floor: '0' },
          },
        }),
      );
      expectStatus(created, 201);
      const rideId = created.body.data.ride.id;
      rememberRide(rideId);

      const stored = await prisma.ride.findUniqueOrThrow({ where: { id: rideId } });
      assert.equal(stored.pickupPlaceReference, 'place-airport');
      assert.deepEqual(stored.pickupMetadata, { terminal: 'T1', gate: 'A12' });
      assert.equal(stored.dropoffPlaceReference, 'place-oriente');
      assert.deepEqual(stored.dropoffMetadata, { floor: '0' });

      await cleanupRide(rideId);
      await cleanupCustomer(customer.user.id);
    });

    await test('13I sweep closes stale searches as NO_DRIVER_FOUND or EXPIRED', async () => {
      const noDriverCustomer = await makeCustomer();
      const offeredCustomer = await makeCustomer();
      const driver = await makeDriverFixture();
      const old = new Date(Date.now() - 10 * 60_000);

      const noDriverRide = await makeDirectRide(noDriverCustomer.profile.id, 'SEARCHING', {
        searchStartedAt: old,
        requestedAt: old,
      });
      const offeredRide = await makeDirectRide(offeredCustomer.profile.id, 'SEARCHING', {
        searchStartedAt: old,
        requestedAt: old,
      });
      await prisma.rideOffer.create({
        data: {
          rideId: offeredRide.id,
          driverProfileId: driver.driverProfileId,
          ...sentOfferFields(),
        },
      });

      const result = await sweepStaleSearches({ now: new Date() });
      assert.ok(result.scanned >= 2, JSON.stringify(result));
      assert.ok(result.noDriverFound >= 1);
      assert.ok(result.expired >= 1);

      const noDriver = await prisma.ride.findUniqueOrThrow({ where: { id: noDriverRide.id } });
      const expired = await prisma.ride.findUniqueOrThrow({ where: { id: offeredRide.id } });
      assert.equal(noDriver.status, 'NO_DRIVER_FOUND');
      assert.equal(expired.status, 'EXPIRED');
      assert.ok(
        await prisma.rideStatusHistory.findFirst({
          where: { rideId: noDriverRide.id, action: 'NO_DRIVER_FOUND' },
        }),
      );
      assert.ok(
        await prisma.rideStatusHistory.findFirst({
          where: { rideId: offeredRide.id, action: 'EXPIRE' },
        }),
      );
      assert.ok(
        await prisma.rideEventOutbox.findFirst({
          where: { rideId: noDriverRide.id, eventType: 'RIDE_NO_DRIVER_FOUND' },
        }),
      );
      assert.ok(
        await prisma.rideEventOutbox.findFirst({
          where: { rideId: offeredRide.id, eventType: 'RIDE_EXPIRED' },
        }),
      );

      await cleanupRide(noDriverRide.id);
      await cleanupRide(offeredRide.id);
      await cleanupDriverFixture(driver);
      await cleanupCustomer(noDriverCustomer.user.id);
      await cleanupCustomer(offeredCustomer.user.id);
    });

    await test('13I scheduled activation and expiry write lifecycle history', async () => {
      const activationCustomer = await makeCustomer();
      const expiryCustomer = await makeCustomer();
      const future = new Date(Date.now() + 10 * 60_000);
      const past = new Date(Date.now() - 60 * 60_000);
      const activationRide = await makeDirectRide(activationCustomer.profile.id, 'SCHEDULED', {
        scheduledAt: future,
      });
      const expiryRide = await makeDirectRide(expiryCustomer.profile.id, 'SCHEDULED', {
        scheduledAt: past,
      });
      const deps = {
        now: () => new Date(),
        scheduleBusyRetry: async () => undefined,
      };

      const activation = await processScheduledRide(
        { data: { rideId: activationRide.id }, attemptsMade: 0 },
        deps,
      );
      assert.equal(activation, 'DISPATCHED');
      const activated = await prisma.ride.findUniqueOrThrow({ where: { id: activationRide.id } });
      assert.equal(activated.status, 'SEARCHING');
      assert.ok(
        await prisma.rideStatusHistory.findFirst({
          where: { rideId: activationRide.id, action: 'ACTIVATE' },
        }),
      );
      assert.ok(
        await prisma.rideStatusHistory.findFirst({
          where: { rideId: activationRide.id, action: 'START_SEARCH' },
        }),
      );

      const expiry = await processScheduledRide(
        { data: { rideId: expiryRide.id }, attemptsMade: 0 },
        deps,
      );
      assert.equal(expiry, 'EXPIRED');
      const expired = await prisma.ride.findUniqueOrThrow({ where: { id: expiryRide.id } });
      assert.equal(expired.status, 'CANCELLED');
      assert.ok(
        await prisma.rideStatusHistory.findFirst({
          where: { rideId: expiryRide.id, action: 'CANCEL' },
        }),
      );

      await cleanupRide(activationRide.id);
      await cleanupRide(expiryRide.id);
      await cleanupCustomer(activationCustomer.user.id);
      await cleanupCustomer(expiryCustomer.user.id);
    });

    await test('13I SOS emergency escalation writes lifecycle history', async () => {
      const customer = await makeCustomer();
      const ride = await makeDirectRide(customer.profile.id, 'IN_PROGRESS');

      const escalated = await RideService.escalateRideToEmergency(
        { id: ride.id, status: 'IN_PROGRESS' },
        { id: customer.user.id, role: 'CUSTOMER' },
      );
      assert.equal(escalated, true);
      const updated = await prisma.ride.findUniqueOrThrow({ where: { id: ride.id } });
      assert.equal(updated.status, 'EMERGENCY');
      const history = await prisma.rideStatusHistory.findFirst({
        where: { rideId: ride.id, action: 'ESCALATE_EMERGENCY' },
      });
      assert.ok(history);
      assert.equal(history.newStatus, 'EMERGENCY');

      await cleanupRide(ride.id);
      await cleanupCustomer(customer.user.id);
    });

    await test('13I mid-search Operator/Vehicle invalidation blocks assignment', async () => {
      const customer = await makeCustomer();
      const driver = await makeDriverFixture();
      const created = await call('POST', '/rides', customer.token, requestBody());
      expectStatus(created, 201);
      const rideId = created.body.data.ride.id;
      rememberRide(rideId);

      await prisma.tvdeOperator.update({
        where: { id: driver.operatorId },
        data: { status: 'SUSPENDED' },
      });
      await assert.rejects(
        assignDriver({
          rideId,
          driverUserId: driver.driverUserId,
          actor: { id: null, role: 'DISPATCH' },
          source: 'DISPATCH',
        }),
        (err: any) => err?.code === 'DRIVER_NOT_ELIGIBLE',
      );

      await prisma.tvdeOperator.update({
        where: { id: driver.operatorId },
        data: { status: 'APPROVED' },
      });
      await prisma.vehicle.update({
        where: { id: driver.vehicleId },
        data: { approvalStatus: 'SUSPENDED' },
      });
      await assert.rejects(
        assignDriver({
          rideId,
          driverUserId: driver.driverUserId,
          actor: { id: null, role: 'DISPATCH' },
          source: 'DISPATCH',
        }),
        (err: any) => err?.code === 'DRIVER_NOT_ELIGIBLE',
      );

      await cleanupRide(rideId);
      await cleanupDriverFixture(driver);
      await cleanupCustomer(customer.user.id);
    });

    await test('13I concurrent cancellation and assignment cannot corrupt the ride', async () => {
      const customer = await makeCustomer();
      const driver = await makeDriverFixture();
      const ride = await makeDirectRide(customer.profile.id, 'SEARCHING');

      const outcomes = await Promise.allSettled([
        RideService.cancelRide(customer.user.id, ride.id, { reason: 'Concurrent cancellation' }),
        assignDriver({
          rideId: ride.id,
          driverUserId: driver.driverUserId,
          actor: { id: null, role: 'DISPATCH' },
          source: 'DISPATCH',
        }),
      ]);
      assert.ok(outcomes.length === 2);
      const current = await prisma.ride.findUniqueOrThrow({ where: { id: ride.id } });
      assert.ok(['CANCELLED', 'DRIVER_ASSIGNED'].includes(current.status));
      if (current.status === 'CANCELLED') {
        assert.equal(
          await prisma.rideAssignment.count({ where: { rideId: ride.id, status: 'ACTIVE' } }),
          0,
        );
      }
      const history = await prisma.rideStatusHistory.findMany({
        where: { rideId: ride.id },
        orderBy: { createdAt: 'asc' },
      });
      assert.ok(history.length >= 1);

      await cleanupRide(ride.id);
      await cleanupDriverFixture(driver);
      await cleanupCustomer(customer.user.id);
    });

    await test('13I maintenance run retries outbox events and keeps metrics complete', async () => {
      const customer = await makeCustomer();
      const created = await call('POST', '/rides', customer.token, requestBody());
      expectStatus(created, 201);
      const rideId = created.body.data.ride.id;
      rememberRide(rideId);

      const maintenance = await runRideMaintenance();
      assert.equal(typeof maintenance.outboxRideIdsRetried, 'number');
      assert.equal(typeof maintenance.outboxRequeued, 'number');
      const metrics = RideMetrics.snapshot();
      for (const key of [
        'averageAssignmentTimeMs',
        'dispatchIntegrationFailures',
        'outboxPublishingFailures',
        'completionFailures',
      ] as const) {
        assert.equal(typeof metrics[key], 'number');
      }

      await cleanupRide(rideId);
      await cleanupCustomer(customer.user.id);
    });

    await test('13I mid-search driver document expiry blocks assignment', async () => {
      const customer = await makeCustomer();
      const driver = await makeDriverFixture();
      const created = await call('POST', '/rides', customer.token, requestBody());
      expectStatus(created, 201);
      const rideId = created.body.data.ride.id;
      rememberRide(rideId);

      await prisma.driverDocument.updateMany({
        where: { driverProfileId: driver.driverProfileId },
        data: { drivingLicenseExpiresAt: PAST },
      });

      await assert.rejects(
        assignDriver({
          rideId,
          driverUserId: driver.driverUserId,
          actor: { id: null, role: 'DISPATCH' },
          source: 'DISPATCH',
        }),
        (err: any) =>
          err?.code === 'DRIVER_NOT_ELIGIBLE' &&
          (err?.details ?? []).some((detail: any) => detail.path === 'DRIVER_DOCUMENT_EXPIRED'),
      );

      await cleanupRide(rideId);
      await cleanupDriverFixture(driver);
      await cleanupCustomer(customer.user.id);
    });

    await test('13I notification failure keeps completion and increments downstreamFailures', async () => {
      const customer = await makeCustomer();
      const driver = await makeDriverFixture();
      const driverToken = await tokenForUserId(driver.driverUserId);
      const created = await call('POST', '/rides', customer.token, requestBody());
      expectStatus(created, 201);
      const rideId = created.body.data.ride.id;
      rememberRide(rideId);
      await assignDriver({
        rideId,
        driverUserId: driver.driverUserId,
        actor: { id: null, role: 'DISPATCH' },
        source: 'DISPATCH',
      });
      for (const path of ['arriving', 'arrived', 'start']) {
        expectStatus(
          await call('POST', `/driver/rides/${rideId}/${path}`, driverToken, {
            lat: AIRPORT.lat,
            lng: AIRPORT.lng,
          }),
          200,
        );
      }

      const originalDispatch = NotificationService.dispatch;
      const before = RideMetrics.snapshot().downstreamFailures;
      (NotificationService as unknown as { dispatch: typeof originalDispatch }).dispatch =
        async () => {
          throw new Error('notification transport unavailable');
        };

      try {
        const completed = await call('POST', `/driver/rides/${rideId}/complete`, driverToken, {
          actualDistanceKm: 5,
          actualDurationMinutes: 12,
        });
        expectStatus(completed, 200);
        assert.equal(completed.body.data.ride.status, 'COMPLETED');

        await new Promise((resolve) => setTimeout(resolve, 100));
        assert.ok(
          RideMetrics.snapshot().downstreamFailures > before,
          'notification failure must increment downstreamFailures',
        );
        assert.equal(
          (await prisma.ride.findUniqueOrThrow({ where: { id: rideId } })).status,
          'COMPLETED',
          'notification failure must not undo completion',
        );
      } finally {
        (NotificationService as unknown as { dispatch: typeof originalDispatch }).dispatch =
          originalDispatch;
      }

      await cleanupRide(rideId);
      await cleanupDriverFixture(driver);
      await cleanupCustomer(customer.user.id);
    });

    await test('13I completion downstream event failure stays COMPLETED and recovers', async () => {
      const customer = await makeCustomer();
      const driver = await makeDriverFixture();
      const driverToken = await tokenForUserId(driver.driverUserId);
      const created = await call('POST', '/rides', customer.token, requestBody());
      expectStatus(created, 201);
      const rideId = created.body.data.ride.id;
      rememberRide(rideId);
      await assignDriver({
        rideId,
        driverUserId: driver.driverUserId,
        actor: { id: null, role: 'DISPATCH' },
        source: 'DISPATCH',
      });
      for (const path of ['arriving', 'arrived', 'start']) {
        expectStatus(
          await call('POST', `/driver/rides/${rideId}/${path}`, driverToken, {
            lat: AIRPORT.lat,
            lng: AIRPORT.lng,
          }),
          200,
        );
      }

      const before = RideMetrics.snapshot().downstreamFailures;
      setRideEventTransport(() => {
        throw new Error('downstream event consumer unavailable');
      });

      try {
        const completed = await call('POST', `/driver/rides/${rideId}/complete`, driverToken, {
          actualDistanceKm: 6,
          actualDurationMinutes: 14,
        });
        expectStatus(completed, 200);
        assert.equal(completed.body.data.ride.status, 'COMPLETED');
        assert.ok(RideMetrics.snapshot().downstreamFailures > before);

        const event = await prisma.rideEventOutbox.findFirstOrThrow({
          where: { rideId, eventType: 'RIDE_COMPLETED' },
        });
        assert.notEqual(event.status, 'PUBLISHED');
      } finally {
        setRideEventTransport(() => undefined);
      }

      await prisma.rideEventOutbox.updateMany({
        where: { rideId, eventType: 'RIDE_COMPLETED' },
        data: { availableAt: new Date(Date.now() - 1_000) },
      });
      await flushPendingRideEvents();
      const recovered = await prisma.rideEventOutbox.findFirstOrThrow({
        where: { rideId, eventType: 'RIDE_COMPLETED' },
      });
      assert.equal(recovered.status, 'PUBLISHED');
      assert.equal(
        (await prisma.ride.findUniqueOrThrow({ where: { id: rideId } })).status,
        'COMPLETED',
      );
      setRideEventTransport(null);

      await cleanupRide(rideId);
      await cleanupDriverFixture(driver);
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
