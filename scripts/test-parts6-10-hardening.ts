/**
 * Regression tests for the Parts 6-10 audit fixes: public search fields, licence renewal approval,
 * assignment closure with the association, re-evaluation triggers and the expiry sweep, the Group 2,
 * CMTVDE, criminal-record and TVDE-evidence checks, per-Driver location expiry and the ride offer.
 *
 * Needs a LOCAL database and Redis (see scripts/helpers/local-only-env.ts) and
 * NODE_ENV=development. Everything it creates is removed at the end.
 * Run: `npm run test:parts6-10-hardening`.
 */
import './helpers/isolated-redis-db';
import './helpers/without-step-up';
import './helpers/local-only-env';
import { vehicleFileKey } from './helpers/private-files';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import jwt from 'jsonwebtoken';
import type { AddressInfo } from 'node:net';
import type { OperatorStatus, User as UserRow, UserRole } from '@prisma/client';
import { createApp } from '../src/app';
import { config } from '../src/config';
import prisma from '../src/config/db';
import { withoutAuditedUsers } from './helpers/audited-users';
import {
  ACTIVE_DRIVERS_GEO_KEY,
  driverHeartbeatKey,
  LocationService,
  redis,
} from '../src/utils/redis';
import { asDriverId } from '../src/types/identity';
import { EligibilityService } from '../src/modules/driver/eligibility.service';
import { DriverDocumentValidation } from '../src/modules/driver-document/driver-document.validation';
import { DispatchEligibilityService } from '../src/modules/dispatch/dispatch.service';
import { EligibilitySweepService } from '../src/modules/eligibility/eligibility.sweep';
import { RideService } from '../src/modules/ride/ride.service';
import { ConfigProvider } from '../src/modules/settings/config.provider';
import { rideQueue } from '../src/queues/ride.queue';
import {
  addQualifications,
  addVehicleDocuments,
  verifiedCompliance,
} from './helpers/compliance-fixtures';
import { grantAdminPermissions } from './helpers/admin-permissions';
import { recordPayment } from './helpers/prepay';

/** A user row as the app's Prisma client returns it: `fid` is omitted unless selected. */
type User = Omit<UserRow, 'fid'>;

const RUN = crypto.randomBytes(4).toString('hex');
const DAY = 86_400_000;
const FUTURE = new Date(Date.now() + 365 * DAY);
const RENEWED = new Date(Date.now() + 730 * DAY);
const PAST = new Date(Date.now() - DAY);
const FILE = 'http://localhost:9001/deligo-ride-sharing/vehicle-documents/hardening.pdf';
const PICKUP = { lat: 38.7223, lng: -9.1393 };

let passed = 0;
let seq = 0;
let base = '';
const userIds: string[] = [];
const operatorIds: string[] = [];
const profileIds: string[] = [];
const vehicleIds: string[] = [];

const test = async (name: string, body: () => Promise<void>): Promise<void> => {
  await body();
  passed += 1;
  console.log(`✅ ${name}`);
};

const next = (prefix: string): string => `${prefix}-${RUN}-${++seq}`.toUpperCase();

// ------------------------------------------------------------------------------------- fixtures

const makeUser = async (role: UserRole) => {
  const id = next(role);
  const user = await prisma.user.create({
    data: {
      email: `${id.toLowerCase()}@deligo.test`,
      phone: `+3519${crypto.randomInt(10_000_000, 99_999_999)}`,
      firstName: 'Hard',
      lastName: 'Ening',
      role,
      status: 'ACTIVE',
      isEmailVerified: true,
      referralCode: `H${crypto.randomBytes(5).toString('hex')}`.toUpperCase(),
    },
  });
  userIds.push(user.id);
  if (role === 'ADMIN') await grantAdminPermissions(user.id);
  return user;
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

const call = async (method: string, path: string, token: string, body?: unknown) => {
  const limits = await redis.keys('rl:*');
  if (limits.length > 0) await redis.del(...limits);
  const response = await fetch(`${base}/api/v1${path}`, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = (await response.json()) as any;
  return { status: response.status, body: json, text: JSON.stringify(json) };
};

const expectStatus = (res: { status: number; text: string }, status: number): void =>
  assert.equal(res.status, status, res.text);

const makeOperator = async (status: OperatorStatus = 'APPROVED') => {
  const owner = await makeUser('TVDE_OPERATOR');
  const operator = await prisma.tvdeOperator.create({
    data: {
      userId: owner.id,
      tradingName: next('Operator'),
      imtLicenceNumber: next('IMT-OP'),
      licenceIssuedAt: PAST,
      licenceExpiresAt: FUTURE,
      status,
    },
  });
  operatorIds.push(operator.id);
  return { ...operator, owner, token: await tokenFor(owner) };
};
type Operator = Awaited<ReturnType<typeof makeOperator>>;

const makeVehicle = async (operator: Operator, options: { tvdeEvidence?: boolean } = {}) => {
  const tvde = options.tvdeEvidence !== false;
  const vehicle = await prisma.vehicle.create({
    data: {
      tvdeOperatorId: operator.id,
      vehicleClass: 'ECONOMY',
      vehicleType: 'Sedan',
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
      registrationDocumentUrl: FILE,
      insuranceProvider: next('INSURER'),
      insurancePolicyNumber: next('POLICY'),
      insuranceStartDate: PAST,
      insuranceExpiryDate: FUTURE,
      insuranceDocumentUrl: FILE,
      inspectionType: 'PERIODIC',
      inspectionDate: PAST,
      inspectionExpiryDate: FUTURE,
      inspectionDocumentUrl: FILE,
      ...(tvde
        ? {
            tvdeRegistrationNumber: next('TVDE'),
            tvdeRegistrationDate: PAST,
            tvdeRegistrationExpiryDate: FUTURE,
            tvdeRegistrationEvidenceUrl: FILE,
          }
        : {}),
      approvalStatus: 'APPROVED',
      submittedAt: new Date(),
      approvedAt: new Date(),
      createdById: operator.owner.id,
    },
  });
  vehicleIds.push(vehicle.id);
  if (tvde) await addVehicleDocuments(prisma, vehicle.id, operator.owner.id);
  return vehicle;
};

const makeDriver = async (
  operator: Operator,
  options: { online?: boolean; vehicle?: boolean; qualifications?: boolean } = {},
) => {
  const user = await makeUser('DRIVER');
  const profile = await prisma.driverProfile.create({
    data: {
      userId: user.id,
      kycStatus: 'APPROVED',
      nif: next('NIF'),
      licenseNumber: next('DL'),
      licenseExpiresAt: FUTURE,
      imtDriverRegistrationNumber: next('IMT-DRV'),
      ...verifiedCompliance(),
      currentLatitude: PICKUP.lat,
      currentLongitude: PICKUP.lng,
      isAvailable: false,
    },
  });
  profileIds.push(profile.id);
  await prisma.driverDocument.create({
    data: {
      driverProfileId: profile.id,
      verificationStatus: 'APPROVED',
      drivingLicenseUrl: FILE,
      drivingLicenseExpiresAt: FUTURE,
      nationalIdUrl: FILE,
      driverSelfieUrl: FILE,
      proofOfAddressUrl: FILE,
      taxIdUrl: FILE,
    },
  });
  if (options.qualifications !== false) await addQualifications(prisma, profile.id, user.id);
  const association = await prisma.driverOperatorAssociation.create({
    data: {
      driverProfileId: profile.id,
      tvdeOperatorId: operator.id,
      status: 'ACTIVE',
      initiatedBy: 'OPERATOR',
      requestedById: user.id,
      driverConsentAt: new Date(),
      operatorApprovedAt: new Date(),
      activatedAt: new Date(),
    },
  });

  let vehicleId: string | null = null;
  let assignmentId: string | null = null;
  if (options.vehicle !== false) {
    vehicleId = (await makeVehicle(operator)).id;
    const assignment = await prisma.driverVehicleAssignment.create({
      data: {
        driverProfileId: profile.id,
        vehicleId,
        tvdeOperatorId: operator.id,
        status: 'ACTIVE',
        assignedById: operator.owner.id,
        assignedAt: new Date(),
        activatedAt: new Date(),
      },
    });
    assignmentId = assignment.id;
  }

  const driver = {
    userId: user.id,
    user,
    profileId: profile.id,
    nif: profile.nif!,
    licenseNumber: profile.licenseNumber!,
    imtNumber: profile.imtDriverRegistrationNumber!,
    associationId: association.id,
    vehicleId: vehicleId!,
    assignmentId: assignmentId!,
  };
  if (options.online) await goOnline(driver.userId);
  return driver;
};

const goOnline = async (userId: string): Promise<void> => {
  const profile = await prisma.driverProfile.update({
    where: { userId },
    data: { isAvailable: true },
    select: { id: true },
  });
  await LocationService.updateDriverLocation(asDriverId(profile.id), PICKUP.lng, PICKUP.lat);
};

const isOnline = async (userId: string): Promise<boolean> => {
  const profile = await prisma.driverProfile.findUniqueOrThrow({ where: { userId } });
  const inGeo = await LocationService.hasDriver(asDriverId(profile.id));
  assert.equal(profile.isAvailable, inGeo, 'database and Redis agree about availability');
  return inGeo;
};

/** Re-evaluation runs after the response, so give it a moment to land. */
const eventually = async (assertion: () => Promise<void>): Promise<void> => {
  const deadline = Date.now() + 5000;
  for (;;) {
    try {
      return await assertion();
    } catch (err) {
      if (Date.now() > deadline) throw err;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
};

const expectOffline = (userId: string): Promise<void> =>
  eventually(async () => assert.equal(await isOnline(userId), false, 'still online'));

/** Resolves once another transaction on this database is waiting for a row lock. */
const lockWaiter = (): Promise<void> =>
  eventually(async () => {
    const [row] = await prisma.$queryRaw<{ waiting: bigint }[]>`
      SELECT count(*)::bigint AS waiting FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock'
    `;
    assert.ok(Number(row.waiting) > 0, 'no transaction is waiting for a lock');
  });

const reasonCodes = async (userId: string): Promise<string[]> =>
  (await EligibilityService.evaluateOne(prisma, userId)).reasonCodes;

const cleanup = async (): Promise<void> => {
  const driver = { driverProfileId: { in: profileIds } };
  await prisma.payment.deleteMany({
    where: { ride: { is: { customerProfile: { userId: { in: userIds } } } } },
  });
  await prisma.ride.deleteMany({ where: { customerProfile: { userId: { in: userIds } } } });
  await prisma.driverVehicleAssignmentHistory.deleteMany({
    where: { assignment: { is: { tvdeOperatorId: { in: operatorIds } } } },
  });
  await prisma.driverVehicleAssignment.deleteMany({
    where: { tvdeOperatorId: { in: operatorIds } },
  });
  await prisma.driverOperatorAssociationHistory.deleteMany({
    where: { association: { is: driver } },
  });
  await prisma.driverOperatorAssociation.deleteMany({ where: driver });
  await prisma.vehicleHistory.deleteMany({ where: { vehicleId: { in: vehicleIds } } });
  await prisma.vehicleDocument.deleteMany({ where: { vehicleId: { in: vehicleIds } } });
  await prisma.vehicle.deleteMany({ where: { id: { in: vehicleIds } } });
  await prisma.driverDocumentRecord.deleteMany({ where: driver });
  await prisma.driverDocument.deleteMany({ where: driver });
  await prisma.driverRegistration.deleteMany({ where: driver });
  await prisma.driverProfile.deleteMany({ where: { id: { in: profileIds } } });
  await prisma.operatorAuditLog.deleteMany({ where: { tvdeOperatorId: { in: operatorIds } } });
  await prisma.operatorLicenceRenewal.deleteMany({
    where: { tvdeOperatorId: { in: operatorIds } },
  });
  await prisma.operatorMember.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.tvdeOperator.deleteMany({ where: { id: { in: operatorIds } } });
  await prisma.notification.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.session.deleteMany({ where: { userId: { in: userIds } } });
  const removable = await withoutAuditedUsers(prisma, userIds);
  await prisma.user.deleteMany({ where: { id: { in: removable } } });
  if (profileIds.length > 0) await redis.zrem(ACTIVE_DRIVERS_GEO_KEY, ...profileIds);
};

// ---------------------------------------------------------------------------------------- tests

async function run(): Promise<void> {
  const server = http.createServer(createApp());
  await new Promise<void>((resolve) => server.listen(0, resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const admin = await makeUser('ADMIN');
    const adminToken = await tokenFor(admin);
    const customerUser = await makeUser('CUSTOMER');
    const customer = await prisma.customerProfile.create({ data: { userId: customerUser.id } });
    const customerToken = await tokenFor(customerUser);

    // ------------------------------------------------------------------ C1
    await test('C1: ride search returns only public Driver and Vehicle fields', async () => {
      const operator = await makeOperator();
      const driver = await makeDriver(operator, { online: true });
      const vehicle = await prisma.vehicle.findUniqueOrThrow({ where: { id: driver.vehicleId } });

      const res = await call('POST', '/rides/search', customerToken, {
        pickupLat: PICKUP.lat,
        pickupLng: PICKUP.lng,
      });
      expectStatus(res, 200);
      const entry = res.body.data.find((row: any) => row.userId === driver.userId);
      assert.ok(entry, res.text);
      assert.deepEqual(Object.keys(entry).sort(), [
        'averageRating',
        'currentLatitude',
        'currentLongitude',
        'distanceKm',
        'user',
        'userId',
        'vehicle',
      ]);
      assert.deepEqual(Object.keys(entry.user).sort(), ['firstName', 'lastName']);
      assert.deepEqual(Object.keys(entry.vehicle).sort(), [
        'brand',
        'color',
        'licensePlate',
        'model',
        'vehicleClass',
        'vehicleType',
      ]);
      for (const secret of [
        driver.nif,
        driver.licenseNumber,
        driver.imtNumber,
        driver.user.email!,
        driver.user.phone!,
        vehicle.vin!,
        vehicle.insuranceProvider!,
        vehicle.insurancePolicyNumber!,
        operator.id,
        FILE,
      ]) {
        assert.ok(!res.text.includes(secret), `leaked ${secret}`);
      }
      await LocationService.removeDriver(asDriverId(driver.profileId));
    });

    // ------------------------------------------------------------------ H1
    await test('H1: a licence renewal waits for Admin approval and is audited', async () => {
      const operator = await makeOperator();
      const driver = await makeDriver(operator);
      await prisma.tvdeOperator.update({
        where: { id: operator.id },
        data: { licenceExpiresAt: PAST },
      });
      await EligibilityService.observeDriverByProfileId(driver.profileId, 'OPERATOR_CHANGE');
      assert.ok((await reasonCodes(driver.userId)).includes('OPERATOR_LICENCE_EXPIRED'));

      const first = await call('PATCH', '/operator/licence', operator.token, {
        licenceExpiresAt: FUTURE.toISOString(),
      });
      expectStatus(first, 202);
      const second = await call('PATCH', '/operator/licence', operator.token, {
        licenceExpiresAt: RENEWED.toISOString(),
      });
      expectStatus(second, 202);

      const row = () => prisma.tvdeOperator.findUniqueOrThrow({ where: { id: operator.id } });
      assert.equal((await row()).licenceExpiresAt?.getTime(), PAST.getTime(), 'not applied yet');
      const requests = await prisma.operatorLicenceRenewal.findMany({
        where: { tvdeOperatorId: operator.id },
        orderBy: { submittedAt: 'asc' },
      });
      assert.deepEqual(
        requests.map((request) => request.status),
        ['SUPERSEDED', 'PENDING'],
      );

      const forbidden = await call(
        'PATCH',
        `/kyc/operators/licence-renewals/${requests[1].id}/review`,
        operator.token,
        { decision: 'APPROVED' },
      );
      expectStatus(forbidden, 403);

      const pending = await call('GET', '/kyc/operators/licence-renewals', adminToken);
      expectStatus(pending, 200);
      assert.ok(pending.text.includes(requests[1].id), pending.text);

      const approved = await call(
        'PATCH',
        `/kyc/operators/licence-renewals/${requests[1].id}/review`,
        adminToken,
        { decision: 'APPROVED', reason: 'Renewed licence checked' },
      );
      expectStatus(approved, 200);
      assert.equal((await row()).licenceExpiresAt?.getTime(), RENEWED.getTime());

      await eventually(async () => {
        const eligibility = await prisma.driverEligibility.findUniqueOrThrow({
          where: { driverProfileId: driver.profileId },
        });
        assert.equal(eligibility.status, 'ELIGIBLE', 'the Operator drivers were re-evaluated');
      });

      const actions = await prisma.operatorAuditLog.findMany({
        where: { tvdeOperatorId: operator.id },
      });
      assert.equal(
        actions.filter((entry) => entry.action === 'LICENCE_RENEWAL_SUBMITTED').length,
        2,
      );
      assert.equal(
        actions.filter((entry) => entry.action === 'LICENCE_RENEWAL_APPROVED').length,
        1,
      );

      const again = await call(
        'PATCH',
        `/kyc/operators/licence-renewals/${requests[1].id}/review`,
        adminToken,
        { decision: 'APPROVED' },
      );
      expectStatus(again, 409);
    });

    await test('H1: a rejected renewal changes nothing', async () => {
      const operator = await makeOperator();
      expectStatus(
        await call('PATCH', '/operator/licence', operator.token, {
          licenceExpiresAt: RENEWED.toISOString(),
        }),
        202,
      );
      const request = await prisma.operatorLicenceRenewal.findFirstOrThrow({
        where: { tvdeOperatorId: operator.id },
      });
      expectStatus(
        await call('PATCH', `/kyc/operators/licence-renewals/${request.id}/review`, adminToken, {
          decision: 'REJECTED',
          rejectionReason: 'Certificate is unreadable',
        }),
        200,
      );
      const row = await prisma.tvdeOperator.findUniqueOrThrow({ where: { id: operator.id } });
      assert.equal(row.licenceExpiresAt?.getTime(), FUTURE.getTime());
    });

    await test('H1: a non-approved Operator cannot request or receive a renewal', async () => {
      for (const status of ['SUSPENDED', 'UNDER_REVIEW'] as const) {
        const operator = await makeOperator(status);
        const res = await call('PATCH', '/operator/licence', operator.token, {
          licenceExpiresAt: RENEWED.toISOString(),
        });
        expectStatus(res, 403);
        assert.equal(
          await prisma.operatorLicenceRenewal.count({ where: { tvdeOperatorId: operator.id } }),
          0,
        );
      }

      const operator = await makeOperator();
      expectStatus(
        await call('PATCH', '/operator/licence', operator.token, {
          licenceExpiresAt: RENEWED.toISOString(),
        }),
        202,
      );
      await prisma.tvdeOperator.update({
        where: { id: operator.id },
        data: { status: 'SUSPENDED' },
      });
      const request = await prisma.operatorLicenceRenewal.findFirstOrThrow({
        where: { tvdeOperatorId: operator.id },
      });
      const res = await call(
        'PATCH',
        `/kyc/operators/licence-renewals/${request.id}/review`,
        adminToken,
        { decision: 'APPROVED' },
      );
      expectStatus(res, 409);
    });

    // ------------------------------------------------------------------ H2
    const assertClosed = async (
      driver: { assignmentId: string; userId: string },
      fromStatus: 'ACTIVE' | 'SUSPENDED' = 'ACTIVE',
    ) => {
      const assignment = await prisma.driverVehicleAssignment.findUniqueOrThrow({
        where: { id: driver.assignmentId },
        include: { history: true },
      });
      assert.equal(assignment.status, 'TERMINATED');
      assert.ok(assignment.terminatedAt && assignment.terminationReason);
      const closure = assignment.history.find((entry) => entry.action === 'TERMINATED');
      assert.ok(closure, 'the closure is recorded in the history');
      assert.equal(closure.fromStatus, fromStatus);
      assert.equal((closure.metadata as { cause?: string }).cause, 'ASSOCIATION_CHANGE');
      await expectOffline(driver.userId);
    };

    const assignmentStatus = async (assignmentId: string) =>
      (await prisma.driverVehicleAssignment.findUniqueOrThrow({ where: { id: assignmentId } }))
        .status;

    const withTerminationConfirmation = async (required: boolean, body: () => Promise<void>) => {
      ConfigProvider.setOverride('associations.termination.confirmation_required', required);
      try {
        await body();
      } finally {
        ConfigProvider.clearOverrides();
      }
    };

    type TerminationParty = 'OPERATOR' | 'DRIVER';
    const terminationStep = async (
      party: TerminationParty,
      step: 'termination-request' | 'termination-confirm',
      operator: Operator,
      driver: Awaited<ReturnType<typeof makeDriver>>,
    ) => {
      const root = party === 'OPERATOR' ? '/operator' : '/drivers/me';
      const token = party === 'OPERATOR' ? operator.token : await tokenFor(driver.user);
      expectStatus(
        await call('PATCH', `${root}/associations/${driver.associationId}/${step}`, token, {
          reason: 'Termination for the hardening test',
        }),
        200,
      );
    };

    await test('H2: suspending an association terminates the assignment and frees both', async () => {
      const operator = await makeOperator();
      const driver = await makeDriver(operator, { online: true });
      expectStatus(
        await call(
          'PATCH',
          `/operator/associations/${driver.associationId}/suspend`,
          operator.token,
          { reason: 'Suspended for the hardening test' },
        ),
        200,
      );
      await assertClosed(driver);

      const replacement = await makeDriver(operator, { vehicle: false });
      const res = await call('POST', '/operator/assignments', operator.token, {
        driverProfileId: replacement.profileId,
        vehicleId: driver.vehicleId,
      });
      expectStatus(res, 201);
    });

    await test('H2: an Admin termination closes the assignment too', async () => {
      const operator = await makeOperator();
      const driver = await makeDriver(operator, { online: true });
      expectStatus(
        await call('PATCH', `/associations/${driver.associationId}/terminate`, adminToken, {
          reason: 'Terminated for the hardening test',
        }),
        200,
      );
      await assertClosed(driver);
    });

    await test('H2: an Admin suspension closes the assignment too', async () => {
      const operator = await makeOperator();
      const driver = await makeDriver(operator, { online: true });
      expectStatus(
        await call('PATCH', `/associations/${driver.associationId}/suspend`, adminToken, {
          reason: 'Suspended for the hardening test',
        }),
        200,
      );
      await assertClosed(driver);
    });

    await test('H2: a direct termination by either party closes the assignment', async () => {
      await withTerminationConfirmation(false, async () => {
        for (const party of ['OPERATOR', 'DRIVER'] as const) {
          const operator = await makeOperator();
          const driver = await makeDriver(operator, { online: true });
          await terminationStep(party, 'termination-request', operator, driver);
          await assertClosed(driver);
        }
      });
    });

    await test('H2: a confirmed termination closes the assignment on confirmation', async () => {
      await withTerminationConfirmation(true, async () => {
        for (const [requester, confirmer] of [
          ['OPERATOR', 'DRIVER'],
          ['DRIVER', 'OPERATOR'],
        ] as const) {
          const operator = await makeOperator();
          const driver = await makeDriver(operator, { online: true });
          await terminationStep(requester, 'termination-request', operator, driver);
          assert.equal(await assignmentStatus(driver.assignmentId), 'ACTIVE');
          await terminationStep(confirmer, 'termination-confirm', operator, driver);
          await assertClosed(driver);
        }
      });
    });

    await test('H2: an association exit closes a SUSPENDED assignment', async () => {
      const operator = await makeOperator();
      const driver = await makeDriver(operator);
      expectStatus(
        await call(
          'PATCH',
          `/operator/assignments/${driver.assignmentId}/suspend`,
          operator.token,
          { reason: 'Suspended for the hardening test' },
        ),
        200,
      );
      assert.equal(await assignmentStatus(driver.assignmentId), 'SUSPENDED');
      expectStatus(
        await call('PATCH', `/associations/${driver.associationId}/terminate`, adminToken, {
          reason: 'Terminated for the hardening test',
        }),
        200,
      );
      await assertClosed(driver, 'SUSPENDED');

      const replacement = await makeDriver(operator, { vehicle: false });
      const res = await call('POST', '/operator/assignments', operator.token, {
        driverProfileId: replacement.profileId,
        vehicleId: driver.vehicleId,
      });
      expectStatus(res, 201);
    });

    // The two tests below hold row locks in the same order as the association service and start an
    // assignment in between, so a lock-order inversion deadlocks every time rather than by chance.
    await test('H2: creating an assignment during an association exit does not deadlock', async () => {
      const operator = await makeOperator();
      const driver = await makeDriver(operator, { vehicle: false });
      const vehicle = await makeVehicle(operator);

      let creating!: ReturnType<typeof call>;
      await prisma.$transaction(async (tx) => {
        // Exit paths write the association, then the Driver.
        await tx.driverOperatorAssociation.update({
          where: { id: driver.associationId },
          data: {
            status: 'SUSPENDED',
            previousStatus: 'ACTIVE',
            suspendedAt: new Date(),
            suspensionReason: 'Suspended for the hardening test',
          },
        });
        creating = call('POST', '/operator/assignments', operator.token, {
          driverProfileId: driver.profileId,
          vehicleId: vehicle.id,
        });
        await lockWaiter();
        await tx.driverProfile.update({
          where: { id: driver.profileId },
          data: { isAvailable: false },
        });
      });

      const res = await creating;
      expectStatus(res, 409);
      assert.equal(res.body.code, 'ASSIGNMENT_DRIVER_NOT_ELIGIBLE', res.text);
    });

    await test('H2: creating an assignment during a reinstatement does not deadlock', async () => {
      const operator = await makeOperator();
      const driver = await makeDriver(operator, { vehicle: false });
      const vehicle = await makeVehicle(operator);
      await prisma.driverOperatorAssociation.update({
        where: { id: driver.associationId },
        data: {
          status: 'SUSPENDED',
          previousStatus: 'ACTIVE',
          suspendedAt: new Date(),
          suspensionReason: 'Suspended for the hardening test',
        },
      });

      let creating!: ReturnType<typeof call>;
      await prisma.$transaction(async (tx) => {
        // Activation paths lock the Driver, then write the association.
        await tx.$queryRaw`
          SELECT 1 FROM "driver_profiles" WHERE "id" = ${driver.profileId} FOR NO KEY UPDATE
        `;
        creating = call('POST', '/operator/assignments', operator.token, {
          driverProfileId: driver.profileId,
          vehicleId: vehicle.id,
        });
        await lockWaiter();
        await tx.driverOperatorAssociation.update({
          where: { id: driver.associationId },
          data: {
            status: 'ACTIVE',
            previousStatus: null,
            suspendedAt: null,
            suspensionReason: null,
          },
        });
      });

      expectStatus(await creating, 201);
    });

    // An exit writes the association, then the Driver, then closes the assignment. The request is
    // sent once the exit holds the first two, so a write that touches the assignment before the
    // Driver deadlocks against the exit every time. Locking in the exit's order makes the request
    // wait first and then find the assignment already closed.
    const sendDuringExit = async (
      driver: Awaited<ReturnType<typeof makeDriver>>,
      send: () => ReturnType<typeof call>,
    ): Promise<Awaited<ReturnType<typeof call>>> => {
      let pending!: ReturnType<typeof call>;
      await prisma.$transaction(async (tx) => {
        await tx.driverOperatorAssociation.update({
          where: { id: driver.associationId },
          data: {
            status: 'SUSPENDED',
            previousStatus: 'ACTIVE',
            suspendedAt: new Date(),
            suspensionReason: 'Suspended for the hardening test',
          },
        });
        await tx.driverProfile.update({
          where: { id: driver.profileId },
          data: { isAvailable: false },
        });
        pending = send();
        await lockWaiter();
        await tx.driverVehicleAssignment.updateMany({
          where: { id: driver.assignmentId, status: 'ACTIVE' },
          data: {
            status: 'TERMINATED',
            terminatedAt: new Date(),
            terminationReason: 'Association suspended for the hardening test',
          },
        });
      });
      return pending;
    };

    for (const action of ['suspend', 'terminate'] as const) {
      await test(`H2: ${action} of an assignment during an association exit does not deadlock`, async () => {
        const operator = await makeOperator();
        const driver = await makeDriver(operator);
        const res = await sendDuringExit(driver, () =>
          call('PATCH', `/operator/assignments/${driver.assignmentId}/${action}`, operator.token, {
            reason: 'Raced with an association exit',
          }),
        );
        expectStatus(res, 409);
        assert.equal(res.body.code, 'ASSIGNMENT_INVALID_STATE', res.text);
      });
    }

    await test('H2: changing the Driver of an assignment during an association exit does not deadlock', async () => {
      const operator = await makeOperator();
      const driver = await makeDriver(operator);
      const replacement = await makeDriver(operator, { vehicle: false });
      const res = await sendDuringExit(driver, () =>
        call('POST', `/operator/assignments/${driver.assignmentId}/change`, operator.token, {
          driverProfileId: replacement.profileId,
          reason: 'Raced with an association exit',
        }),
      );
      expectStatus(res, 409);
      assert.equal(res.body.code, 'ASSIGNMENT_INVALID_STATE', res.text);
    });

    // ------------------------------------------------------------------ H3
    await test('H3: editing an approved Vehicle demotes it and takes the Driver offline', async () => {
      const operator = await makeOperator();
      const driver = await makeDriver(operator, { online: true });
      assert.equal(await isOnline(driver.userId), true);

      const res = await call('PATCH', `/operator/vehicles/${driver.vehicleId}`, operator.token, {
        color: 'Black',
      });
      expectStatus(res, 200);
      const vehicle = await prisma.vehicle.findUniqueOrThrow({ where: { id: driver.vehicleId } });
      assert.equal(vehicle.approvalStatus, 'PENDING_REVIEW');
      await expectOffline(driver.userId);
    });

    await test('H3: replacing an approved Vehicle document takes the Driver offline', async () => {
      const operator = await makeOperator();
      const driver = await makeDriver(operator, { online: true });
      const res = await call(
        'POST',
        `/operator/vehicles/${driver.vehicleId}/documents`,
        operator.token,
        {
          category: 'INSURANCE_CERTIFICATE',
          documentNumber: next('POL'),
          storageKey: vehicleFileKey(operator.id, 'insurance-v2'),
          issuedAt: PAST.toISOString(),
          expiresAt: FUTURE.toISOString(),
        },
      );
      assert.ok(res.status < 300, res.text);
      await expectOffline(driver.userId);
    });

    await test('H3: the sweep restricts Drivers whose dates lapsed with no other event', async () => {
      const licenceOperator = await makeOperator();
      const byLicence = await makeDriver(licenceOperator, { online: true });
      const operator = await makeOperator();
      const byCertificate = await makeDriver(operator, { online: true });
      const byCriminalRecord = await makeDriver(operator, { online: true });
      const byContract = await makeDriver(operator, { online: true });
      const byOverride = await makeDriver(operator, { online: true });
      const untouched = await makeDriver(operator, { online: true });
      const all = [byLicence, byCertificate, byCriminalRecord, byContract, byOverride];

      const soon = new Date(Date.now() + 2500);
      await prisma.tvdeOperator.update({
        where: { id: licenceOperator.id },
        data: { licenceExpiresAt: soon },
      });
      await prisma.driverDocumentRecord.updateMany({
        where: { driverProfileId: byCertificate.profileId, type: 'CMTVDE' },
        data: { expiresAt: soon },
      });
      await prisma.driverProfile.update({
        where: { id: byCriminalRecord.profileId },
        data: { criminalRecordValidUntil: soon },
      });
      await prisma.driverOperatorAssociation.update({
        where: { id: byContract.associationId },
        data: {
          contractRequired: true,
          contractStatus: 'ACTIVE',
          contractEndDate: soon,
        },
      });
      // A lapsing exemption for a Vehicle document that is already out of date.
      await prisma.vehicle.update({
        where: { id: byOverride.vehicleId },
        data: { insuranceExpiryDate: PAST },
      });
      await prisma.vehicleDocument.updateMany({
        where: { vehicleId: byOverride.vehicleId, category: 'INSURANCE_CERTIFICATE' },
        data: { expiresAt: PAST },
      });
      await prisma.driverEligibilityOverride.create({
        data: {
          driverProfileId: byOverride.profileId,
          kind: 'EXEMPTION',
          reason: 'Temporary exemption for the hardening test',
          reasonCodes: ['VEHICLE_DOCUMENT_EXPIRED'],
          expiresAt: soon,
        },
      });
      await EligibilityService.observeDriverProfiles(
        [...all, untouched].map((driver) => driver.profileId),
        'MANUAL_CHECK',
      );
      for (const [index, driver] of all.entries()) {
        assert.equal(await isOnline(driver.userId), true, `driver ${index} should start online`);
      }

      await new Promise((resolve) => setTimeout(resolve, soon.getTime() - Date.now() + 500));
      await EligibilitySweepService.run();

      for (const [index, driver] of all.entries()) {
        assert.equal(await isOnline(driver.userId), false, `driver ${index} is still online`);
        assert.ok(
          await prisma.driverEligibilityHistory.findFirst({
            where: { driverProfileId: driver.profileId, eligible: false },
          }),
        );
      }
      assert.equal(await isOnline(untouched.userId), true);
      await LocationService.removeDriver(asDriverId(untouched.profileId));
    });

    // ------------------------------------------------------------------ H4
    await test('H4: Group 2 and CMTVDE need a current verified certificate', async () => {
      const operator = await makeOperator();
      const driver = await makeDriver(operator, { qualifications: false });
      let codes = await reasonCodes(driver.userId);
      assert.ok(codes.includes('GROUP_2_QUALIFICATION_INVALID'), codes.join());
      assert.ok(codes.includes('CMTVDE_CERTIFICATE_INVALID'), codes.join());

      await addQualifications(prisma, driver.profileId, driver.userId);
      assert.deepEqual(await reasonCodes(driver.userId), []);

      await prisma.driverDocumentRecord.updateMany({
        where: { driverProfileId: driver.profileId, type: 'CMTVDE' },
        data: { expiresAt: PAST },
      });
      codes = await reasonCodes(driver.userId);
      assert.deepEqual(codes, ['CMTVDE_CERTIFICATE_INVALID']);

      const submission = {
        documentType: 'CMTVDE',
        files: [{ role: 'SINGLE', storageKey: 'private/driver-documents/a/b.pdf' }],
      };
      const missingDates = DriverDocumentValidation.submit.body.safeParse(submission);
      assert.equal(missingDates.success, false);
      const paths = missingDates.error.issues.map((issue) => issue.path.join('.'));
      assert.ok(paths.includes('issuedAt') && paths.includes('expiresAt'), paths.join());
    });

    await test('H4: only an Admin verifies the criminal record and IMT registration', async () => {
      const operator = await makeOperator();
      const driver = await makeDriver(operator, { online: true });
      const path = `/admin/driver-eligibility/${driver.profileId}/compliance`;

      expectStatus(
        await call('PATCH', path, operator.token, { criminalRecordStatus: 'NOT_REQUIRED' }),
        403,
      );
      expectStatus(await call('PATCH', path, adminToken, { criminalRecordStatus: 'VALID' }), 422);
      expectStatus(await call('PATCH', path, adminToken, {}), 422);

      expectStatus(
        await call('PATCH', path, adminToken, { criminalRecordStatus: 'REJECTED' }),
        200,
      );
      assert.ok((await reasonCodes(driver.userId)).includes('CRIMINAL_RECORD_CHECK_REQUIRED'));
      assert.equal(await isOnline(driver.userId), false, 're-evaluated at once');

      expectStatus(await call('PATCH', path, adminToken, { imtRegistrationExpiresAt: null }), 200);
      assert.ok((await reasonCodes(driver.userId)).includes('IMT_REGISTRATION_INVALID'));

      const res = await call('PATCH', path, adminToken, {
        criminalRecordStatus: 'VALID',
        criminalRecordValidUntil: FUTURE.toISOString(),
        imtRegistrationExpiresAt: FUTURE.toISOString(),
      });
      expectStatus(res, 200);
      assert.deepEqual(await reasonCodes(driver.userId), []);

      const detail = await call('GET', `/admin/driver-eligibility/${driver.profileId}`, adminToken);
      expectStatus(detail, 200);
      assert.deepEqual(detail.body.data.compliance, res.body.data.compliance);
      assert.equal(detail.body.data.compliance.criminalRecordStatus, 'VALID');
      assert.equal(detail.body.data.compliance.imtRegistrationExpiresAt, FUTURE.toISOString());

      const operatorDetail = await call(
        'GET',
        `/operator/driver-eligibility/${driver.profileId}`,
        operator.token,
      );
      expectStatus(operatorDetail, 200);
      assert.equal('compliance' in operatorDetail.body.data, false, 'Admin only');

      assert.equal(
        await prisma.driverEligibilityAudit.count({
          where: { driverProfileId: driver.profileId, action: 'COMPLIANCE_VERIFIED' },
        }),
        3,
      );
    });

    await test('H4: a new IMT number drops the verification of the old one', async () => {
      const user = await makeUser('DRIVER');
      const profile = await prisma.driverProfile.create({
        data: {
          userId: user.id,
          kycStatus: 'PENDING_DOCS',
          imtDriverRegistrationNumber: next('IMT-DRV'),
          imtRegistrationExpiresAt: FUTURE,
        },
      });
      profileIds.push(profile.id);
      const token = await tokenFor(user);
      const save = (imtDriverRegistrationNumber: string) =>
        call('PUT', '/driver-registrations/me', token, { imtDriverRegistrationNumber });
      const verifiedUntil = async () =>
        (await prisma.driverProfile.findUniqueOrThrow({ where: { id: profile.id } }))
          .imtRegistrationExpiresAt;

      expectStatus(await save(profile.imtDriverRegistrationNumber!), 200);
      assert.equal((await verifiedUntil())?.getTime(), FUTURE.getTime(), 'same number kept');
      expectStatus(await save(next('IMT-NEW')), 200);
      assert.equal(await verifiedUntil(), null);
    });

    // ------------------------------------------------------------------ H5
    await test('H5: a Vehicle without TVDE evidence cannot be approved, assigned or used', async () => {
      const operator = await makeOperator();
      const driver = await makeDriver(operator, { vehicle: false });
      const vehicle = await makeVehicle(operator, { tvdeEvidence: false });

      const assign = await call('POST', '/operator/assignments', operator.token, {
        driverProfileId: driver.profileId,
        vehicleId: vehicle.id,
      });
      expectStatus(assign, 409);
      assert.ok(assign.text.includes('TVDE'), assign.text);

      await prisma.driverVehicleAssignment.create({
        data: {
          driverProfileId: driver.profileId,
          vehicleId: vehicle.id,
          tvdeOperatorId: operator.id,
          status: 'ACTIVE',
          assignedById: operator.owner.id,
          activatedAt: new Date(),
        },
      });
      const eligibility = await EligibilityService.evaluateOne(prisma, driver.userId);
      assert.equal(eligibility.eligible, false);
      assert.ok(
        JSON.stringify(eligibility.canonicalReasons).includes('TVDE_REGISTRATION_EVIDENCE'),
        JSON.stringify(eligibility.canonicalReasons),
      );

      await prisma.vehicle.update({
        where: { id: vehicle.id },
        data: { approvalStatus: 'PENDING_REVIEW' },
      });
      const review = await call('PATCH', `/vehicles/${vehicle.id}/review`, adminToken, {
        decision: 'APPROVED',
      });
      expectStatus(review, 400);
      assert.ok(review.text.includes('TVDE'), review.text);
    });

    // ------------------------------------------------------------------ M4 / M6 / M8 / M11
    await test('M4: a Driver who stops reporting leaves the search on their own', async () => {
      const operator = await makeOperator();
      const crashed = await makeDriver(operator, { online: true });
      const alive = await makeDriver(operator, { online: true });
      await redis.del(driverHeartbeatKey(asDriverId(crashed.profileId)));

      const nearby = await LocationService.findNearbyDrivers(PICKUP.lng, PICKUP.lat);
      assert.ok(nearby.includes(asDriverId(alive.profileId)));
      assert.ok(!nearby.includes(asDriverId(crashed.profileId)));
      assert.equal(await LocationService.hasDriver(asDriverId(crashed.profileId)), false);
      await LocationService.removeDriver(asDriverId(alive.profileId));
    });

    await test('M6: a Driver can only accept a ride dispatch offered to them', async () => {
      const operator = await makeOperator();
      const driver = await makeDriver(operator, { online: true });
      const ride = await prisma.ride.create({
        data: {
          rideReference: `RIDE-TEST-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
          customerId: customer.id,
          vehicleType: 'Sedan',
          pickupAddress: 'A',
          pickupLatitude: PICKUP.lat,
          pickupLongitude: PICKUP.lng,
          dropoffAddress: 'B',
          dropoffLatitude: 38.7678,
          dropoffLongitude: -9.099,
          estimatedFare: 10,
          status: 'REQUESTED',
        },
      });
      await recordPayment(ride.id);
      await assert.rejects(RideService.acceptRide(driver.userId, ride.id), /not offered to you/);
      await DispatchEligibilityService.recordOffers(ride.id, [driver.userId]);
      const accepted = await RideService.acceptRide(driver.userId, ride.id);
      assert.equal(accepted.status, 'DRIVER_ASSIGNED');
      await LocationService.removeDriver(asDriverId(driver.profileId));
    });

    await test('M8: a Fleet Manager permission change is audited', async () => {
      const operator = await makeOperator();
      const manager = await makeUser('FLEET_MANAGER');
      const member = await prisma.operatorMember.create({
        data: { tvdeOperatorId: operator.id, userId: manager.id, permissions: ['DRIVER_VIEW'] },
      });
      expectStatus(
        await call('PATCH', `/operator/members/${member.id}/permissions`, operator.token, {
          permissions: ['ASSOCIATION_MANAGE', 'CONTRACT_UPLOAD', 'CONTRACT_ACCEPT'],
        }),
        200,
      );
      assert.equal(
        await prisma.operatorAuditLog.count({
          where: { tvdeOperatorId: operator.id, action: 'MEMBER_PERMISSIONS_CHANGED' },
        }),
        1,
      );
    });

    await test("M11: reading another Operator's Vehicle writes nothing to it", async () => {
      const owner = await makeOperator();
      const other = await makeOperator();
      const vehicle = await makeVehicle(owner);
      await prisma.vehicle.update({
        where: { id: vehicle.id },
        data: { insuranceExpiryDate: PAST },
      });
      const res = await call('GET', `/operator/vehicles/${vehicle.id}`, other.token);
      assert.ok([403, 404].includes(res.status), res.text);
      const after = await prisma.vehicle.findUniqueOrThrow({ where: { id: vehicle.id } });
      assert.equal(after.approvalStatus, 'APPROVED');
    });

    console.log(`\n${passed} Parts 6-10 hardening tests passed`);
  } finally {
    await cleanup();
    server.close();
    await rideQueue.close();
    await prisma.$disconnect();
    redis.disconnect();
  }
}

run().then(
  () => process.exit(0),
  (err) => {
    console.error('❌ Parts 6-10 hardening tests failed:', err);
    process.exit(1);
  },
);
