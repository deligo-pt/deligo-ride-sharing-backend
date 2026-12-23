/**
 * Part 10 — Driver Eligibility & Dispatch Integration suite.
 *
 * Runs against the local disposable development database with all migrations applied, plus local
 * Redis. It exercises the dispatch integration layer directly (services + Redis + DB), so it needs
 * no HTTP server:
 *
 *  - unit checks for the pure dispatch-boundary helpers;
 *  - eligible Driver goes online → appears in dispatch search → receives a ride request (end-to-end
 *    through RideService.requestRide);
 *  - every non-dispatchable status (NOT_ELIGIBLE / TEMPORARILY_BLOCKED / ELIGIBILITY_REVIEW) is
 *    blocked from go-online and excluded from search, even with stale Redis keys;
 *  - a Driver who becomes ineligible right before delivery is rejected by the pre-dispatch gate,
 *    cleaned from Redis idempotently, audited, and dispatch continues to the next eligible Driver;
 *  - cross-module changes (account suspension, expired/rejected documents, Operator suspension /
 *    licence expiry, inactive association, invalid/terminated assignment, suspended Vehicle) trigger
 *    recalculation + Redis cleanup + DISPATCH_RESTRICTED;
 *  - an ongoing active ride is NOT cancelled mid-ride while new requests are blocked;
 *  - restoration audits ELIGIBILITY_RESTORED and never auto-onlines; manual go-online works again.
 *
 * Run `npm run test:dispatch-integration`.
 */
import { network } from './helpers/local-only-env';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import prisma from '../src/config/db';
import {
  DriverNotEligibleError,
  EligibilityService,
} from '../src/modules/driver/eligibility.service';
import { DispatchEligibilityService } from '../src/modules/dispatch/dispatch.service';
import {
  clearDriverDispatchState,
  hasDriverDispatchState,
} from '../src/modules/dispatch/dispatch.redis';
import {
  isDispatchableStatus,
  isNonDispatchableStatus,
  isRestorationTransition,
  isRestrictionTransition,
} from '../src/modules/dispatch/dispatch.constant';
import { VehicleService } from '../src/modules/vehicle/vehicle.service';
import { AssignmentService } from '../src/modules/assignment/assignment.service';
import { RideService } from '../src/modules/ride/ride.service';
import { DriverIdentity } from '../src/modules/driver/driver.identity';
import { asDriverId } from '../src/types/identity';
import {
  addQualifications,
  addVehicleDocuments,
  verifiedCompliance,
} from './helpers/compliance-fixtures';
import { withoutAuditedUsers } from './helpers/audited-users';
import { PricingService } from '../src/modules/ride/pricing.service';
import type { FareBreakdown } from '../src/modules/ride/pricing.interface';
import {
  ACTIVE_DRIVERS_GEO_KEY,
  LegacyDispatchKeys,
  LocationService,
  driverAvailabilityKey,
  redis,
} from '../src/utils/redis';
import { payForRide } from './helpers/prepay';

const RUN = crypto.randomBytes(4).toString('hex');
const FUTURE = new Date(Date.now() + 365 * 86_400_000);
const PAST = new Date(Date.now() - 86_400_000);
const ISSUED = new Date('2020-01-01T00:00:00.000Z');
const DOC_URL = 'http://localhost:9001/deligo/part10-doc.pdf';
const PICKUP = { lat: 38.7742, lng: -9.1342 };
const DROPOFF = { lat: 38.7678, lng: -9.099 };
let seq = 0;
let passed = 0;

const test = async (name: string, fn: () => Promise<void>): Promise<void> => {
  await fn();
  passed += 1;
  console.log(`PASS ${name}`);
};

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const waitFor = async (fn: () => Promise<boolean>, timeoutMs = 3000): Promise<boolean> => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await fn()) return true;
    if (Date.now() > deadline) return false;
    await sleep(100);
  }
};

const next = (prefix: string): string => `${prefix}-${RUN}-${++seq}`;
const email = (label: string): string => `p10.${RUN}.${label}.${++seq}@deligo.test`;

interface OperatorFixture {
  user: { id: string; role: string };
  operator: { id: string };
}

interface DriverFixture {
  userId: string;
  profileId: string;
  operatorId: string;
  operatorUserId: string;
  vehicleId: string;
  assignmentId: string;
  associationId: string;
}

const makeUser = async (label: string, role: 'DRIVER' | 'TVDE_OPERATOR' | 'ADMIN' | 'CUSTOMER') =>
  prisma.user.create({
    data: {
      email: email(label),
      role,
      status: 'ACTIVE',
      isEmailVerified: true,
      referralCode: `P10${RUN}${String(++seq).toUpperCase()}`,
    },
    select: { id: true, email: true, role: true },
  });

const makeOperator = async (label: string): Promise<OperatorFixture> => {
  const user = await makeUser(label, 'TVDE_OPERATOR');
  const operator = await prisma.tvdeOperator.create({
    data: {
      userId: user.id,
      tradingName: `Part 10 ${label}`,
      legalCompanyName: `Part 10 ${label} Lda`,
      imtLicenceNumber: next('IMT-OP'),
      nif: next('NIF-OP'),
      licenceExpiresAt: FUTURE,
      status: 'APPROVED',
      submittedAt: new Date(),
    },
    select: { id: true },
  });
  return { user, operator };
};

const makeDriver = async (label: string): Promise<DriverFixture> => {
  const operator = await makeOperator(label);
  const user = await makeUser(label, 'DRIVER');
  const profile = await prisma.driverProfile.create({
    data: {
      userId: user.id,
      kycStatus: 'APPROVED',
      licenseNumber: next('DL'),
      licenseExpiresAt: FUTURE,
      imtDriverRegistrationNumber: next('IMT-DRV'),
      ...verifiedCompliance(),
      isAvailable: false,
    },
    select: { id: true },
  });

  await addQualifications(prisma, profile.id, user.id);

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
      tvdeOperatorId: operator.operator.id,
      status: 'ACTIVE',
      initiatedBy: 'OPERATOR',
      requestedById: user.id,
      driverConsentAt: new Date(),
      operatorApprovedAt: new Date(),
      activatedAt: new Date(),
    },
    select: { id: true },
  });

  const vehicle = await prisma.vehicle.create({
    data: {
      tvdeOperatorId: operator.operator.id,
      vehicleClass: 'ECONOMY',
      vehicleType: 'Sedan',
      brand: 'Part10',
      model: 'Fixture',
      year: 2023,
      color: 'White',
      licensePlate: next('P10'),
      capacity: 4,
      registrationNumber: next('REG'),
      registrationAuthority: 'IMT',
      registrationDate: ISSUED,
      registrationExpiryDate: FUTURE,
      insuranceProvider: 'Part10 Insurance',
      insurancePolicyNumber: next('POL'),
      insuranceStartDate: ISSUED,
      insuranceExpiryDate: FUTURE,
      inspectionType: 'PERIODIC',
      inspectionDate: ISSUED,
      inspectionExpiryDate: FUTURE,
      tvdeRegistrationNumber: next('TVDE'),
      tvdeRegistrationDate: ISSUED,
      tvdeRegistrationExpiryDate: FUTURE,
      tvdeRegistrationEvidenceUrl: DOC_URL,
      approvalStatus: 'APPROVED',
      submittedAt: new Date(),
      approvedAt: new Date(),
      createdById: operator.user.id,
    },
    select: { id: true },
  });
  await addVehicleDocuments(prisma, vehicle.id, operator.user.id);

  const assignment = await prisma.driverVehicleAssignment.create({
    data: {
      driverProfileId: profile.id,
      vehicleId: vehicle.id,
      tvdeOperatorId: operator.operator.id,
      status: 'ACTIVE',
      assignedById: operator.user.id,
      assignedAt: new Date(),
      activatedAt: new Date(),
    },
    select: { id: true },
  });

  return {
    userId: user.id,
    profileId: profile.id,
    operatorId: operator.operator.id,
    operatorUserId: operator.user.id,
    vehicleId: vehicle.id,
    assignmentId: assignment.id,
    associationId: association.id,
  };
};

const makeCustomer = async () => {
  const user = await makeUser('customer', 'CUSTOMER');
  const profile = await prisma.customerProfile.create({
    data: { userId: user.id },
    select: { id: true },
  });
  return { userId: user.id, profileId: profile.id };
};

// Redis dispatch state is keyed by DriverProfile.id (ADR-002), so the helpers take the profile id.
const geoHas = async (driverId: string): Promise<boolean> =>
  (await redis.zscore(ACTIVE_DRIVERS_GEO_KEY, driverId)) !== null;

const availabilityHas = async (driverId: string): Promise<boolean> =>
  (await redis.exists(driverAvailabilityKey(asDriverId(driverId)))) === 1;

const auditActions = async (profileId: string): Promise<string[]> => {
  const rows = await prisma.driverEligibilityAudit.findMany({
    where: { driverProfileId: profileId },
    select: { action: true },
  });
  return rows.map((row) => row.action);
};

/** Put the Driver online the normal way and also seed the Redis records a stale entry would leave. */
const goOnline = async (userId: string): Promise<void> => {
  await EligibilityService.setAvailability(userId, true);
  const driverId = await DriverIdentity.driverIdForUser(userId);
  assert.ok(driverId, 'the fixture has a Driver profile');
  await LocationService.updateDriverLocation(driverId, PICKUP.lng, PICKUP.lat);
};

/** Simulate a stale Redis entry for an ineligible Driver (geo + availability + DB online flag). */
const seedStaleRedis = async (fixture: DriverFixture): Promise<void> => {
  const driverId = asDriverId(fixture.profileId);
  await LocationService.updateDriverLocation(driverId, PICKUP.lng, PICKUP.lat);
  await redis.set(driverAvailabilityKey(driverId), '1', 'EX', 300);
  await prisma.driverProfile.update({
    where: { id: fixture.profileId },
    data: { isAvailable: true },
  });
};

/** Seed the fare-estimate cache so RideService.requestRide can run without the HTTP estimate step. */
const seedEstimate = async (
  customerUserId: string,
  vehicleType: string,
  grandTotal: number,
): Promise<void> => {
  const zones = await PricingService.findZoneSurcharges(PICKUP, DROPOFF);
  const zoneSurchargeTotal = PricingService.sumZoneSurcharges(zones);
  const breakdown: FareBreakdown = {
    vehicleType,
    vehicleClass: 'ECONOMY',
    distanceKm: 3,
    estimatedDurationMinutes: 10,
    surgeMultiplier: 1,
    baseFare: 2,
    distanceFare: 3,
    timeFare: 2,
    subtotal: 7,
    surgeAmount: 0,
    serviceFee: 0.5,
    taxAmount: 1,
    zoneSurcharges: zones,
    zoneSurchargeTotal,
    promoCode: null,
    discountAmount: 0,
    grandTotal,
  };
  await redis.set(`fare_estimate:${customerUserId}`, JSON.stringify([breakdown]), 'EX', 300);
};

const requestRide = (customerUserId: string, estimatedFare: number, vehicleType = 'Sedan') =>
  RideService.requestRide(customerUserId, {
    pickupLat: PICKUP.lat,
    pickupLng: PICKUP.lng,
    dropoffLat: DROPOFF.lat,
    dropoffLng: DROPOFF.lng,
    pickupAddress: 'Part 10 pickup',
    dropoffAddress: 'Part 10 dropoff',
    vehicleType: vehicleType as never,
    passengerCount: 1,
    estimatedFare,
  });

const cleanup = async (): Promise<void> => {
  const users = await prisma.user.findMany({
    where: { email: { startsWith: `p10.${RUN}.` } },
    select: { id: true },
  });
  const userIds = users.map((user) => user.id);

  const profiles = await prisma.driverProfile.findMany({
    where: { userId: { in: userIds } },
    select: { id: true },
  });
  const profileIds = profiles.map((profile) => profile.id);

  const operators = await prisma.tvdeOperator.findMany({
    where: { userId: { in: userIds } },
    select: { id: true },
  });
  const operatorIds = operators.map((operator) => operator.id);

  const vehicles = await prisma.vehicle.findMany({
    where: { tvdeOperatorId: { in: operatorIds } },
    select: { id: true },
  });
  const vehicleIds = vehicles.map((vehicle) => vehicle.id);

  const assignments = await prisma.driverVehicleAssignment.findMany({
    where: {
      OR: [
        { driverProfileId: { in: profileIds } },
        { vehicleId: { in: vehicleIds } },
        { tvdeOperatorId: { in: operatorIds } },
      ],
    },
    select: { id: true },
  });
  const assignmentIds = assignments.map((assignment) => assignment.id);

  const ownRides = {
    OR: [{ driverProfileId: { in: profileIds } }, { customerProfile: { userId: { in: userIds } } }],
  };
  await prisma.payment.deleteMany({ where: { ride: { is: ownRides } } });
  await prisma.ride.deleteMany({ where: ownRides });
  await prisma.notification.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.driverEligibilityOverride.deleteMany({
    where: { driverProfileId: { in: profileIds } },
  });
  await prisma.driverEligibilityAudit.deleteMany({
    where: { driverProfileId: { in: profileIds } },
  });
  await prisma.driverEligibilityHistory.deleteMany({
    where: { driverProfileId: { in: profileIds } },
  });
  await prisma.driverVehicleAssignmentHistory.deleteMany({
    where: { assignmentId: { in: assignmentIds } },
  });
  await prisma.driverVehicleAssignment.deleteMany({ where: { id: { in: assignmentIds } } });
  await prisma.driverOperatorAssociationHistory.deleteMany({
    where: { association: { is: { tvdeOperatorId: { in: operatorIds } } } },
  });
  await prisma.driverOperatorAssociation.deleteMany({
    where: {
      OR: [{ tvdeOperatorId: { in: operatorIds } }, { driverProfileId: { in: profileIds } }],
    },
  });
  await prisma.vehicleHistory.deleteMany({ where: { vehicleId: { in: vehicleIds } } });
  await prisma.vehicleDocument.deleteMany({ where: { vehicleId: { in: vehicleIds } } });
  await prisma.vehicle.deleteMany({ where: { id: { in: vehicleIds } } });
  await prisma.driverDocumentRecord.deleteMany({ where: { driverProfileId: { in: profileIds } } });
  await prisma.driverDocument.deleteMany({ where: { driverProfileId: { in: profileIds } } });
  await prisma.driverEligibility.deleteMany({ where: { driverProfileId: { in: profileIds } } });
  await prisma.driverProfile.deleteMany({ where: { id: { in: profileIds } } });
  await prisma.tvdeOperator.deleteMany({ where: { id: { in: operatorIds } } });
  await prisma.session.deleteMany({ where: { userId: { in: userIds } } });
  const removable = await withoutAuditedUsers(prisma, userIds);
  await prisma.user.deleteMany({ where: { id: { in: removable } } });

  if (userIds.length > 0 && profileIds.length > 0) {
    await redis.zrem(ACTIVE_DRIVERS_GEO_KEY, ...profileIds);
    await redis.del(...profileIds.map((id) => driverAvailabilityKey(asDriverId(id))));
    // pre-M1 keys, identified by the account id
    await redis.zrem(LegacyDispatchKeys.geoKey, ...userIds);
    await redis.del(
      ...userIds.flatMap((id) => [
        LegacyDispatchKeys.heartbeatKey(id),
        LegacyDispatchKeys.availabilityKey(id),
      ]),
    );
    await redis.del(...userIds.map((id) => `fare_estimate:${id}`));
  }
};

async function main(): Promise<void> {
  try {
    // ---------------------------------------------------------------- unit: pure boundary helpers
    await test('U1. dispatchable boundary covers exactly the four canonical statuses', async () => {
      assert.equal(isNonDispatchableStatus('NOT_ELIGIBLE'), true);
      assert.equal(isNonDispatchableStatus('TEMPORARILY_BLOCKED'), true);
      assert.equal(isNonDispatchableStatus('ELIGIBILITY_REVIEW'), true);
      assert.equal(isNonDispatchableStatus('ELIGIBLE'), false);
      assert.equal(isDispatchableStatus('ELIGIBLE'), true);
      assert.equal(isDispatchableStatus('NOT_ELIGIBLE'), false);
    });

    await test('U2. restriction/restoration transition matrix is correct', async () => {
      assert.equal(isRestrictionTransition(null, 'NOT_ELIGIBLE'), true);
      assert.equal(isRestrictionTransition('ELIGIBLE', 'TEMPORARILY_BLOCKED'), true);
      assert.equal(isRestrictionTransition('ELIGIBLE', 'ELIGIBILITY_REVIEW'), true);
      assert.equal(isRestrictionTransition('ELIGIBILITY_REVIEW', 'NOT_ELIGIBLE'), false);
      assert.equal(isRestorationTransition('NOT_ELIGIBLE', 'ELIGIBLE'), true);
      assert.equal(isRestorationTransition('TEMPORARILY_BLOCKED', 'ELIGIBLE'), true);
      assert.equal(isRestorationTransition(null, 'ELIGIBLE'), false);
      assert.equal(isRestorationTransition('ELIGIBLE', 'ELIGIBLE'), false);
    });

    // ---------------------------------------------------------------- happy path (end-to-end)
    await test('1. eligible Driver goes online, is searchable, and receives a ride request', async () => {
      const driver = await makeDriver('happy');
      const customer = await makeCustomer();

      await goOnline(driver.userId);
      assert.equal(await availabilityHas(driver.profileId), true);
      assert.equal(await geoHas(driver.profileId), true);

      const nearby = await LocationService.findNearbyDrivers(PICKUP.lng, PICKUP.lat, 5);
      assert.ok(
        nearby.includes(asDriverId(driver.profileId)),
        'eligible online Driver is in the search set',
      );

      await seedEstimate(customer.userId, 'Sedan', 10);
      const result = await requestRide(customer.userId, 10);
      assert.deepEqual(result.dispatchedDriverIds, [], 'an unpaid ride reaches no Driver');
      await payForRide(result.ride.id);
      assert.equal(
        await prisma.rideOffer.count({ where: { driverProfileId: driver.profileId } }),
        1,
        'the offer is recorded, so the Driver can accept',
      );

      const notified = await waitFor(async () => {
        const row = await prisma.notification.findFirst({
          where: { userId: driver.userId, title: 'New ride request' },
          select: { id: true },
        });
        return row !== null;
      });
      assert.equal(notified, true, 'a RIDE_REQUEST notification is persisted for the Driver');
    });

    // ---------------------------------------------------------------- go-online blocks
    await test('2. go-online is blocked for a NOT_ELIGIBLE Driver with structured reasons', async () => {
      const driver = await makeDriver('not-eligible');
      await prisma.driverVehicleAssignment.update({
        where: { id: driver.assignmentId },
        data: { status: 'TERMINATED', terminatedAt: new Date(), terminationReason: 'Part 10 test' },
      });

      const err = await (async () => {
        try {
          await EligibilityService.setAvailability(driver.userId, true);
        } catch (e) {
          return e as DriverNotEligibleError;
        }
        throw new Error('expected the call to be rejected');
      })();
      assert.ok(err instanceof DriverNotEligibleError);
      assert.equal(err.statusCode, 403);
      assert.equal(err.code, 'DRIVER_NOT_ELIGIBLE');
      const paths = (err.details as { path: string }[]).map((r) => r.path);
      assert.ok(paths.length > 0, 'structured blocking reasons are returned');
    });

    await test('3. go-online is blocked for a TEMPORARILY_BLOCKED Driver and stale Redis is cleaned', async () => {
      const driver = await makeDriver('blocked');
      await prisma.driverEligibilityOverride.create({
        data: {
          driverProfileId: driver.profileId,
          kind: 'BLOCK',
          reason: 'Part 10 compliance hold',
        },
      });
      await EligibilityService.observe(
        [await EligibilityService.evaluateOne(prisma, driver.userId)],
        'MANUAL_CHECK',
      );
      await seedStaleRedis(driver);
      assert.equal(await geoHas(driver.profileId), true);

      await assert.rejects(
        EligibilityService.setAvailability(driver.userId, true),
        DriverNotEligibleError,
      );
      assert.equal(await geoHas(driver.profileId), false, 'stale geo record removed');
      assert.equal(await availabilityHas(driver.profileId), false, 'stale availability removed');
      const actions = await auditActions(driver.profileId);
      assert.ok(actions.includes('DISPATCH_RESTRICTED'));
      assert.ok(actions.includes('REDIS_INVALIDATED'));
    });

    await test('4. go-online is blocked for an ELIGIBILITY_REVIEW Driver', async () => {
      const driver = await makeDriver('review');
      await prisma.driverProfile.update({
        where: { id: driver.profileId },
        data: { criminalRecordStatus: 'PENDING' },
      });
      const result = await EligibilityService.evaluateOne(prisma, driver.userId);
      assert.equal(result.status, 'ELIGIBILITY_REVIEW');
      await assert.rejects(
        EligibilityService.setAvailability(driver.userId, true),
        DriverNotEligibleError,
      );
    });

    // ---------------------------------------------------------------- search excludes ineligible
    await test('5. search excludes every ineligible status even with stale Redis keys', async () => {
      const eligible = await makeDriver('search-eligible');
      await goOnline(eligible.userId);

      const notEligible = await makeDriver('search-not-eligible');
      await prisma.driverVehicleAssignment.update({
        where: { id: notEligible.assignmentId },
        data: { status: 'SUSPENDED', suspendedAt: new Date(), suspensionReason: 'Part 10' },
      });
      await seedStaleRedis(notEligible);

      const blocked = await makeDriver('search-blocked');
      await prisma.driverEligibilityOverride.create({
        data: { driverProfileId: blocked.profileId, kind: 'BLOCK', reason: 'Part 10' },
      });
      await seedStaleRedis(blocked);

      const review = await makeDriver('search-review');
      await prisma.driverProfile.update({
        where: { id: review.profileId },
        data: { criminalRecordStatus: 'PENDING' },
      });
      await seedStaleRedis(review);

      const candidates = [eligible.userId, notEligible.userId, blocked.userId, review.userId];
      const filtered = await EligibilityService.filterEligible(candidates, 'DISPATCH_DISCOVERY');
      assert.deepEqual(filtered, [eligible.userId], 'only the eligible Driver survives the filter');

      // reconcileRedis removes the stale records of the rejected candidates.
      await DispatchEligibilityService.reconcileRedis(candidates, filtered);
      for (const d of [notEligible, blocked, review]) {
        assert.equal(await geoHas(d.profileId), false, `stale geo removed for ${d.profileId}`);
        assert.equal(
          await availabilityHas(d.profileId),
          false,
          `stale availability removed for ${d.profileId}`,
        );
      }
    });

    await test('6. requestRide never delivers to an ineligible Driver with stale Redis', async () => {
      const eligible = await makeDriver('deliver-eligible');
      const ineligible = await makeDriver('deliver-ineligible');
      // Isolate the GEO discovery set from the previously-online Driver created in test 5 so the
      // sequential default Part 14 offer deterministically targets the new eligible Driver.
      await redis.del(ACTIVE_DRIVERS_GEO_KEY, 'active_drivers');
      await goOnline(eligible.userId);
      await prisma.driverVehicleAssignment.update({
        where: { id: ineligible.assignmentId },
        data: { status: 'SUSPENDED', suspendedAt: new Date(), suspensionReason: 'Part 10' },
      });
      await seedStaleRedis(ineligible);

      const customer = await makeCustomer();
      await seedEstimate(customer.userId, 'Sedan', 10);
      const result = await requestRide(customer.userId, 10);
      await payForRide(result.ride.id);

      const offeredTo = (
        await prisma.rideOffer.findMany({
          where: { rideId: result.ride.id },
          select: { driverProfileId: true },
        })
      ).map((offer) => offer.driverProfileId);
      assert.ok(offeredTo.includes(eligible.profileId));
      assert.ok(
        !offeredTo.includes(ineligible.profileId),
        'the ineligible Driver is never offered the ride',
      );
      assert.equal(
        await geoHas(ineligible.profileId),
        false,
        'stale Redis cleaned during dispatch',
      );
    });

    // ---------------------------------------------------------------- pre-dispatch gate
    await test('7. pre-dispatch gate skips the rejected Driver and dispatches to the next', async () => {
      const first = await makeDriver('gate-first');
      const second = await makeDriver('gate-second');
      await goOnline(first.userId);
      await goOnline(second.userId);

      // Both pass discovery.
      const discovered = await EligibilityService.filterEligible(
        [first.userId, second.userId],
        'DISPATCH_DISCOVERY',
        { vehicleType: 'Sedan' },
      );
      assert.deepEqual(discovered.sort(), [first.userId, second.userId].sort());

      // First becomes ineligible right before delivery.
      await prisma.tvdeOperator.update({
        where: { id: first.operatorId },
        data: { status: 'SUSPENDED' },
      });

      const gate = await DispatchEligibilityService.gateCandidates(discovered, {
        rideId: 'ride-x',
      });
      assert.deepEqual(
        gate.eligibleUserIds,
        [second.userId],
        'dispatch continues to the next Driver',
      );
      assert.equal(gate.rejected.length, 1);
      assert.equal(gate.rejected[0].userId, first.userId);
      assert.equal(await geoHas(first.profileId), false, 'rejected Driver is removed from Redis');
      assert.equal(await availabilityHas(first.profileId), false);
      assert.ok((await auditActions(first.profileId)).includes('PRE_DISPATCH_REJECTED'));
    });

    // ---------------------------------------------------------------- reactive transitions
    await test('8. ELIGIBLE → ineligible clears Redis and audits DISPATCH_RESTRICTED', async () => {
      const driver = await makeDriver('restrict');
      await goOnline(driver.userId);
      assert.equal(await geoHas(driver.profileId), true);

      await prisma.vehicle.update({
        where: { id: driver.vehicleId },
        data: { approvalStatus: 'SUSPENDED' },
      });
      await EligibilityService.observeDriverByProfileId(driver.profileId, 'VEHICLE_CHANGE');

      assert.equal(await geoHas(driver.profileId), false, 'Redis geo removed on restriction');
      assert.equal(await availabilityHas(driver.profileId), false);
      assert.ok((await auditActions(driver.profileId)).includes('DISPATCH_RESTRICTED'));
      assert.equal(
        (await prisma.driverProfile.findUniqueOrThrow({ where: { id: driver.profileId } }))
          .isAvailable,
        false,
      );
    });

    await test('9. restoration audits ELIGIBILITY_RESTORED and allows manual go-online only', async () => {
      const driver = await makeDriver('restore');
      await goOnline(driver.userId);
      await prisma.vehicle.update({
        where: { id: driver.vehicleId },
        data: { approvalStatus: 'SUSPENDED' },
      });
      await EligibilityService.observeDriverByProfileId(driver.profileId, 'VEHICLE_CHANGE');
      assert.equal(
        (await prisma.driverProfile.findUniqueOrThrow({ where: { id: driver.profileId } }))
          .isAvailable,
        false,
      );

      await prisma.vehicle.update({
        where: { id: driver.vehicleId },
        data: { approvalStatus: 'APPROVED' },
      });
      await EligibilityService.observeDriverByProfileId(driver.profileId, 'VEHICLE_CHANGE');

      assert.ok((await auditActions(driver.profileId)).includes('ELIGIBILITY_RESTORED'));
      assert.equal(
        (await prisma.driverProfile.findUniqueOrThrow({ where: { id: driver.profileId } }))
          .isAvailable,
        false,
        'restoration must not auto-online the Driver',
      );
      assert.equal(
        await availabilityHas(driver.profileId),
        false,
        'restoration does not write availability',
      );

      // Manual go-online now works.
      await EligibilityService.setAvailability(driver.userId, true);
      assert.equal(
        (await prisma.driverProfile.findUniqueOrThrow({ where: { id: driver.profileId } }))
          .isAvailable,
        true,
      );
      assert.equal(await availabilityHas(driver.profileId), true);
    });

    await test('10. idempotent cleanup never deletes the Driver account or historical data', async () => {
      const driver = await makeDriver('idempotent');
      await goOnline(driver.userId);
      assert.equal(await hasDriverDispatchState(driver.userId), true);

      const first = await clearDriverDispatchState(driver.userId);
      assert.equal(first.removedLocation, true);
      const second = await clearDriverDispatchState(driver.userId);
      assert.equal(second.removedLocation, false);
      assert.equal(await hasDriverDispatchState(driver.userId), false);

      assert.ok(await prisma.user.findUnique({ where: { id: driver.userId } }));
      assert.ok(await prisma.driverProfile.findUnique({ where: { id: driver.profileId } }));
    });

    // ---------------------------------------------------------------- ongoing ride safety
    await test('11. an eligibility restriction never cancels an active ride; new requests are blocked', async () => {
      const driver = await makeDriver('active-ride');
      const customer = await makeCustomer();
      const ride = await prisma.ride.create({
        data: {
          rideReference: `RIDE-TEST-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
          customerId: customer.profileId,
          driverProfileId: driver.profileId,
          vehicleType: 'Sedan',
          pickupAddress: 'A',
          pickupLatitude: PICKUP.lat,
          pickupLongitude: PICKUP.lng,
          dropoffAddress: 'B',
          dropoffLatitude: DROPOFF.lat,
          dropoffLongitude: DROPOFF.lng,
          estimatedFare: 10,
          status: 'ACCEPTED',
        },
      });

      await prisma.vehicle.update({
        where: { id: driver.vehicleId },
        data: { approvalStatus: 'SUSPENDED' },
      });
      await EligibilityService.observeDriverByProfileId(driver.profileId, 'VEHICLE_CHANGE');

      assert.equal(
        (await prisma.ride.findUniqueOrThrow({ where: { id: ride.id } })).status,
        'ACCEPTED',
        'the active ride continues safely',
      );
      const gate = await DispatchEligibilityService.gateCandidates([driver.userId]);
      assert.deepEqual(gate.eligibleUserIds, [], 'the Driver is not offered any new ride');
    });

    // ---------------------------------------------------------------- cross-module triggers
    const expectRestriction = async (
      driver: DriverFixture,
      apply: () => Promise<void>,
      observe: () => Promise<void>,
    ): Promise<void> => {
      await goOnline(driver.userId);
      assert.equal(await geoHas(driver.profileId), true);
      await apply();
      await observe();
      assert.equal(await geoHas(driver.profileId), false, 'Redis geo removed');
      assert.equal(await availabilityHas(driver.profileId), false, 'Redis availability removed');
      const result = await EligibilityService.evaluateOne(prisma, driver.userId);
      assert.notEqual(result.status, 'ELIGIBLE', 'verdict is no longer dispatchable');
      assert.ok((await auditActions(driver.profileId)).includes('DISPATCH_RESTRICTED'));
    };

    await test('12. Driver account suspension triggers recalculation + Redis cleanup', async () => {
      const driver = await makeDriver('cm-account');
      await expectRestriction(
        driver,
        async () => {
          await prisma.user.update({ where: { id: driver.userId }, data: { status: 'SUSPENDED' } });
        },
        () => EligibilityService.observeDriverByUserId(driver.userId, 'USER_STATUS_CHANGE'),
      );
    });

    await test('13. expired mandatory document triggers recalculation + Redis cleanup', async () => {
      const driver = await makeDriver('cm-doc-expired');
      await expectRestriction(
        driver,
        async () => {
          await prisma.driverDocument.updateMany({
            where: { driverProfileId: driver.profileId },
            data: { drivingLicenseExpiresAt: PAST },
          });
          await prisma.driverProfile.update({
            where: { id: driver.profileId },
            data: { licenseExpiresAt: PAST },
          });
        },
        () => EligibilityService.observeDriverByUserId(driver.userId, 'DOCUMENT_REVIEW'),
      );
    });

    await test('14. rejected mandatory document triggers recalculation + Redis cleanup', async () => {
      const driver = await makeDriver('cm-doc-rejected');
      await expectRestriction(
        driver,
        async () => {
          await prisma.driverDocument.updateMany({
            where: { driverProfileId: driver.profileId },
            data: { verificationStatus: 'REJECTED' },
          });
        },
        () => EligibilityService.observeDriverByUserId(driver.userId, 'DOCUMENT_REVIEW'),
      );
    });

    await test('15. Operator suspension triggers recalculation + Redis cleanup', async () => {
      const driver = await makeDriver('cm-operator-suspended');
      await expectRestriction(
        driver,
        async () => {
          await prisma.tvdeOperator.update({
            where: { id: driver.operatorId },
            data: { status: 'SUSPENDED' },
          });
        },
        () => EligibilityService.observeDriversForOperator(driver.operatorId, 'OPERATOR_CHANGE'),
      );
    });

    await test('16. Operator licence expiry triggers recalculation + Redis cleanup', async () => {
      const driver = await makeDriver('cm-operator-licence');
      await expectRestriction(
        driver,
        async () => {
          await prisma.tvdeOperator.update({
            where: { id: driver.operatorId },
            data: { licenceExpiresAt: PAST },
          });
        },
        () => EligibilityService.observeDriversForOperator(driver.operatorId, 'OPERATOR_CHANGE'),
      );
    });

    await test('17. inactive Driver-Operator association triggers recalculation + Redis cleanup', async () => {
      const driver = await makeDriver('cm-association');
      await expectRestriction(
        driver,
        async () => {
          await prisma.driverOperatorAssociation.update({
            where: { id: driver.associationId },
            data: {
              status: 'SUSPENDED',
              suspendedAt: new Date(),
              suspensionReason: 'Part 10 association test',
            },
          });
        },
        () => EligibilityService.observeDriverByProfileId(driver.profileId, 'ASSOCIATION_CHANGE'),
      );
    });

    await test('18. terminated Vehicle assignment triggers recalculation + Redis cleanup', async () => {
      const driver = await makeDriver('cm-assignment');
      await expectRestriction(
        driver,
        async () => {
          await prisma.driverVehicleAssignment.update({
            where: { id: driver.assignmentId },
            data: {
              status: 'TERMINATED',
              terminatedAt: new Date(),
              terminationReason: 'Part 10 assignment test',
            },
          });
        },
        () => EligibilityService.observeDriverByProfileId(driver.profileId, 'ASSIGNMENT_CHANGE'),
      );
    });

    await test('19. VehicleService.suspendVehicle triggers recalculation + Redis cleanup', async () => {
      const admin = await makeUser('cm-admin', 'ADMIN');
      const driver = await makeDriver('cm-vehicle-service');
      await goOnline(driver.userId);
      assert.equal(await geoHas(driver.profileId), true);

      await VehicleService.suspendVehicle(
        { id: admin.id, role: 'ADMIN' },
        driver.vehicleId,
        'Part 10 vehicle service test',
      );
      // The hook is non-blocking after commit.
      await waitFor(async () => !(await geoHas(driver.profileId)));
      assert.equal(await geoHas(driver.profileId), false);
      assert.ok((await auditActions(driver.profileId)).includes('DISPATCH_RESTRICTED'));
    });

    await test('20. AssignmentService.suspendAssignment triggers recalculation + Redis cleanup', async () => {
      const driver = await makeDriver('cm-assignment-service');
      await goOnline(driver.userId);
      assert.equal(await geoHas(driver.profileId), true);

      await AssignmentService.suspendAssignment(
        { id: driver.operatorUserId, role: 'TVDE_OPERATOR' },
        driver.assignmentId,
        { reason: 'Part 10 assignment service test' },
      );
      await waitFor(async () => !(await geoHas(driver.profileId)));
      assert.equal(await geoHas(driver.profileId), false);
      assert.ok((await auditActions(driver.profileId)).includes('DISPATCH_RESTRICTED'));
    });

    console.log(`\n${passed} Part 10 dispatch integration tests passed.`);
    assert.equal(network.blockedPosts, 0);
  } finally {
    await cleanup();
    await prisma.$disconnect();
    redis.disconnect();
  }
}

void main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
