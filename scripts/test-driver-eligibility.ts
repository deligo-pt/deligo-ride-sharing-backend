/**
 * Sprint 2: central driver eligibility, one-active-ride protection, availability protection and
 * scheduled-worker safety.
 *
 * Needs a LOCAL database and Redis (see scripts/helpers/local-only-env.ts, which refuses anything
 * else), NODE_ENV=development and `npm run seed:dev` (ride pricing). Everything it creates is
 * removed at the end. Run: `npm run test:driver-eligibility`.
 *
 * The eligibility rules are evaluated in STRICT mode (an approved Operator is required) unless a
 * test says otherwise, because that is how production behaves.
 */
import { network } from './helpers/local-only-env';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import bcrypt from 'bcrypt';
import type {
  DocumentStatus,
  KycStatus,
  OperatorStatus,
  RideStatus,
  UserStatus,
  VehicleApprovalStatus,
  VehicleType,
} from '@prisma/client';
import { createApp } from '../src/app';
import { config } from '../src/config';
import prisma from '../src/config/db';
import { ACTIVE_DRIVERS_GEO_KEY, LocationService, redis } from '../src/utils/redis';
import { asDriverId } from '../src/types/identity';
import {
  DriverNotEligibleError,
  EligibilityService,
  DOCUMENT_EXPIRY_POLICY,
  type EligibilityReasonCode,
} from '../src/modules/driver/eligibility.service';
import type { EligibilityOptions } from '../src/modules/driver/eligibility.service';
import { RideService } from '../src/modules/ride/ride.service';
import { processScheduledRide, type ScheduledRideDeps } from '../src/queues/ride.processor';
import { rideQueue } from '../src/queues/ride.queue';
import { addQualifications, verifiedCompliance } from './helpers/compliance-fixtures';
import { recordPayment } from './helpers/prepay';
import { purgeCancellations } from './helpers/purge-cancellations';

const RUN = crypto.randomBytes(3).toString('hex');
const PASSWORD = 'Test@12345';
const PICKUP = { lat: 38.7742, lng: -9.1342 };
const DROPOFF = { lat: 38.7678, lng: -9.099 };
const FUTURE = new Date(Date.now() + 365 * 24 * 3600 * 1000);
const PAST = new Date(Date.now() - 24 * 3600 * 1000);
const STRICT: EligibilityOptions = { policy: { requireApprovedOperator: true } };
const URL_FILE = 'https://files.example.test/doc.pdf';

let passed = 0;
let counter = 0;
const userIds: string[] = [];
const driverProfileIds: string[] = [];
const plates: string[] = [];

const test = async (name: string, fn: () => Promise<void>): Promise<void> => {
  await fn();
  passed += 1;
  console.log(`✅ ${name}`);
};

const nextTag = (): string => `${RUN}${(counter += 1).toString(36)}`;

interface DriverSpec {
  userStatus?: UserStatus;
  kycStatus?: KycStatus;
  withDocument?: boolean;
  documentStatus?: DocumentStatus;
  /** null = no expiry date anywhere. */
  licenceExpiresAt?: Date | null;
  operatorLicenceExpiresAt?: Date | null;
  nationalIdExpiresAt?: Date;
  association?: 'ACTIVE' | 'SUSPENDED' | 'PENDING' | 'TERMINATED' | 'NONE';
  operatorStatus?: OperatorStatus;
  vehicle?: 'ASSIGNED' | 'NONE' | 'PENDING_ASSIGNMENT';
  vehicleApproval?: VehicleApprovalStatus;
  vehicleType?: VehicleType;
  /** null = insurance document on file without an expiry date. */
  vehicleInsuranceExpiry?: Date | null;
  vehicleBelongsToOtherOperator?: boolean;
  available?: boolean;
}

/** Operator + its user, reused by drivers of the same fixture. */
const makeOperator = async (
  status: OperatorStatus = 'APPROVED',
  licenceExpiresAt: Date | null = null,
) => {
  const tag = nextTag();
  const user = await prisma.user.create({
    data: {
      email: `elig.${RUN}.op${tag}@deligo.test`,
      role: 'TVDE_OPERATOR',
      status: 'ACTIVE',
      referralCode: `EO${tag}`.toUpperCase().slice(0, 14),
    },
  });
  userIds.push(user.id);
  return prisma.tvdeOperator.create({
    data: {
      userId: user.id,
      tradingName: `Operator ${tag}`,
      imtLicenceNumber: `IMT-${tag}`,
      nif: `NIF-${tag}`,
      status,
      licenceExpiresAt,
    },
  });
};

/** A driver that is eligible in every respect, unless `spec` breaks something. */
const makeDriver = async (spec: DriverSpec = {}, sharedOperatorId?: string) => {
  const tag = nextTag();
  const email = `elig.${RUN}.d${tag}@deligo.test`;
  const user = await prisma.user.create({
    data: {
      email,
      role: 'DRIVER',
      status: spec.userStatus ?? 'ACTIVE',
      isEmailVerified: true,
      referralCode: `ED${tag}`.toUpperCase().slice(0, 14),
    },
  });
  userIds.push(user.id);
  await prisma.account.create({
    data: {
      userId: user.id,
      provider: 'CREDENTIALS',
      providerAccountId: user.id,
      email,
      passwordHash: await bcrypt.hash(PASSWORD, 10),
    },
  });
  const licenceExpiry = spec.licenceExpiresAt === undefined ? FUTURE : spec.licenceExpiresAt;
  const profile = await prisma.driverProfile.create({
    data: {
      userId: user.id,
      kycStatus: spec.kycStatus ?? 'APPROVED',
      licenseNumber: `DL-${RUN}-${tag}`,
      licenseExpiresAt: licenceExpiry,
      imtDriverRegistrationNumber: `IMT-DRV-${RUN}-${tag}`,
      ...verifiedCompliance(),
      isAvailable: spec.available ?? true,
      // Part 13 arrival validation falls back to the last recorded location for legacy clients.
      currentLatitude: PICKUP.lat,
      currentLongitude: PICKUP.lng,
    },
  });
  driverProfileIds.push(profile.id);
  await addQualifications(prisma, profile.id, user.id);
  if (spec.withDocument !== false) {
    await prisma.driverDocument.create({
      data: {
        driverProfileId: profile.id,
        verificationStatus: spec.documentStatus ?? 'APPROVED',
        drivingLicenseUrl: URL_FILE,
        drivingLicenseExpiresAt: licenceExpiry,
        nationalIdExpiresAt: spec.nationalIdExpiresAt ?? null,
        nationalIdUrl: URL_FILE,
        driverSelfieUrl: URL_FILE,
        proofOfAddressUrl: URL_FILE,
        taxIdUrl: URL_FILE,
      },
    });
  }

  const operator =
    sharedOperatorId !== undefined
      ? { id: sharedOperatorId }
      : await makeOperator(
          spec.operatorStatus ?? 'APPROVED',
          spec.operatorLicenceExpiresAt ?? null,
        );

  const association = spec.association ?? 'ACTIVE';
  if (association !== 'NONE') {
    await prisma.driverOperatorAssociation.create({
      data: {
        driverProfileId: profile.id,
        tvdeOperatorId: operator.id,
        status: association,
        initiatedBy: 'DRIVER',
        driverConsentAt: new Date(),
        operatorApprovedAt: association === 'PENDING' ? null : new Date(),
        activatedAt: association === 'ACTIVE' ? new Date() : null,
        ...(association === 'TERMINATED' && { terminatedAt: new Date() }),
      },
    });
  }

  let vehicleId: string | null = null;
  if ((spec.vehicle ?? 'ASSIGNED') !== 'NONE') {
    const plate = `EL-${tag}`.toUpperCase();
    plates.push(plate);
    const vehicleOperatorId = spec.vehicleBelongsToOtherOperator
      ? (await makeOperator('APPROVED')).id
      : operator.id;
    const vehicle = await prisma.vehicle.create({
      data: {
        tvdeOperatorId: vehicleOperatorId,
        vehicleClass: 'ECONOMY',
        vehicleType: spec.vehicleType ?? 'Hatchback',
        brand: 'VW',
        model: 'Polo',
        year: 2021,
        color: 'Red',
        licensePlate: plate,
        approvalStatus: spec.vehicleApproval ?? 'APPROVED',
        registrationDocumentUrl: URL_FILE,
        registrationExpiryDate: FUTURE,
        insuranceDocumentUrl: URL_FILE,
        insuranceExpiryDate:
          spec.vehicleInsuranceExpiry === undefined ? FUTURE : spec.vehicleInsuranceExpiry,
        inspectionDocumentUrl: URL_FILE,
        inspectionExpiryDate: FUTURE,
        tvdeRegistrationEvidenceUrl: URL_FILE,
        tvdeRegistrationExpiryDate: FUTURE,
      },
    });
    vehicleId = vehicle.id;
    await prisma.driverVehicleAssignment.create({
      data: {
        driverProfileId: profile.id,
        vehicleId: vehicle.id,
        status: spec.vehicle === 'PENDING_ASSIGNMENT' ? 'PENDING' : 'ACTIVE',
        activatedAt: spec.vehicle === 'PENDING_ASSIGNMENT' ? null : new Date(),
      },
    });
  }

  return { userId: user.id, email, profileId: profile.id, operatorId: operator.id, vehicleId };
};

const makeCustomer = async () => {
  const tag = nextTag();
  const user = await prisma.user.create({
    data: {
      email: `elig.${RUN}.c${tag}@deligo.test`,
      role: 'CUSTOMER',
      status: 'ACTIVE',
      isEmailVerified: true,
      referralCode: `EC${tag}`.toUpperCase().slice(0, 14),
    },
  });
  userIds.push(user.id);
  const profile = await prisma.customerProfile.create({ data: { userId: user.id } });
  return { userId: user.id, profileId: profile.id };
};

const makeRide = async (
  customerProfileId: string,
  status: RideStatus,
  extra: { driverProfileId?: string; vehicleType?: VehicleType; scheduledAt?: Date } = {},
) => {
  const ride = await prisma.ride.create({
    data: {
      rideReference: `RIDE-TEST-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
      customerId: customerProfileId,
      driverProfileId: extra.driverProfileId ?? null,
      vehicleType: extra.vehicleType ?? 'Hatchback',
      pickupAddress: 'A',
      pickupLatitude: PICKUP.lat,
      pickupLongitude: PICKUP.lng,
      dropoffAddress: 'B',
      dropoffLatitude: DROPOFF.lat,
      dropoffLongitude: DROPOFF.lng,
      estimatedFare: 10,
      status,
      // An open ride counts as offered to every test Driver, as Part 14 dispatch would have done
      // with a durable, unexpired SENT offer.
      ...(status === 'REQUESTED' && {
        offers: {
          create: driverProfileIds.map((driverProfileId) => ({
            driverProfileId,
            status: 'SENT' as const,
            sentAt: new Date(),
            expiresAt: new Date(Date.now() + 120_000),
            deliveryStatus: 'DELIVERED' as const,
            deliveredAt: new Date(),
          })),
        },
      }),
      ...(status === 'SCHEDULED' && {
        scheduledAt: extra.scheduledAt ?? new Date(Date.now() + 3600_000),
      }),
    },
  });
  await recordPayment(ride.id);
  return ride;
};

const codes = async (
  userId: string,
  options: EligibilityOptions = STRICT,
): Promise<EligibilityReasonCode[]> =>
  (await EligibilityService.evaluateOne(prisma, userId, { ...STRICT, ...options })).reasons
    .map((r) => r.code)
    .sort();

const expectReasons = async (
  userId: string,
  expected: EligibilityReasonCode[],
  options?: EligibilityOptions,
): Promise<void> => assert.deepEqual(await codes(userId, options), [...expected].sort());

const rejection = async (promise: Promise<unknown>): Promise<unknown> => {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  throw new Error('expected the call to be rejected');
};

async function run(): Promise<void> {
  const server = http.createServer(createApp());
  await new Promise<void>((resolve) => server.listen(0, () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;

  const call = async (method: string, path: string, token: string, body?: unknown) => {
    const keys = await redis.keys('rl:*');
    if (keys.length > 0) await redis.del(...keys);
    const response = await fetch(`http://127.0.0.1:${port}/api/v1${path}`, {
      method,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: body ? JSON.stringify(body) : undefined,
    });
    return {
      status: response.status,
      body: (await response.json()) as {
        code?: string;
        data?: unknown;
        errorSources?: Array<{ path: string; message: string }>;
      },
    };
  };
  const login = async (email: string): Promise<string> => {
    const response = await fetch(`http://127.0.0.1:${port}/api/v1/auth/driver/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: PASSWORD }),
    });
    const json = (await response.json()) as { data: { tokens: { accessToken: string } } };
    assert.equal(response.status, 200, 'driver login');
    return json.data.tokens.accessToken;
  };

  // ------------------------------------------------------------------ 1-15: the rules
  await test('1. active driver with approved documents is eligible', async () => {
    const d = await makeDriver();
    const result = await EligibilityService.evaluateOne(prisma, d.userId, STRICT);
    assert.equal(result.eligible, true);
    assert.equal(result.qualified, true);
    assert.deepEqual(result.reasons, []);
  });

  await test('2. inactive driver account is not eligible', async () => {
    const d = await makeDriver({ userStatus: 'DEACTIVATED' });
    await expectReasons(d.userId, ['USER_NOT_ACTIVE']);
    const pending = await makeDriver({ userStatus: 'PENDING_VERIFICATION' });
    await expectReasons(pending.userId, ['USER_NOT_ACTIVE']);
  });

  await test('3. suspended / blocked driver is not eligible', async () => {
    const suspended = await makeDriver({ userStatus: 'SUSPENDED', kycStatus: 'SUSPENDED' });
    await expectReasons(suspended.userId, ['USER_SUSPENDED', 'DRIVER_SUSPENDED']);
    const blocked = await makeDriver({ documentStatus: 'TEMPORARILY_BLOCKED' });
    await expectReasons(blocked.userId, ['DRIVER_BLOCKED']);
  });

  await test('3b. unknown user, non-driver and missing profile are not eligible', async () => {
    const missing = await EligibilityService.evaluateOne(prisma, crypto.randomUUID(), STRICT);
    assert.deepEqual(
      missing.reasons.map((r) => r.code),
      ['USER_NOT_FOUND'],
    );
    const customer = await makeCustomer();
    await expectReasons(customer.userId, ['USER_NOT_DRIVER', 'DRIVER_PROFILE_MISSING']);
  });

  await test('4. missing KYC is not eligible (and KYC alone is not enough)', async () => {
    const d = await makeDriver({ kycStatus: 'NOT_SUBMITTED', withDocument: false });
    await expectReasons(d.userId, ['KYC_NOT_APPROVED', 'DRIVER_DOCUMENTS_MISSING']);

    // KYC approved + documents approved, but no operator/vehicle: still not eligible.
    const kycOnly = await makeDriver({ association: 'NONE', vehicle: 'NONE' });
    await expectReasons(kycOnly.userId, [
      'OPERATOR_ASSOCIATION_MISSING',
      'VEHICLE_ASSIGNMENT_MISSING',
    ]);
  });

  await test('5. pending or rejected driver documents are not eligible', async () => {
    const pending = await makeDriver({ documentStatus: 'PENDING' });
    await expectReasons(pending.userId, ['DRIVER_DOCUMENTS_PENDING']);
    const rejected = await makeDriver({ documentStatus: 'REJECTED' });
    await expectReasons(rejected.userId, ['DRIVER_DOCUMENTS_REJECTED']);
  });

  await test('6. expired driver documents are not eligible', async () => {
    const d = await makeDriver({ licenceExpiresAt: PAST });
    await expectReasons(d.userId, ['DRIVER_DOCUMENT_EXPIRED']);
  });

  await test('7. missing / pending / ended / suspended Operator association', async () => {
    await expectReasons((await makeDriver({ association: 'NONE' })).userId, [
      'OPERATOR_ASSOCIATION_MISSING',
    ]);
    await expectReasons((await makeDriver({ association: 'PENDING' })).userId, [
      'OPERATOR_ASSOCIATION_PENDING',
    ]);
    await expectReasons((await makeDriver({ association: 'TERMINATED' })).userId, [
      'OPERATOR_ASSOCIATION_TERMINATED',
    ]);
    await expectReasons((await makeDriver({ association: 'SUSPENDED' })).userId, [
      'OPERATOR_ASSOCIATION_SUSPENDED',
    ]);
  });

  await test('8. suspended Operator is not eligible', async () => {
    const d = await makeDriver({ operatorStatus: 'SUSPENDED' });
    await expectReasons(d.userId, ['OPERATOR_SUSPENDED']);
  });

  await test('9. Operator pending approval is not eligible', async () => {
    for (const status of [
      'DRAFT',
      'SUBMITTED',
      'UNDER_REVIEW',
      'REJECTED',
      'DEACTIVATED',
    ] as const) {
      const d = await makeDriver({ operatorStatus: status });
      await expectReasons(d.userId, ['OPERATOR_NOT_APPROVED']);
    }
  });

  await test('10. missing or not-yet-active vehicle assignment is not eligible', async () => {
    await expectReasons((await makeDriver({ vehicle: 'NONE' })).userId, [
      'VEHICLE_ASSIGNMENT_MISSING',
    ]);
    await expectReasons((await makeDriver({ vehicle: 'PENDING_ASSIGNMENT' })).userId, [
      'VEHICLE_ASSIGNMENT_NOT_ACTIVE',
    ]);
  });

  await test('11. unapproved or suspended vehicle is not eligible', async () => {
    for (const approval of ['PENDING_REVIEW', 'REJECTED'] as const) {
      await expectReasons((await makeDriver({ vehicleApproval: approval })).userId, [
        'VEHICLE_NOT_APPROVED',
      ]);
    }
    await expectReasons((await makeDriver({ vehicleApproval: 'SUSPENDED' })).userId, [
      'VEHICLE_SUSPENDED',
    ]);
  });

  await test('12. expired vehicle document is not eligible', async () => {
    const d = await makeDriver({ vehicleInsuranceExpiry: PAST });
    await expectReasons(d.userId, ['VEHICLE_DOCUMENT_EXPIRED']);
  });

  await test('13. vehicle that does not belong to the driver’s Operator is not eligible', async () => {
    const d = await makeDriver({ vehicleBelongsToOtherOperator: true });
    await expectReasons(d.userId, ['VEHICLE_OPERATOR_MISMATCH']);

    // An operator-less (e.g. self-registered or legacy) vehicle does not qualify either.
    await prisma.vehicle.update({ where: { id: d.vehicleId! }, data: { tvdeOperatorId: null } });
    await expectReasons(d.userId, ['VEHICLE_OPERATOR_MISMATCH']);
  });

  await test('14. vehicle type must match the requested ride type', async () => {
    const d = await makeDriver({ vehicleType: 'Sedan' });
    assert.equal((await EligibilityService.evaluateOne(prisma, d.userId, STRICT)).eligible, true);
    const mismatch = await EligibilityService.evaluateOne(prisma, d.userId, {
      ...STRICT,
      vehicleType: 'SUV',
    });
    assert.deepEqual(
      mismatch.reasons.map((r) => r.code),
      ['VEHICLE_TYPE_MISMATCH'],
    );
    assert.equal(mismatch.qualified, true, 'a type mismatch is about the request, not the driver');
    assert.equal(
      (await EligibilityService.evaluateOne(prisma, d.userId, { ...STRICT, vehicleType: 'Sedan' }))
        .eligible,
      true,
    );
  });

  await test('15. driver with an active ride is not eligible for a new one', async () => {
    const d = await makeDriver();
    const c = await makeCustomer();
    await makeRide(c.profileId, 'IN_PROGRESS', { driverProfileId: d.profileId });
    const result = await EligibilityService.evaluateOne(prisma, d.userId, STRICT);
    assert.deepEqual(
      result.reasons.map((r) => r.code),
      ['DRIVER_HAS_ACTIVE_RIDE'],
    );
    assert.equal(result.qualified, true, 'being busy is not a loss of eligibility');
    const ignoring = await EligibilityService.evaluateOne(prisma, d.userId, {
      ...STRICT,
      ignoreActiveRide: true,
    });
    assert.equal(ignoring.eligible, true);
  });

  await test('15b. the explicit bypass policy skips only the Operator rules', async () => {
    const d = await makeDriver({ association: 'NONE' });
    const lenient = await EligibilityService.evaluateOne(prisma, d.userId, {
      policy: { requireApprovedOperator: false },
    });
    assert.equal(lenient.eligible, true);
    const noDocs = await makeDriver({ association: 'NONE', documentStatus: 'PENDING' });
    assert.deepEqual(
      (
        await EligibilityService.evaluateOne(prisma, noDocs.userId, {
          policy: { requireApprovedOperator: false },
        })
      ).reasons.map((r) => r.code),
      ['DRIVER_DOCUMENTS_PENDING'],
    );
  });

  // ------------------------------------------------------------------ 16: availability bypass
  await test('16. an ineligible driver cannot switch themselves online', async () => {
    const d = await makeDriver({ available: false, vehicleApproval: 'PENDING_REVIEW' });
    const token = await login(d.email);

    const refused = await call('PATCH', '/profile/me', token, { isAvailable: true });
    assert.equal(refused.status, 403, JSON.stringify(refused.body));
    assert.equal(refused.body.code, 'DRIVER_NOT_ELIGIBLE');
    assert.ok(refused.body.errorSources?.some((s) => s.path === 'VEHICLE_NOT_APPROVED'));
    assert.equal(
      (await prisma.driverProfile.findUniqueOrThrow({ where: { id: d.profileId } })).isAvailable,
      false,
      'the flag was not written',
    );

    // The rest of the profile update is not applied either when the request is refused.
    await prisma.vehicle.update({
      where: { id: d.vehicleId! },
      data: { approvalStatus: 'APPROVED' },
    });
    const allowed = await call('PATCH', '/profile/me', token, { isAvailable: true });
    assert.equal(allowed.status, 200, JSON.stringify(allowed.body));
    assert.equal(
      (await prisma.driverProfile.findUniqueOrThrow({ where: { id: d.profileId } })).isAvailable,
      true,
    );
  });

  await test('16b. a driver on a ride cannot go online; going offline cancels nothing', async () => {
    const d = await makeDriver({ available: false });
    const c = await makeCustomer();
    const ride = await makeRide(c.profileId, 'ACCEPTED', { driverProfileId: d.profileId });
    const token = await login(d.email);

    const online = await call('PATCH', '/profile/me', token, { isAvailable: true });
    assert.equal(online.status, 403);
    assert.ok(online.body.errorSources?.some((s) => s.path === 'DRIVER_HAS_ACTIVE_RIDE'));

    const offline = await call('PATCH', '/profile/me', token, { isAvailable: false });
    assert.equal(offline.status, 200);
    assert.equal(
      (await prisma.ride.findUniqueOrThrow({ where: { id: ride.id } })).status,
      'ACCEPTED',
      'going offline must not touch the ride',
    );
  });

  await test('16c. GET /drivers/me/eligibility reports reasons to the driver', async () => {
    const d = await makeDriver({ vehicle: 'NONE' });
    const token = await login(d.email);
    const response = await call('GET', '/drivers/me/eligibility', token);
    assert.equal(response.status, 200);
    const data = response.body.data as {
      eligible: boolean;
      reasons: Array<{ code: string; message: string }>;
    };
    assert.equal(data.eligible, false);
    assert.ok(data.reasons.some((r) => r.code === 'VEHICLE_ASSIGNMENT_MISSING'));
  });

  // ------------------------------------------------------------------ 17: concurrency
  // The library functions run under the app's own mode (development => lenient operator rule);
  // these drivers are fully eligible in both modes.
  await test('17a. two drivers accepting the same ride concurrently: exactly one wins', async () => {
    const c = await makeCustomer();
    const drivers = await Promise.all([makeDriver(), makeDriver(), makeDriver(), makeDriver()]);
    const ride = await makeRide(c.profileId, 'REQUESTED');
    const outcomes = await Promise.allSettled(
      drivers.map((d) => RideService.acceptRide(d.userId, ride.id)),
    );
    assert.equal(outcomes.filter((o) => o.status === 'fulfilled').length, 1);
    const winner = await prisma.ride.findUniqueOrThrow({ where: { id: ride.id } });
    assert.equal(winner.status, 'DRIVER_ASSIGNED');
    const winners = drivers.filter((d) => d.profileId === winner.driverProfileId);
    assert.equal(winners.length, 1);
    // every loser is still online and free: their failed attempt rolled back
    for (const loser of drivers.filter((d) => d !== winners[0])) {
      const p = await prisma.driverProfile.findUniqueOrThrow({ where: { id: loser.profileId } });
      assert.equal(p.isAvailable, true);
    }
  });

  await test('17b. one driver accepting two rides concurrently: exactly one is accepted', async () => {
    const d = await makeDriver();
    const customers = await Promise.all([makeCustomer(), makeCustomer(), makeCustomer()]);
    const rides = await Promise.all(customers.map((c) => makeRide(c.profileId, 'REQUESTED')));
    const outcomes = await Promise.allSettled(
      rides.map((r) => RideService.acceptRide(d.userId, r.id)),
    );
    assert.equal(outcomes.filter((o) => o.status === 'fulfilled').length, 1);
    const active = await prisma.ride.count({
      where: {
        driverProfileId: d.profileId,
        status: {
          in: ['DRIVER_ASSIGNED', 'DRIVER_ARRIVING', 'DRIVER_ARRIVED', 'IN_PROGRESS', 'ACCEPTED'],
        },
      },
    });
    assert.equal(active, 1);
  });

  await test('17c. a second ride is refused even if the online flag is forced back on', async () => {
    const d = await makeDriver();
    const [c1, c2] = await Promise.all([makeCustomer(), makeCustomer()]);
    const first = await makeRide(c1.profileId, 'REQUESTED');
    const second = await makeRide(c2.profileId, 'REQUESTED');
    await RideService.acceptRide(d.userId, first.id);

    // someone (a bug, an admin script, a stale client) flips the flag back on
    await prisma.driverProfile.update({ where: { id: d.profileId }, data: { isAvailable: true } });
    const err = await rejection(RideService.acceptRide(d.userId, second.id));
    assert.ok(err instanceof DriverNotEligibleError, 'eligibility sees the active ride');
    assert.ok(err.result.reasons.some((r) => r.code === 'DRIVER_HAS_ACTIVE_RIDE'));
    assert.equal(
      (await prisma.ride.findUniqueOrThrow({ where: { id: second.id } })).status,
      'REQUESTED',
    );
  });

  await test('17d. the database itself refuses a second active ride per driver / customer', async () => {
    const d = await makeDriver();
    const [c1, c2] = await Promise.all([makeCustomer(), makeCustomer()]);
    await makeRide(c1.profileId, 'ACCEPTED', { driverProfileId: d.profileId });
    const other = await makeRide(c2.profileId, 'REQUESTED');
    // bypass every service check: straight SQL-level update
    const refused = await rejection(
      prisma.ride.update({
        where: { id: other.id },
        data: { status: 'ACCEPTED', driverProfileId: d.profileId },
      }),
    );
    assert.equal((refused as { code?: string }).code, 'P2002');

    const dup = await rejection(makeRide(c1.profileId, 'REQUESTED'));
    assert.equal((dup as { code?: string }).code, 'P2002', 'one open ride per customer');
    // but any number of SCHEDULED / finished rides is fine
    await makeRide(c1.profileId, 'SCHEDULED');
    await makeRide(c1.profileId, 'SCHEDULED');
    await makeRide(c1.profileId, 'COMPLETED', { driverProfileId: d.profileId });
  });

  await test('17e. concurrent ride requests by one customer: exactly one is created', async () => {
    const c = await makeCustomer();
    const route = {
      pickupLat: PICKUP.lat,
      pickupLng: PICKUP.lng,
      dropoffLat: DROPOFF.lat,
      dropoffLng: DROPOFF.lng,
    };
    const [quote] = await RideService.estimateFare(c.userId, {
      ...route,
      vehicleType: 'Hatchback',
    });
    const request = () =>
      RideService.requestRide(c.userId, {
        ...route,
        pickupAddress: 'A',
        dropoffAddress: 'B',
        vehicleType: 'Hatchback',
        passengerCount: 1,
        estimatedFare: quote.grandTotal,
      });
    const outcomes = await Promise.allSettled([request(), request(), request()]);
    assert.equal(outcomes.filter((o) => o.status === 'fulfilled').length, 1);
    assert.equal(
      await prisma.ride.count({
        where: { customerId: c.profileId, status: { in: ['REQUESTED', 'SEARCHING'] } },
      }),
      1,
    );
    for (const o of outcomes) {
      if (o.status === 'rejected') {
        assert.equal((o.reason as { statusCode?: number }).statusCode, 409);
      }
    }
  });

  await test('17f. ineligible driver cannot accept a ride (403 with reasons)', async () => {
    const d = await makeDriver({ vehicleApproval: 'PENDING_REVIEW' });
    const c = await makeCustomer();
    const ride = await makeRide(c.profileId, 'REQUESTED');
    const err = await rejection(RideService.acceptRide(d.userId, ride.id));
    assert.ok(err instanceof DriverNotEligibleError);
    assert.equal(err.statusCode, 403);
    assert.equal(
      (await prisma.ride.findUniqueOrThrow({ where: { id: ride.id } })).status,
      'REQUESTED',
    );

    // vehicle type of the ride must match too
    const sedanDriver = await makeDriver({ vehicleType: 'Sedan' });
    const suvRide = await makeRide((await makeCustomer()).profileId, 'REQUESTED', {
      vehicleType: 'SUV',
    });
    const typeErr = await rejection(RideService.acceptRide(sedanDriver.userId, suvRide.id));
    assert.ok(typeErr instanceof DriverNotEligibleError);
    assert.ok(typeErr.result.reasons.some((r) => r.code === 'VEHICLE_TYPE_MISMATCH'));
  });

  // ------------------------------------------------------------------ 18: scheduled worker
  await test('18a. duplicate scheduled-ride jobs dispatch once', async () => {
    const c = await makeCustomer();
    const ride = await makeRide(c.profileId, 'SCHEDULED');
    const job = { data: { rideId: ride.id }, attemptsMade: 0 };
    const outcomes = await Promise.all([
      processScheduledRide(job),
      processScheduledRide(job),
      processScheduledRide(job),
    ]);
    assert.equal(outcomes.filter((o) => o === 'DISPATCHED').length, 1);
    assert.equal(outcomes.filter((o) => o === 'SKIPPED_NOT_SCHEDULED').length, 2);
    assert.equal(
      (await prisma.ride.findUniqueOrThrow({ where: { id: ride.id } })).status,
      'SEARCHING',
    );
    assert.ok(
      await prisma.rideStatusHistory.findFirst({
        where: { rideId: ride.id, action: 'START_SEARCH' },
      }),
    );
  });

  await test('18b. a job can never reset an ACCEPTED / IN_PROGRESS ride to REQUESTED', async () => {
    for (const status of [
      'ACCEPTED',
      'DRIVER_ARRIVED',
      'IN_PROGRESS',
      'COMPLETED',
      'CANCELLED',
    ] as const) {
      const c = await makeCustomer();
      // one active ride per driver (the database enforces it), so each ride gets its own driver
      const owner = (await makeDriver()).profileId;
      const ride = await makeRide(c.profileId, status, { driverProfileId: owner });
      const before = await prisma.ride.findUniqueOrThrow({ where: { id: ride.id } });
      for (const attemptsMade of [0, 1, 2]) {
        const outcome = await processScheduledRide({ data: { rideId: ride.id }, attemptsMade });
        assert.equal(outcome, 'SKIPPED_NOT_SCHEDULED', `${status} attempt ${attemptsMade}`);
      }
      const after = await prisma.ride.findUniqueOrThrow({ where: { id: ride.id } });
      assert.equal(after.status, status);
      assert.equal(after.driverProfileId, before.driverProfileId);
      assert.equal(after.requestedAt.getTime(), before.requestedAt.getTime());
    }
  });

  await test('18c. a retry after a failed attempt re-dispatches only a driverless REQUESTED ride', async () => {
    const c = await makeCustomer();
    const ride = await makeRide(c.profileId, 'REQUESTED');
    assert.equal(
      await processScheduledRide({ data: { rideId: ride.id }, attemptsMade: 0 }),
      'SKIPPED_NOT_SCHEDULED',
      'a duplicate first run does nothing',
    );
    assert.equal(
      await processScheduledRide({ data: { rideId: ride.id }, attemptsMade: 1 }),
      'REDISPATCHED',
    );
    assert.equal(
      (await prisma.ride.findUniqueOrThrow({ where: { id: ride.id } })).status,
      'SEARCHING',
    );
  });

  await test('18e. a missing ride is skipped', async () => {
    assert.equal(
      await processScheduledRide({ data: { rideId: crypto.randomUUID() }, attemptsMade: 0 }),
      'SKIPPED_NOT_FOUND',
    );
  });

  // ------------------------------------------------------------------ discovery
  await test('discovery: Redis proposes, the database decides', async () => {
    const good = await makeDriver();
    const noVehicle = await makeDriver({ vehicle: 'NONE' });
    const offline = await makeDriver({ available: false });
    const suv = await makeDriver({ vehicleType: 'SUV' });
    const busy = await makeDriver();
    await makeRide((await makeCustomer()).profileId, 'ACCEPTED', {
      driverProfileId: busy.profileId,
    });
    const stale = [good, noVehicle, offline, suv, busy];
    for (const d of stale)
      await LocationService.updateDriverLocation(asDriverId(d.profileId), PICKUP.lng, PICKUP.lat);
    // `busy` and `noVehicle` still say "online" in the database: Redis + flag are not proof.
    await prisma.driverProfile.updateMany({
      where: { id: { in: [busy.profileId, noVehicle.profileId] } },
      data: { isAvailable: true },
    });

    const nearby = await LocationService.findNearbyDrivers(PICKUP.lng, PICKUP.lat, 5);
    for (const d of stale)
      assert.ok(nearby.includes(asDriverId(d.profileId)), 'Redis lists everyone');

    const hatch = await EligibilityService.filterEligible(
      stale.map((d) => d.userId),
      'DISPATCH_DISCOVERY',
      { ...STRICT, vehicleType: 'Hatchback' },
    );
    assert.deepEqual(hatch.sort(), [good.userId].sort());

    const suvOnly = await EligibilityService.filterEligible(
      stale.map((d) => d.userId),
      'DISPATCH_DISCOVERY',
      { ...STRICT, vehicleType: 'SUV' },
    );
    assert.deepEqual(suvOnly.sort(), [suv.userId].sort());

    const searched = await RideService.findNearbyDrivers({
      pickupLat: PICKUP.lat,
      pickupLng: PICKUP.lng,
    });
    const searchedIds = searched.map((s) => s.userId);
    assert.ok(!searchedIds.includes(noVehicle.userId));
    assert.ok(!searchedIds.includes(busy.userId));
    assert.ok(!searchedIds.includes(offline.userId));
  });

  // ------------------------------------------------------------------ 19, 20: changes over time
  await test('19. eligibility revoked after the driver went online: no dispatch, no accept, offline, history', async () => {
    const d = await makeDriver();
    const c = await makeCustomer();
    const ride = await makeRide(c.profileId, 'REQUESTED');
    await LocationService.updateDriverLocation(asDriverId(d.profileId), PICKUP.lng, PICKUP.lat);

    assert.deepEqual(
      await EligibilityService.filterEligible([d.userId], 'DISPATCH_DISCOVERY', STRICT),
      [d.userId],
    );

    // revocation: the Operator is suspended while the driver is still "online"
    await prisma.tvdeOperator.update({
      where: { id: d.operatorId },
      data: { status: 'SUSPENDED' },
    });

    assert.deepEqual(
      await EligibilityService.filterEligible([d.userId], 'DISPATCH_DISCOVERY', STRICT),
      [],
      'no longer offered rides although Redis and the online flag still say yes',
    );
    assert.equal(
      (await prisma.driverProfile.findUniqueOrThrow({ where: { id: d.profileId } })).isAvailable,
      false,
      'switched offline',
    );
    // and accepting is refused by the same rule (strict policy forced via the app config check
    // below is covered by 17f; here the direct service call)
    await assert.rejects(
      EligibilityService.assertEligible(prisma, d.userId, STRICT),
      DriverNotEligibleError,
    );
    assert.equal(
      (await prisma.ride.findUniqueOrThrow({ where: { id: ride.id } })).status,
      'REQUESTED',
    );

    const history = await prisma.driverEligibilityHistory.findMany({
      where: { driverProfileId: d.profileId },
      orderBy: { createdAt: 'asc' },
    });
    assert.deepEqual(
      history.map((h) => [h.previousEligible, h.eligible, h.reasonCodes, h.trigger]),
      [
        [null, true, [], 'DISPATCH_DISCOVERY'],
        [true, false, ['OPERATOR_SUSPENDED'], 'DISPATCH_DISCOVERY'],
      ],
    );

    // repeating the same outcome writes nothing new, and no document content is ever stored
    await EligibilityService.filterEligible([d.userId], 'DISPATCH_DISCOVERY', STRICT);
    await EligibilityService.filterEligible([d.userId], 'SCHEDULED_DISPATCH', STRICT);
    assert.equal(
      await prisma.driverEligibilityHistory.count({ where: { driverProfileId: d.profileId } }),
      2,
    );
    assert.ok(!JSON.stringify(history).includes('http'), 'history holds codes, not file URLs');

    // reinstated => a third row, going back to eligible
    await prisma.tvdeOperator.update({ where: { id: d.operatorId }, data: { status: 'APPROVED' } });
    await EligibilityService.filterEligible([d.userId], 'DISPATCH_DISCOVERY', STRICT);
    const reinstated = await prisma.driverEligibilityHistory.findFirstOrThrow({
      where: { driverProfileId: d.profileId },
      orderBy: { createdAt: 'desc' },
    });
    assert.deepEqual([reinstated.previousEligible, reinstated.eligible], [false, true]);
    // the driver has to switch themselves back online; nothing does it for them
    assert.equal(
      (await prisma.driverProfile.findUniqueOrThrow({ where: { id: d.profileId } })).isAvailable,
      false,
    );
  });

  await test('19b. accepting is refused after the Operator is suspended (strict config)', async () => {
    if (!config.dispatch.requireApprovedOperator) {
      console.log(
        '   (skipped: LOCAL_TEST_BYPASS_OPERATOR_RULES is on for this run, so Operator rules are off)',
      );
      return;
    }
    const d = await makeDriver();
    const ride = await makeRide((await makeCustomer()).profileId, 'REQUESTED');
    await prisma.tvdeOperator.update({
      where: { id: d.operatorId },
      data: { status: 'SUSPENDED' },
    });
    const err = await rejection(RideService.acceptRide(d.userId, ride.id));
    assert.ok(err instanceof DriverNotEligibleError);
    assert.ok(err.result.reasons.some((r) => r.code === 'OPERATOR_SUSPENDED'));
    assert.equal(
      (await prisma.driverProfile.findUniqueOrThrow({ where: { id: d.profileId } })).isAvailable,
      false,
      'the denied driver is taken offline',
    );
    // the HTTP availability switch applies the same rule
    const token = await login(d.email);
    const online = await call('PATCH', '/profile/me', token, { isAvailable: true });
    assert.equal(online.status, 403);
    assert.ok(online.body.errorSources?.some((e) => e.path === 'OPERATOR_SUSPENDED'));
  });

  await test('20. a ride in progress is not cancelled when eligibility is revoked; the driver stays offline afterwards', async () => {
    const d = await makeDriver();
    const c = await makeCustomer();
    const ride = await makeRide(c.profileId, 'REQUESTED');
    await RideService.acceptRide(d.userId, ride.id);
    assert.equal(
      (await prisma.driverProfile.findUniqueOrThrow({ where: { id: d.profileId } })).isAvailable,
      false,
    );

    // Started before the revocation: a suspended Driver may finish a ride, never start one
    // (ADR-005, Part 4 addendum §4A.5).
    for (const status of ['DRIVER_ARRIVED', 'IN_PROGRESS'] as const) {
      const { ride: updated } = await RideService.updateRideStatus(d.userId, ride.id, { status });
      assert.equal(updated.status, status);
    }

    // revoke everything that can be revoked
    await prisma.driverProfile.update({
      where: { id: d.profileId },
      data: { kycStatus: 'SUSPENDED' },
    });
    await prisma.user.update({ where: { id: d.userId }, data: { status: 'SUSPENDED' } });
    await prisma.vehicle.update({
      where: { id: d.vehicleId! },
      data: { approvalStatus: 'SUSPENDED' },
    });
    assert.equal(
      (await prisma.ride.findUniqueOrThrow({ where: { id: ride.id } })).status,
      'IN_PROGRESS',
      'nothing cancelled it',
    );

    // the driver can still run the ride to the end
    const done = await RideService.updateRideStatus(d.userId, ride.id, {
      status: 'COMPLETED',
      actualDistanceKm: 3,
      actualDurationMinutes: 9,
    });
    assert.equal(done.ride.status, 'COMPLETED');

    // ... but is not put back online, because they are no longer eligible
    assert.equal(
      (await prisma.driverProfile.findUniqueOrThrow({ where: { id: d.profileId } })).isAvailable,
      false,
    );
    const last = await prisma.driverEligibilityHistory.findFirstOrThrow({
      where: { driverProfileId: d.profileId },
      orderBy: { createdAt: 'desc' },
    });
    assert.equal(last.eligible, false);
    assert.equal(last.trigger, 'RIDE_CLOSED');
  });

  await test('20b. an eligible driver is put back online after the ride', async () => {
    const d = await makeDriver();
    const c = await makeCustomer();
    const ride = await makeRide(c.profileId, 'REQUESTED');
    await RideService.acceptRide(d.userId, ride.id);
    await RideService.cancelRide(c.userId, ride.id, { reason: 'changed my mind' });
    assert.equal(
      (await prisma.driverProfile.findUniqueOrThrow({ where: { id: d.profileId } })).isAvailable,
      true,
    );
  });

  // ================================================================== Sprint 2.1
  const completeRide = async (driverUserId: string, rideId: string): Promise<void> => {
    for (const status of ['DRIVER_ARRIVED', 'IN_PROGRESS'] as const) {
      await RideService.updateRideStatus(driverUserId, rideId, { status });
    }
    await RideService.updateRideStatus(driverUserId, rideId, {
      status: 'COMPLETED',
      actualDistanceKm: 3,
      actualDurationMinutes: 9,
    });
  };
  const isOnline = async (profileId: string): Promise<boolean> =>
    (await prisma.driverProfile.findUniqueOrThrow({ where: { id: profileId } })).isAvailable;

  // ------------------------------------------------------------------ Task 1: offline preference
  await test('21a. a driver who goes offline mid-ride stays offline after completion', async () => {
    const d = await makeDriver();
    const c = await makeCustomer();
    const ride = await makeRide(c.profileId, 'REQUESTED');
    await RideService.acceptRide(d.userId, ride.id);
    const token = await login(d.email);

    const offline = await call('PATCH', '/profile/me', token, { isAvailable: false });
    assert.equal(offline.status, 200);
    assert.equal(
      (await prisma.ride.findUniqueOrThrow({ where: { id: ride.id } })).status,
      'DRIVER_ASSIGNED',
    );

    await completeRide(d.userId, ride.id);
    assert.equal(await isOnline(d.profileId), false, 'manual offline preference kept');
    assert.equal(
      (await prisma.driverProfile.findUniqueOrThrow({ where: { id: d.profileId } }))
        .resumeOnlineAfterRide,
      false,
    );

    // going online again is an explicit request and goes through eligibility
    const online = await call('PATCH', '/profile/me', token, { isAvailable: true });
    assert.equal(online.status, 200);
    assert.equal(await isOnline(d.profileId), true);
  });

  await test('21b. the same holds when the ride is cancelled (by customer, by driver, by admin)', async () => {
    for (const cancel of ['customer', 'driver', 'admin'] as const) {
      const d = await makeDriver();
      const c = await makeCustomer();
      const ride = await makeRide(c.profileId, 'REQUESTED');
      await RideService.acceptRide(d.userId, ride.id);
      await EligibilityService.setAvailability(d.userId, false); // the driver's own choice
      if (cancel === 'customer') {
        await RideService.cancelRide(c.userId, ride.id, { reason: 'test' });
      } else if (cancel === 'driver') {
        await RideService.cancelRide(d.userId, ride.id, { reason: 'test' });
      } else {
        await RideService.cancelRideByAdmin(
          ride.id,
          { reason: 'test cancellation' },
          { id: c.userId, role: 'ADMIN' },
        );
      }
      assert.equal(await isOnline(d.profileId), false, `cancelled by ${cancel}`);
    }
  });

  await test('21c. a driver who stayed online is put back online after the ride (if eligible)', async () => {
    const d = await makeDriver();
    const c = await makeCustomer();
    const ride = await makeRide(c.profileId, 'REQUESTED');
    await RideService.acceptRide(d.userId, ride.id);
    assert.equal(await isOnline(d.profileId), false, 'busy while on the ride');
    await completeRide(d.userId, ride.id);
    assert.equal(await isOnline(d.profileId), true);
  });

  await test('21d. a driver who was offline before the ride is not switched on by it', async () => {
    const d = await makeDriver({ available: false });
    const c = await makeCustomer();
    const ride = await makeRide(c.profileId, 'ACCEPTED', { driverProfileId: d.profileId });
    await completeRide(d.userId, ride.id);
    assert.equal(await isOnline(d.profileId), false);
  });

  await test('21e. eligibility lost during the ride cancels the resume; regaining it does not switch them on', async () => {
    const d = await makeDriver();
    const ride = await makeRide((await makeCustomer()).profileId, 'REQUESTED');
    await RideService.acceptRide(d.userId, ride.id);
    // Lost once the ride is under way: before the start it would be released instead (§6.5).
    await RideService.updateRideStatus(d.userId, ride.id, { status: 'DRIVER_ARRIVED' });
    await RideService.updateRideStatus(d.userId, ride.id, { status: 'IN_PROGRESS' });
    await prisma.vehicle.update({
      where: { id: d.vehicleId! },
      data: { approvalStatus: 'SUSPENDED' },
    });
    await RideService.updateRideStatus(d.userId, ride.id, {
      status: 'COMPLETED',
      actualDistanceKm: 3,
      actualDurationMinutes: 9,
    });
    assert.equal(await isOnline(d.profileId), false);
    await prisma.vehicle.update({
      where: { id: d.vehicleId! },
      data: { approvalStatus: 'APPROVED' },
    });
    assert.equal(await isOnline(d.profileId), false, 'nothing switches them on by itself');
    await EligibilityService.setAvailability(d.userId, true);
    assert.equal(await isOnline(d.profileId), true, 'only their own request does');
  });

  // ------------------------------------------------------------------ Task 3: Operator licence
  await test('22. Operator licence expiry: valid, expired, renewed, missing', async () => {
    const valid = await makeDriver({ operatorLicenceExpiresAt: FUTURE });
    const validResult = await EligibilityService.evaluateOne(prisma, valid.userId, STRICT);
    assert.equal(validResult.eligible, true);
    assert.deepEqual(validResult.warnings, []);

    const d = await makeDriver({ operatorLicenceExpiresAt: PAST });
    await expectReasons(d.userId, ['OPERATOR_LICENCE_EXPIRED']);
    assert.equal(
      (await EligibilityService.evaluateOne(prisma, d.userId, STRICT)).qualified,
      false,
      'a lost licence is a loss of standing eligibility',
    );

    // renewal: the Operator's date moves forward and the next evaluation says yes again
    await prisma.tvdeOperator.update({
      where: { id: d.operatorId },
      data: { licenceExpiresAt: FUTURE },
    });
    await expectReasons(d.userId, []);

    // the instant of expiry counts as expired
    const now = new Date();
    await prisma.tvdeOperator.update({
      where: { id: d.operatorId },
      data: { licenceExpiresAt: now },
    });
    assert.deepEqual(
      (await EligibilityService.evaluateOne(prisma, d.userId, { ...STRICT, now })).reasons.map(
        (r) => r.code,
      ),
      ['OPERATOR_LICENCE_EXPIRED'],
    );

    // no date on file: not blocking by default, but never silent
    const missing = await makeDriver({ operatorLicenceExpiresAt: null });
    const missingResult = await EligibilityService.evaluateOne(prisma, missing.userId, STRICT);
    assert.equal(missingResult.eligible, true);
    assert.deepEqual(
      missingResult.warnings.map((w) => w.code),
      ['OPERATOR_LICENCE_EXPIRY_MISSING'],
    );
    const required = await EligibilityService.evaluateOne(prisma, missing.userId, {
      policy: { requireApprovedOperator: true, requireOperatorLicenceExpiry: true },
    });
    assert.deepEqual(
      required.reasons.map((r) => r.code),
      ['OPERATOR_LICENCE_EXPIRY_MISSING'],
    );
  });

  await test('22b. an expired Operator licence does not cancel a ride in progress; it blocks the next one', async () => {
    if (!config.dispatch.requireApprovedOperator) {
      console.log(
        '   (skipped: LOCAL_TEST_BYPASS_OPERATOR_RULES is on, so Operator rules are off)',
      );
      return;
    }
    const d = await makeDriver({ operatorLicenceExpiresAt: FUTURE });
    const ride = await makeRide((await makeCustomer()).profileId, 'REQUESTED');
    await RideService.acceptRide(d.userId, ride.id);
    await RideService.updateRideStatus(d.userId, ride.id, { status: 'DRIVER_ARRIVED' });
    await RideService.updateRideStatus(d.userId, ride.id, { status: 'IN_PROGRESS' });
    await prisma.tvdeOperator.update({
      where: { id: d.operatorId },
      data: { licenceExpiresAt: PAST },
    });

    assert.equal(
      (await prisma.ride.findUniqueOrThrow({ where: { id: ride.id } })).status,
      'IN_PROGRESS',
    );
    await RideService.updateRideStatus(d.userId, ride.id, {
      status: 'COMPLETED',
      actualDistanceKm: 3,
      actualDurationMinutes: 9,
    });
    assert.equal(
      (await prisma.ride.findUniqueOrThrow({ where: { id: ride.id } })).status,
      'COMPLETED',
    );
    assert.equal(await isOnline(d.profileId), false, 'not put back online without a licence');

    await assert.rejects(
      EligibilityService.setAvailability(d.userId, true),
      DriverNotEligibleError,
    );
    const next = await EligibilityService.evaluateOne(prisma, d.userId, STRICT);
    assert.deepEqual(
      next.reasons.map((r) => r.code),
      ['OPERATOR_LICENCE_EXPIRED'],
    );
  });

  // ------------------------------------------------------------------ Task 4: document expiry
  await test('23. document expiry policy: mandatory vs optional vs unresolved', async () => {
    assert.equal(DOCUMENT_EXPIRY_POLICY.driver.drivingLicence, 'MANDATORY');
    assert.equal(DOCUMENT_EXPIRY_POLICY.driver.selfie, 'NOT_APPLICABLE');
    assert.equal(DOCUMENT_EXPIRY_POLICY.vehicle.insurance, 'UNRESOLVED');

    // mandatory: a driving licence with no expiry date anywhere does not silently pass
    const noDate = await makeDriver({ licenceExpiresAt: null });
    await expectReasons(noDate.userId, ['DRIVER_DOCUMENT_EXPIRY_MISSING']);

    // either source of the date is enough (document row or profile)
    await prisma.driverProfile.update({
      where: { id: noDate.profileId },
      data: { licenseExpiresAt: FUTURE },
    });
    await expectReasons(noDate.userId, []);

    // optional: a national ID without a date is fine, with a past date it is expired
    const id = await makeDriver();
    assert.equal(
      (await prisma.driverDocument.findUniqueOrThrow({ where: { driverProfileId: id.profileId } }))
        .nationalIdExpiresAt,
      null,
    );
    await expectReasons(id.userId, []);
    await prisma.driverDocument.update({
      where: { driverProfileId: id.profileId },
      data: { nationalIdExpiresAt: PAST },
    });
    await expectReasons(id.userId, ['DRIVER_DOCUMENT_EXPIRED']);
  });

  await test('23b. vehicle document on file without an expiry: warning by default, reason when required', async () => {
    const d = await makeDriver({ vehicleInsuranceExpiry: null, operatorLicenceExpiresAt: FUTURE });
    const lenient = await EligibilityService.evaluateOne(prisma, d.userId, STRICT);
    assert.equal(lenient.eligible, true);
    assert.deepEqual(
      lenient.warnings.map((w) => w.code),
      ['VEHICLE_DOCUMENT_EXPIRY_MISSING'],
    );
    const strictDocs = await EligibilityService.evaluateOne(prisma, d.userId, {
      policy: { requireApprovedOperator: true, requireVehicleDocumentExpiry: true },
    });
    assert.deepEqual(
      strictDocs.reasons.map((r) => r.code),
      ['VEHICLE_DOCUMENT_EXPIRY_MISSING'],
    );
    assert.equal(strictDocs.qualified, false);

    // no document at all is a different gap (VEHICLE_DOCUMENT_MISSING, when documents are required)
    await prisma.vehicle.update({
      where: { id: d.vehicleId! },
      data: { insuranceDocumentUrl: null, insuranceExpiryDate: null },
    });
    assert.deepEqual((await EligibilityService.evaluateOne(prisma, d.userId, STRICT)).warnings, []);
    const docsRequired = await EligibilityService.evaluateOne(prisma, d.userId, {
      policy: { requireApprovedOperator: true, requireVehicleDocuments: true },
    });
    assert.deepEqual(
      docsRequired.reasons.map((r) => r.code),
      ['VEHICLE_DOCUMENT_MISSING'],
    );
  });

  // ------------------------------------------------------------------ Task 5: scheduled retry
  const minutes = (n: number): number => n * 60_000;
  const graceMs = config.scheduledRides.dispatchGraceMs;
  const retryMs = config.scheduledRides.busyRetryDelayMs;
  const retryJobs = async (rideId: string) =>
    (await rideQueue.getJobs(['delayed', 'waiting'])).filter((j) => j.data.rideId === rideId);
  const clearJobs = async (rideId: string): Promise<void> => {
    for (const job of await retryJobs(rideId)) await job.remove();
  };
  const fakeDeps = (at: Date) => {
    const calls: Array<{ rideId: string; busyRetry: number; delayMs: number }> = [];
    const deps: ScheduledRideDeps = {
      now: () => at,
      scheduleBusyRetry: async (rideId, busyRetry, delayMs) => {
        calls.push({ rideId, busyRetry, delayMs });
      },
    };
    return { deps, calls };
  };
  const busyCustomerWithScheduledRide = async (scheduledAt: Date) => {
    const c = await makeCustomer();
    const open = await makeRide(c.profileId, 'REQUESTED');
    const scheduled = await makeRide(c.profileId, 'SCHEDULED', { scheduledAt });
    return { c, open, scheduled };
  };

  await test('24a. busy customer: the ride stays SCHEDULED and the next attempt is queued once', async () => {
    const { c, open, scheduled } = await busyCustomerWithScheduledRide(
      new Date(Date.now() + minutes(25)),
    );
    const job = { data: { rideId: scheduled.id }, attemptsMade: 0 };

    assert.equal(await processScheduledRide(job), 'RETRY_SCHEDULED');
    assert.equal(
      (await prisma.ride.findUniqueOrThrow({ where: { id: scheduled.id } })).status,
      'SCHEDULED',
    );
    // the same job delivered again (stall recovery, duplicate) must not queue a second retry
    assert.equal(await processScheduledRide(job), 'RETRY_SCHEDULED');
    const queued = await retryJobs(scheduled.id);
    assert.equal(queued.length, 1);
    assert.equal(queued[0].data.busyRetry, 1);
    assert.equal(queued[0].opts.delay, retryMs);

    // the customer's other ride ends; the queued retry then dispatches, exactly once
    await prisma.ride.update({ where: { id: open.id }, data: { status: 'CANCELLED' } });
    const retry = { data: queued[0].data, attemptsMade: 0 };
    const outcomes = await Promise.all([processScheduledRide(retry), processScheduledRide(retry)]);
    assert.deepEqual([...outcomes].sort(), ['DISPATCHED', 'SKIPPED_NOT_SCHEDULED']);
    assert.equal(
      (await prisma.ride.findUniqueOrThrow({ where: { id: scheduled.id } })).status,
      'SEARCHING',
    );
    void c;
    await clearJobs(scheduled.id);
  });

  await test('24b. concurrent runs against a busy customer queue a single retry', async () => {
    const { scheduled } = await busyCustomerWithScheduledRide(new Date(Date.now() + minutes(25)));
    const job = { data: { rideId: scheduled.id }, attemptsMade: 0 };
    const outcomes = await Promise.all(Array.from({ length: 6 }, () => processScheduledRide(job)));
    assert.ok(outcomes.every((o) => o === 'RETRY_SCHEDULED'));
    assert.equal((await retryJobs(scheduled.id)).length, 1);
    assert.equal(
      (await prisma.ride.findUniqueOrThrow({ where: { id: scheduled.id } })).status,
      'SCHEDULED',
    );
    await clearJobs(scheduled.id);
  });

  await test('24c. the retry counter advances and is bounded', async () => {
    const { scheduled } = await busyCustomerWithScheduledRide(new Date(Date.now() + minutes(25)));
    const at = new Date();
    const { deps, calls } = fakeDeps(at);

    assert.equal(
      await processScheduledRide(
        { data: { rideId: scheduled.id, busyRetry: 3 }, attemptsMade: 0 },
        deps,
      ),
      'RETRY_SCHEDULED',
    );
    assert.deepEqual(calls, [{ rideId: scheduled.id, busyRetry: 4, delayMs: retryMs }]);

    // the last permitted retry is queued; the one after it is not: the ride is cancelled instead
    const max = config.scheduledRides.maxBusyRetries;
    assert.equal(
      await processScheduledRide(
        { data: { rideId: scheduled.id, busyRetry: max - 1 }, attemptsMade: 0 },
        deps,
      ),
      'RETRY_SCHEDULED',
    );
    assert.equal(
      await processScheduledRide(
        { data: { rideId: scheduled.id, busyRetry: max }, attemptsMade: 0 },
        deps,
      ),
      'EXPIRED',
    );
    const ended = await prisma.ride.findUniqueOrThrow({ where: { id: scheduled.id } });
    assert.equal(ended.status, 'CANCELLED');
    assert.match(ended.cancellationReason ?? '', /^SCHEDULED_DISPATCH_EXPIRED/);
  });

  await test('24d. never dispatched after the pickup window: cancelled, customer told once', async () => {
    const c = await makeCustomer();
    const late = await makeRide(c.profileId, 'SCHEDULED', {
      scheduledAt: new Date(Date.now() - graceMs - minutes(1)),
    });
    const job = { data: { rideId: late.id }, attemptsMade: 0 };
    const outcomes = await Promise.all(Array.from({ length: 5 }, () => processScheduledRide(job)));
    assert.equal(outcomes.filter((o) => o === 'EXPIRED').length, 1);
    assert.equal(outcomes.filter((o) => o === 'SKIPPED_NOT_SCHEDULED').length, 4);

    const ended = await prisma.ride.findUniqueOrThrow({ where: { id: late.id } });
    assert.equal(ended.status, 'CANCELLED', 'not REQUESTED: no driver search was started');
    assert.ok(ended.cancelledAt);

    const notices = async () =>
      prisma.notification.count({
        where: { userId: c.userId, title: 'Scheduled ride cancelled' },
      });
    for (let i = 0; i < 20 && (await notices()) === 0; i += 1) {
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(await notices(), 1, 'exactly one notification');

    // a retry (even after a failure) cannot revive or re-notify it
    assert.equal(
      await processScheduledRide({ data: { rideId: late.id }, attemptsMade: 2 }),
      'SKIPPED_NOT_SCHEDULED',
    );
    assert.equal(
      (await prisma.ride.findUniqueOrThrow({ where: { id: late.id } })).status,
      'CANCELLED',
    );
  });

  await test('24e. inside the grace window a ride is still dispatched; a busy retry that would land after it expires', async () => {
    const c = await makeCustomer();
    const inWindow = await makeRide(c.profileId, 'SCHEDULED', {
      scheduledAt: new Date(Date.now() - minutes(1)),
    });
    assert.equal(
      await processScheduledRide({ data: { rideId: inWindow.id }, attemptsMade: 0 }),
      'DISPATCHED',
    );

    // busy, and the next attempt (now + retry delay) would be past the deadline
    const { scheduled } = await busyCustomerWithScheduledRide(
      new Date(Date.now() - graceMs + 5_000),
    );
    const { deps, calls } = fakeDeps(new Date());
    assert.equal(
      await processScheduledRide({ data: { rideId: scheduled.id }, attemptsMade: 0 }, deps),
      'EXPIRED',
    );
    assert.deepEqual(calls, [], 'no retry was queued');
    assert.equal(
      (await prisma.ride.findUniqueOrThrow({ where: { id: scheduled.id } })).status,
      'CANCELLED',
    );
  });

  await test('24f. a customer cancelling the scheduled ride stops the retries', async () => {
    const { c, scheduled } = await busyCustomerWithScheduledRide(
      new Date(Date.now() + minutes(25)),
    );
    assert.equal(
      await processScheduledRide({ data: { rideId: scheduled.id }, attemptsMade: 0 }),
      'RETRY_SCHEDULED',
    );
    await RideService.cancelRide(c.userId, scheduled.id, { reason: 'no longer needed' });
    const [queued] = await retryJobs(scheduled.id);
    assert.equal(
      await processScheduledRide({ data: queued.data, attemptsMade: 0 }),
      'SKIPPED_NOT_SCHEDULED',
    );
    assert.equal(
      (await prisma.ride.findUniqueOrThrow({ where: { id: scheduled.id } })).status,
      'CANCELLED',
    );
    await clearJobs(scheduled.id);
  });

  await test('24g. worker failures: a failed retry-queueing leaves the ride SCHEDULED and a re-run recovers', async () => {
    const { scheduled } = await busyCustomerWithScheduledRide(new Date(Date.now() + minutes(25)));
    const failing: ScheduledRideDeps = {
      now: () => new Date(),
      scheduleBusyRetry: async () => {
        throw new Error('redis unavailable');
      },
    };
    await assert.rejects(
      processScheduledRide({ data: { rideId: scheduled.id }, attemptsMade: 0 }, failing),
      /redis unavailable/,
    );
    assert.equal(
      (await prisma.ride.findUniqueOrThrow({ where: { id: scheduled.id } })).status,
      'SCHEDULED',
    );
    assert.equal((await retryJobs(scheduled.id)).length, 0);

    // the queue's own attempt re-runs the job: now it works, and once is enough
    assert.equal(
      await processScheduledRide({ data: { rideId: scheduled.id }, attemptsMade: 1 }),
      'RETRY_SCHEDULED',
    );
    assert.equal((await retryJobs(scheduled.id)).length, 1);
    await clearJobs(scheduled.id);
  });

  // ------------------------------------------------------------------ Task 6: history concurrency
  const historyOf = (driverProfileId: string) =>
    prisma.driverEligibilityHistory.findMany({
      where: { driverProfileId },
      orderBy: { seq: 'asc' },
    });

  await test('25a. many concurrent evaluations of one state write ONE history row', async () => {
    const d = await makeDriver();
    const result = await EligibilityService.evaluateOne(prisma, d.userId, STRICT);
    await Promise.all(
      Array.from({ length: 25 }, () => EligibilityService.observe([result], 'MANUAL_CHECK')),
    );
    const rows = await historyOf(d.profileId);
    assert.equal(rows.length, 1);
    assert.deepEqual([rows[0].seq, rows[0].previousEligible, rows[0].eligible], [1, null, true]);
  });

  await test('25b. concurrent evaluations of alternating states keep a gapless, non-repeating chain', async () => {
    const d = await makeDriver();
    const good = await EligibilityService.evaluateOne(prisma, d.userId, STRICT);
    await prisma.vehicle.update({
      where: { id: d.vehicleId! },
      data: { approvalStatus: 'SUSPENDED' },
    });
    const bad = await EligibilityService.evaluateOne(prisma, d.userId, STRICT);
    assert.equal(good.qualified, true);
    assert.equal(bad.qualified, false);

    await Promise.all(
      Array.from({ length: 30 }, (_, i) =>
        EligibilityService.observe([i % 2 === 0 ? good : bad], 'DISPATCH_DISCOVERY'),
      ),
    );

    const rows = await historyOf(d.profileId);
    assert.ok(rows.length >= 1 && rows.length <= 30);
    rows.forEach((row, i) => {
      assert.equal(row.seq, i + 1, 'seq has no gaps');
      assert.equal(row.previousEligible, i === 0 ? null : rows[i - 1].eligible, 'chain is linked');
      if (i > 0) {
        const same =
          row.eligible === rows[i - 1].eligible &&
          row.reasonCodes.join() === rows[i - 1].reasonCodes.join();
        assert.equal(same, false, 'no two neighbours record the same state');
      }
    });
  });

  await test('25c. genuine transitions are all kept, in order', async () => {
    const d = await makeDriver();
    const states: boolean[] = [true, false, true, false];
    for (const eligible of states) {
      await prisma.vehicle.update({
        where: { id: d.vehicleId! },
        data: { approvalStatus: eligible ? 'APPROVED' : 'SUSPENDED' },
      });
      await EligibilityService.observe(
        [await EligibilityService.evaluateOne(prisma, d.userId, STRICT)],
        'MANUAL_CHECK',
      );
    }
    const rows = await historyOf(d.profileId);
    assert.deepEqual(
      rows.map((r) => r.eligible),
      states,
    );
    assert.deepEqual(
      rows.map((r) => r.seq),
      [1, 2, 3, 4],
    );
    assert.deepEqual(rows[1].reasonCodes, ['VEHICLE_SUSPENDED']);
  });

  await test('25d. the database itself refuses two rows with the same seq', async () => {
    const d = await makeDriver();
    await prisma.driverEligibilityHistory.create({
      data: {
        driverProfileId: d.profileId,
        seq: 1,
        eligible: true,
        status: 'ELIGIBLE',
        reasonCodes: [],
        reasons: [],
        calculatedAt: new Date(),
        trigger: 'MANUAL_CHECK',
      },
    });
    const dup = await rejection(
      prisma.driverEligibilityHistory.create({
        data: {
          driverProfileId: d.profileId,
          seq: 1,
          eligible: true,
          status: 'ELIGIBLE',
          reasonCodes: [],
          reasons: [],
          calculatedAt: new Date(),
          trigger: 'MANUAL_CHECK',
        },
      }),
    );
    assert.equal((dup as { code?: string }).code, 'P2002');
  });

  assert.equal(network.blockedPosts, 0);
  console.log(`\n${passed} driver eligibility tests passed`);

  // ------------------------------------------------------------------ cleanup
  const profiles = await prisma.driverProfile.findMany({
    where: { userId: { in: userIds } },
    select: { id: true },
  });
  const profileIds = profiles.map((p) => p.id);
  const ownRides = {
    OR: [{ customerProfile: { userId: { in: userIds } } }, { driverProfileId: { in: profileIds } }],
  };
  await prisma.payment.deleteMany({ where: { ride: { is: ownRides } } });
  const rides = await prisma.ride.findMany({ where: ownRides, select: { id: true } });
  await purgeCancellations(
    prisma,
    rides.map((ride) => ride.id),
  );
  await prisma.ride.deleteMany({ where: ownRides });
  await prisma.driverOperatorAssociation.deleteMany({
    where: { driverProfileId: { in: profileIds } },
  });
  await prisma.driverDocumentRecord.deleteMany({
    where: { driverProfileId: { in: profileIds } },
  });
  await prisma.driverVehicleAssignment.deleteMany({
    where: { driverProfileId: { in: profileIds } },
  });
  await prisma.vehicle.deleteMany({ where: { licensePlate: { in: plates } } });
  await prisma.tvdeOperator.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  await redis.zrem(ACTIVE_DRIVERS_GEO_KEY, ...profileIds);
  server.close();
  await rideQueue.close();
  await prisma.$disconnect();
  redis.disconnect();
  process.exit(0);
}

run().catch((err) => {
  console.error('❌ Driver eligibility tests failed:', err);
  process.exit(1);
});
