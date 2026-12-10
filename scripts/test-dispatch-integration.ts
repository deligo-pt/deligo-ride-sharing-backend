/**
 * Part 10 — Driver Eligibility & Dispatch Integration suite.
 *
 * Runs against the local disposable development database with all migrations applied, plus local
 * Redis. It exercises the dispatch integration layer directly (service + Redis), so it does not
 * need an HTTP server:
 *
 *  - go-online blocked for NOT_ELIGIBLE / TEMPORARILY_BLOCKED / ELIGIBILITY_REVIEW with structured
 *    blocking reasons;
 *  - dispatch search filtering excludes ineligible Drivers;
 *  - the pre-dispatch final validation gate rejects a Driver who became ineligible after discovery,
 *    removes their Redis records idempotently, audits the rejection and continues;
 *  - idempotent Redis availability/location cleanup that never deletes the Driver's DB rows;
 *  - reactive transition handling: ELIGIBLE → ineligible cleans Redis and audits DISPATCH_RESTRICTED;
 *    → ELIGIBLE audits ELIGIBILITY_RESTORED and does NOT auto-online;
 *  - an active/ongoing ride is never cancelled by an eligibility restriction.
 *
 * Run `npm run test:dispatch-integration`.
 */
import { network } from './helpers/local-only-env';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import prisma from '../src/config/db';
import { DriverNotEligibleError, EligibilityService } from '../src/modules/driver/eligibility.service';
import { DispatchEligibilityService } from '../src/modules/dispatch/dispatch.service';
import { clearDriverDispatchState, hasDriverDispatchState } from '../src/modules/dispatch/dispatch.redis';
import { LocationService, driverAvailabilityKey, redis } from '../src/utils/redis';

const RUN = crypto.randomBytes(4).toString('hex');
const FUTURE = new Date(Date.now() + 365 * 86_400_000);
const ISSUED = new Date('2020-01-01T00:00:00.000Z');
const DOC_URL = 'http://localhost:9001/deligo/part10-doc.pdf';
const PICKUP = { lat: 38.7742, lng: -9.1342 };
let seq = 0;
let passed = 0;

const test = async (name: string, fn: () => Promise<void>): Promise<void> => {
  await fn();
  passed += 1;
  console.log(`PASS ${name}`);
};

const rejection = async (promise: Promise<unknown>): Promise<unknown> => {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  throw new Error('expected the call to be rejected');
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
  vehicleId: string;
  assignmentId: string;
}

const makeUser = async (label: string, role: 'DRIVER' | 'TVDE_OPERATOR' | 'ADMIN') =>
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
      isAvailable: false,
    },
    select: { id: true },
  });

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
      tvdeOperatorId: operator.operator.id,
      status: 'ACTIVE',
      initiatedBy: 'OPERATOR',
      requestedById: user.id,
      driverConsentAt: new Date(),
      operatorApprovedAt: new Date(),
      activatedAt: new Date(),
    },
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
    vehicleId: vehicle.id,
    assignmentId: assignment.id,
  };
};

const geoHas = async (userId: string): Promise<boolean> =>
  (await redis.zscore('active_drivers', userId)) !== null;

const availabilityHas = async (userId: string): Promise<boolean> =>
  (await redis.exists(driverAvailabilityKey(userId))) === 1;

const auditActions = async (profileId: string): Promise<string[]> => {
  const rows = await prisma.driverEligibilityAudit.findMany({
    where: { driverProfileId: profileId },
    select: { action: true },
  });
  return rows.map((row) => row.action);
};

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

  await prisma.ride.deleteMany({
    where: {
      OR: [
        { driverProfileId: { in: profileIds } },
        { customerProfile: { userId: { in: userIds } } },
      ],
    },
  });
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
    where: { OR: [{ tvdeOperatorId: { in: operatorIds } }, { driverProfileId: { in: profileIds } }] },
  });
  await prisma.vehicleHistory.deleteMany({ where: { vehicleId: { in: vehicleIds } } });
  await prisma.vehicleDocument.deleteMany({ where: { vehicleId: { in: vehicleIds } } });
  await prisma.vehicle.deleteMany({ where: { id: { in: vehicleIds } } });
  await prisma.driverDocument.deleteMany({ where: { driverProfileId: { in: profileIds } } });
  await prisma.driverEligibility.deleteMany({ where: { driverProfileId: { in: profileIds } } });
  await prisma.driverProfile.deleteMany({ where: { id: { in: profileIds } } });
  await prisma.tvdeOperator.deleteMany({ where: { id: { in: operatorIds } } });
  await prisma.session.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });

  // Remove any Redis records the run created.
  if (userIds.length > 0) {
    await redis.zrem('active_drivers', ...userIds);
    await redis.del(...userIds.map((id) => driverAvailabilityKey(id)));
  }
};

async function main(): Promise<void> {
  try {
    await test('1. an eligible Driver is ELIGIBLE and go-online marks Redis availability', async () => {
      const d = await makeDriver('eligible');
      await EligibilityService.setAvailability(d.userId, true);
      assert.equal(await availabilityHas(d.userId), true, 'Redis availability record is written');
      await EligibilityService.setAvailability(d.userId, false);
      assert.equal(await availabilityHas(d.userId), false, 'offline removes the availability record');
    });

    await test('2. go-online is blocked for a NOT_ELIGIBLE Driver with structured reasons', async () => {
      const d = await makeDriver('not-eligible');
      await prisma.driverVehicleAssignment.update({
        where: { id: d.assignmentId },
        data: { status: 'TERMINATED', terminatedAt: new Date(), terminationReason: 'Part 10 test' },
      });

      const err = (await rejection(
        EligibilityService.setAvailability(d.userId, true),
      )) as DriverNotEligibleError;
      assert.ok(err instanceof DriverNotEligibleError);
      assert.equal(err.statusCode, 403);
      assert.equal(err.code, 'DRIVER_NOT_ELIGIBLE');
      const paths = (err.details as { path: string; message: string }[]).map((r) => r.path);
      assert.ok(paths.length > 0, 'structured blocking reasons are returned');
    });

    await test('3. go-online is blocked for a TEMPORARILY_BLOCKED Driver (manual BLOCK)', async () => {
      const d = await makeDriver('blocked');
      await prisma.driverEligibilityOverride.create({
        data: {
          driverProfileId: d.profileId,
          kind: 'BLOCK',
          reason: 'Part 10 compliance hold',
        },
      });

      // First evaluation records the restriction (previous status was unknown).
      await EligibilityService.observe(
        [await EligibilityService.evaluateOne(prisma, d.userId)],
        'MANUAL_CHECK',
      );

      // A stale Redis record exists from a previous session.
      await LocationService.updateDriverLocation(d.userId, PICKUP.lng, PICKUP.lat);
      assert.equal(await geoHas(d.userId), true);

      await assert.rejects(
        EligibilityService.setAvailability(d.userId, true),
        DriverNotEligibleError,
      );

      // The stale record is invalidated idempotently, and the restriction + invalidation are audited.
      assert.equal(await geoHas(d.userId), false, 'stale geo record removed on blocked go-online');
      const actions = await auditActions(d.profileId);
      assert.ok(actions.includes('DISPATCH_RESTRICTED'));
      assert.ok(actions.includes('REDIS_INVALIDATED'));
    });

    await test('4. go-online is blocked for an ELIGIBILITY_REVIEW Driver', async () => {
      const d = await makeDriver('review');
      await prisma.driverProfile.update({
        where: { id: d.profileId },
        data: { criminalRecordStatus: 'PENDING' },
      });
      const result = await EligibilityService.evaluateOne(prisma, d.userId);
      assert.equal(result.status, 'ELIGIBILITY_REVIEW');
      await assert.rejects(
        EligibilityService.setAvailability(d.userId, true),
        DriverNotEligibleError,
      );
    });

    await test('5. dispatch search filtering excludes ineligible Drivers', async () => {
      const eligible = await makeDriver('search-eligible');
      const ineligible = await makeDriver('search-ineligible');
      await prisma.driverVehicleAssignment.update({
        where: { id: ineligible.assignmentId },
        data: { status: 'SUSPENDED', suspendedAt: new Date(), suspensionReason: 'Part 10 test' },
      });

      await LocationService.updateDriverLocation(eligible.userId, PICKUP.lng, PICKUP.lat);
      await LocationService.updateDriverLocation(ineligible.userId, PICKUP.lng, PICKUP.lat);
      await prisma.driverProfile.updateMany({
        where: { id: { in: [eligible.profileId, ineligible.profileId] } },
        data: { isAvailable: true },
      });

      const filtered = await EligibilityService.filterEligible(
        [eligible.userId, ineligible.userId],
        'DISPATCH_DISCOVERY',
      );
      assert.deepEqual(filtered, [eligible.userId], 'only the eligible Driver is a candidate');
    });

    await test('6. pre-dispatch gate rejects a Driver who became ineligible after discovery', async () => {
      const d = await makeDriver('gate');
      await EligibilityService.setAvailability(d.userId, true);

      // Eligible at discovery.
      const first = await DispatchEligibilityService.gateCandidates([d.userId]);
      assert.deepEqual(first.eligibleUserIds, [d.userId]);

      // The Operator is suspended right before the final validation.
      await prisma.tvdeOperator.update({
        where: { id: d.operatorId },
        data: { status: 'SUSPENDED' },
      });

      const second = await DispatchEligibilityService.gateCandidates([d.userId], { rideId: 'ride-x' });
      assert.deepEqual(second.eligibleUserIds, [], 'dispatch continues past the rejected Driver');
      assert.equal(second.rejected.length, 1);
      assert.equal(second.rejected[0].userId, d.userId);

      // Redis is cleaned idempotently and the rejection is audited.
      assert.equal(await geoHas(d.userId), false);
      assert.equal(await availabilityHas(d.userId), false);
      assert.ok((await auditActions(d.profileId)).includes('PRE_DISPATCH_REJECTED'));

      await prisma.tvdeOperator.update({
        where: { id: d.operatorId },
        data: { status: 'APPROVED' },
      });
    });

    await test('7. an ELIGIBLE → ineligible transition cleans Redis and audits DISPATCH_RESTRICTED', async () => {
      const d = await makeDriver('restrict');
      await EligibilityService.setAvailability(d.userId, true);
      await LocationService.updateDriverLocation(d.userId, PICKUP.lng, PICKUP.lat);
      assert.equal(await geoHas(d.userId), true);

      await prisma.vehicle.update({
        where: { id: d.vehicleId },
        data: { approvalStatus: 'SUSPENDED' },
      });
      await EligibilityService.observeDriverByProfileId(d.profileId, 'VEHICLE_CHANGE');
      await new Promise((resolve) => setTimeout(resolve, 250));

      assert.equal(await geoHas(d.userId), false, 'Redis geo record removed on restriction');
      assert.equal(await availabilityHas(d.userId), false);
      assert.ok((await auditActions(d.profileId)).includes('DISPATCH_RESTRICTED'));
      assert.equal(
        (await prisma.driverProfile.findUniqueOrThrow({ where: { id: d.profileId } })).isAvailable,
        false,
      );
    });

    await test('8. restoring ELIGIBLE audits ELIGIBILITY_RESTORED and does NOT auto-online', async () => {
      const d = await makeDriver('restore');
      await EligibilityService.setAvailability(d.userId, true);
      await prisma.vehicle.update({
        where: { id: d.vehicleId },
        data: { approvalStatus: 'SUSPENDED' },
      });
      await EligibilityService.observeDriverByProfileId(d.profileId, 'VEHICLE_CHANGE');
      await new Promise((resolve) => setTimeout(resolve, 250));
      assert.equal(
        (await prisma.driverProfile.findUniqueOrThrow({ where: { id: d.profileId } })).isAvailable,
        false,
      );

      await prisma.vehicle.update({
        where: { id: d.vehicleId },
        data: { approvalStatus: 'APPROVED' },
      });
      await EligibilityService.observeDriverByProfileId(d.profileId, 'VEHICLE_CHANGE');
      await new Promise((resolve) => setTimeout(resolve, 250));

      assert.ok((await auditActions(d.profileId)).includes('ELIGIBILITY_RESTORED'));
      assert.equal(
        (await prisma.driverProfile.findUniqueOrThrow({ where: { id: d.profileId } })).isAvailable,
        false,
        'restoration must not auto-online the Driver',
      );
      assert.equal(await availabilityHas(d.userId), false, 'restoration does not write availability');
    });

    await test('9. idempotent cleanup never deletes the Driver account or historical data', async () => {
      const d = await makeDriver('idempotent');
      await LocationService.updateDriverLocation(d.userId, PICKUP.lng, PICKUP.lat);
      assert.equal(await geoHas(d.userId), true);

      // First removal.
      const first = await clearDriverDispatchState(d.userId);
      assert.equal(first.removedLocation, true);
      // Second removal is a no-op.
      const second = await clearDriverDispatchState(d.userId);
      assert.equal(second.removedLocation, false);
      assert.equal(await hasDriverDispatchState(d.userId), false);

      // The Driver's account and profile remain intact.
      assert.ok(await prisma.user.findUnique({ where: { id: d.userId } }));
      assert.ok(await prisma.driverProfile.findUnique({ where: { id: d.profileId } }));
    });

    await test('10. an eligibility restriction never cancels an active ride', async () => {
      const d = await makeDriver('active-ride');
      const customer = await makeUser('active-ride-customer', 'ADMIN');
      const customerProfile = await prisma.customerProfile.create({
        data: { userId: customer.id },
      });
      const ride = await prisma.ride.create({
        data: {
          customerId: customerProfile.id,
          driverProfileId: d.profileId,
          vehicleType: 'Sedan',
          pickupAddress: 'A',
          pickupLatitude: PICKUP.lat,
          pickupLongitude: PICKUP.lng,
          dropoffAddress: 'B',
          dropoffLatitude: 38.7678,
          dropoffLongitude: -9.099,
          estimatedFare: 10,
          status: 'ACCEPTED',
        },
      });

      await prisma.vehicle.update({
        where: { id: d.vehicleId },
        data: { approvalStatus: 'SUSPENDED' },
      });
      await EligibilityService.observeDriverByProfileId(d.profileId, 'VEHICLE_CHANGE');
      await new Promise((resolve) => setTimeout(resolve, 250));

      assert.equal(
        (await prisma.ride.findUniqueOrThrow({ where: { id: ride.id } })).status,
        'ACCEPTED',
        'the active ride continues safely',
      );
    });

    console.log(`\n${passed} dispatch integration tests passed.`);
    assert.equal(network.blockedPosts, 0);
  } finally {
    await cleanup();
  }
}

void main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    redis.disconnect();
  });
