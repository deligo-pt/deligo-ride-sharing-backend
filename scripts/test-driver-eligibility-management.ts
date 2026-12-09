/**
 * Part 9 — Driver Eligibility Management integration suite.
 *
 * Runs against the local disposable development database with all migrations applied. It exercises
 * the management layer directly (service + access + validation), so it does not need an HTTP server
 * or Redis:
 *
 *  - admin list/detail/history/audit/recheck
 *  - Operator scoping and DRIVER_VIEW permission
 *  - manual BLOCK override, duplicate conflict, revoke and expiry
 *  - EXEMPTION allow-list and effect on the eligibility verdict
 *  - automatic re-evaluation after an assignment is suspended
 *  - append-only history and management audit
 *
 * Run `npm run test:driver-eligibility-management`.
 */
import { network } from './helpers/local-only-env';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import prisma from '../src/config/db';
import { EligibilityService } from '../src/modules/driver/eligibility.service';
import { EligibilityManagementService } from '../src/modules/eligibility/eligibility.service';
import { EligibilityAccess } from '../src/modules/eligibility/eligibility.access';
import { EligibilityValidation } from '../src/modules/eligibility/eligibility.validation';
import { AssignmentService } from '../src/modules/assignment/assignment.service';
import { AppError } from '../src/utils/errors';

const RUN = crypto.randomBytes(4).toString('hex');
const FUTURE = new Date(Date.now() + 365 * 86_400_000);
const PAST = new Date(Date.now() - 86_400_000);
const ISSUED = new Date('2020-01-01T00:00:00.000Z');
const DOC_URL = 'http://localhost:9001/deligo/part9-doc.pdf';
let seq = 0;
let passed = 0;

const test = async (name: string, fn: () => Promise<void>): Promise<void> => {
  await fn();
  passed += 1;
  console.log(`PASS ${name}`);
};

const next = (prefix: string): string => `${prefix}-${RUN}-${++seq}`;
const email = (label: string): string => `p9.${RUN}.${label}.${++seq}@deligo.test`;

interface Actor {
  id: string;
  role: string;
}

interface OperatorFixture {
  user: { id: string; role: string };
  operator: { id: string };
}

interface DriverFixture {
  userId: string;
  profileId: string;
  associationId: string | null;
}

const makeUser = async (
  label: string,
  role: 'DRIVER' | 'TVDE_OPERATOR' | 'FLEET_MANAGER' | 'ADMIN',
) =>
  prisma.user.create({
    data: {
      email: email(label),
      role,
      status: 'ACTIVE',
      isEmailVerified: true,
      referralCode: `P9${RUN}${String(++seq).toUpperCase()}`,
    },
    select: { id: true, email: true, role: true },
  });

const makeOperator = async (label: string): Promise<OperatorFixture> => {
  const user = await makeUser(label, 'TVDE_OPERATOR');
  const operator = await prisma.tvdeOperator.create({
    data: {
      userId: user.id,
      tradingName: `Part 9 ${label}`,
      legalCompanyName: `Part 9 ${label} Lda`,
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

interface DriverOptions {
  operatorId?: string;
  licenceExpiresAt?: Date;
  documentExpiresAt?: Date;
  withDocuments?: boolean;
}

const makeDriver = async (label: string, options: DriverOptions = {}): Promise<DriverFixture> => {
  const user = await makeUser(label, 'DRIVER');
  const profile = await prisma.driverProfile.create({
    data: {
      userId: user.id,
      kycStatus: 'APPROVED',
      licenseNumber: next('DL'),
      licenseExpiresAt: options.licenceExpiresAt ?? FUTURE,
      imtDriverRegistrationNumber: next('IMT-DRV'),
      isAvailable: false,
    },
    select: { id: true },
  });

  if (options.withDocuments !== false) {
    await prisma.driverDocument.create({
      data: {
        driverProfileId: profile.id,
        verificationStatus: 'APPROVED',
        drivingLicenseUrl: DOC_URL,
        drivingLicenseExpiresAt: options.documentExpiresAt ?? options.licenceExpiresAt ?? FUTURE,
        nationalIdUrl: DOC_URL,
        driverSelfieUrl: DOC_URL,
        proofOfAddressUrl: DOC_URL,
        taxIdUrl: DOC_URL,
      },
    });
  }

  let associationId: string | null = null;
  if (options.operatorId) {
    const association = await prisma.driverOperatorAssociation.create({
      data: {
        driverProfileId: profile.id,
        tvdeOperatorId: options.operatorId,
        status: 'ACTIVE',
        initiatedBy: 'OPERATOR',
        requestedById: user.id,
        driverConsentAt: new Date(),
        operatorApprovedAt: new Date(),
        activatedAt: new Date(),
      },
      select: { id: true },
    });
    associationId = association.id;
  }

  return { userId: user.id, profileId: profile.id, associationId };
};

const makeVehicle = async (operator: OperatorFixture) => {
  const vehicle = await prisma.vehicle.create({
    data: {
      tvdeOperatorId: operator.operator.id,
      vehicleClass: 'ECONOMY',
      vehicleType: 'Sedan',
      brand: 'Part9',
      model: 'Fixture',
      year: 2023,
      color: 'White',
      licensePlate: next('P9'),
      capacity: 4,
      registrationNumber: next('REG'),
      registrationAuthority: 'IMT',
      registrationDate: ISSUED,
      registrationExpiryDate: FUTURE,
      insuranceProvider: 'Part9 Insurance',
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

  for (const category of [
    'VEHICLE_REGISTRATION_CERTIFICATE',
    'INSURANCE_CERTIFICATE',
    'PERIODIC_INSPECTION_CERTIFICATE',
    'TVDE_REGISTRATION_EVIDENCE',
  ] as const) {
    await prisma.vehicleDocument.create({
      data: {
        vehicleId: vehicle.id,
        category,
        fileUrl: DOC_URL,
        version: 1,
        isCurrent: true,
        status: 'VERIFIED',
        issuedAt: ISSUED,
        expiresAt: FUTURE,
        uploadedById: operator.user.id,
        submittedAt: new Date(),
        reviewedAt: new Date(),
        reviewedById: operator.user.id,
      },
    });
  }

  return vehicle;
};

const makeAssignment = async (
  operator: OperatorFixture,
  driverProfileId: string,
  vehicleId: string,
) =>
  prisma.driverVehicleAssignment.create({
    data: {
      driverProfileId,
      vehicleId,
      tvdeOperatorId: operator.operator.id,
      status: 'ACTIVE',
      assignedById: operator.user.id,
      assignedAt: new Date(),
      activatedAt: new Date(),
    },
    select: { id: true },
  });

const cleanup = async (): Promise<void> => {
  const users = await prisma.user.findMany({
    where: { email: { startsWith: `p9.${RUN}.` } },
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
  await prisma.driverDocumentFile.deleteMany({
    where: { documentRecord: { is: { driverProfileId: { in: profileIds } } } },
  });
  await prisma.driverDocumentRecord.deleteMany({
    where: { driverProfileId: { in: profileIds } },
  });
  await prisma.driverDocument.deleteMany({ where: { driverProfileId: { in: profileIds } } });
  await prisma.driverProfile.deleteMany({ where: { id: { in: profileIds } } });
  await prisma.operatorMember.deleteMany({
    where: { OR: [{ userId: { in: userIds } }, { tvdeOperatorId: { in: operatorIds } }] },
  });
  await prisma.tvdeOperator.deleteMany({ where: { id: { in: operatorIds } } });
  await prisma.session.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
};

async function main(): Promise<void> {
  const operator = await makeOperator('primary');
  const foreignOperator = await makeOperator('foreign');
  const admin = await makeUser('admin', 'ADMIN');

  const fleetManager = await makeUser('fleet-manager', 'FLEET_MANAGER');
  await prisma.operatorMember.create({
    data: {
      userId: fleetManager.id,
      tvdeOperatorId: operator.operator.id,
      status: 'ACTIVE',
      activatedAt: new Date(),
      permissions: ['DRIVER_VIEW'],
    },
  });
  const limitedManager = await makeUser('limited-manager', 'FLEET_MANAGER');
  await prisma.operatorMember.create({
    data: {
      userId: limitedManager.id,
      tvdeOperatorId: operator.operator.id,
      status: 'ACTIVE',
      activatedAt: new Date(),
      permissions: [],
    },
  });

  const primary = await makeDriver('primary', { operatorId: operator.operator.id });
  const expiredDocument = await makeDriver('expired-document', {
    operatorId: operator.operator.id,
    licenceExpiresAt: PAST,
    documentExpiresAt: PAST,
  });
  const foreign = await makeDriver('foreign', { operatorId: foreignOperator.operator.id });
  const eligible = await makeDriver('eligible', { operatorId: operator.operator.id });
  const eligibleVehicle = await makeVehicle(operator);
  const eligibleAssignment = await makeAssignment(
    operator,
    eligible.profileId,
    eligibleVehicle.id,
  );

  const adminActor: Actor = { id: admin.id, role: admin.role };
  const operatorActor: Actor = { id: operator.user.id, role: 'TVDE_OPERATOR' };

  try {
    await test('1. an eligible Driver is evaluated without reasons', async () => {
      const result = await EligibilityService.evaluateOne(prisma, eligible.userId);
      assert.equal(result.eligible, true);
      assert.equal(result.qualified, true);
      assert.deepEqual(result.appliedOverrides, []);
    });

    await test('2. admin list filters by eligibility and reason code', async () => {
      const all = await EligibilityManagementService.list({
        page: 1,
        limit: 100,
        operatorId: operator.operator.id,
      });
      assert.ok(all.items.some((item) => item.driverProfileId === eligible.profileId));

      const ineligible = await EligibilityManagementService.list(
        { page: 1, limit: 100, eligible: false },
        operator.operator.id,
      );
      assert.ok(ineligible.items.some((item) => item.driverProfileId === primary.profileId));
      assert.ok(
        ineligible.items.every((item) => item.eligible === false),
        'the eligible filter must be honoured',
      );

      const byReason = await EligibilityManagementService.list(
        { page: 1, limit: 100, reasonCode: 'VEHICLE_ASSIGNMENT_MISSING' },
        operator.operator.id,
      );
      assert.ok(byReason.items.some((item) => item.driverProfileId === primary.profileId));
    });

    await test('3. admin detail returns verdict, overrides, history and audit', async () => {
      const detail = await EligibilityManagementService.get(eligible.profileId);
      assert.equal(detail.driver.driverProfileId, eligible.profileId);
      assert.equal(detail.eligibility.eligible, true);
      assert.ok(Array.isArray(detail.overrides));
      assert.ok(Array.isArray(detail.history));
      assert.ok(Array.isArray(detail.audit));
    });

    await test('4. Operator scope hides another Operator and requires DRIVER_VIEW', async () => {
      await EligibilityAccess.assertDriverInOperatorScope(
        primary.profileId,
        operator.operator.id,
      );
      await assert.rejects(
        () => EligibilityManagementService.get(foreign.profileId, operator.operator.id),
        (err: unknown) => err instanceof AppError && err.statusCode === 404,
      );

      const context = await EligibilityAccess.getOperatorContext({
        id: fleetManager.id,
        role: 'FLEET_MANAGER',
      });
      assert.equal(context.operatorId, operator.operator.id);

      await assert.rejects(
        () =>
          EligibilityAccess.getOperatorContext({
            id: limitedManager.id,
            role: 'FLEET_MANAGER',
          }),
        (err: unknown) => err instanceof AppError && err.statusCode === 403,
      );
    });

    await test('5. a BLOCK override makes the Driver ineligible and is audited', async () => {
      const blocked = await EligibilityManagementService.createOverride(
        adminActor,
        eligible.profileId,
        {
          kind: 'BLOCK',
          reason: 'Part 9 compliance hold',
          note: 'Integration test',
        },
      );

      assert.equal(blocked.eligibility.eligible, false);
      assert.ok(
        blocked.eligibility.reasons.some((reason) => reason.code === 'DRIVER_MANUALLY_BLOCKED'),
      );
      assert.ok(blocked.overrides.some((override) => override.kind === 'BLOCK'));
      assert.ok(blocked.audit.some((entry) => entry.action === 'OVERRIDE_CREATED'));

      const history = await EligibilityManagementService.getHistory(eligible.profileId, {
        page: 1,
        limit: 20,
      });
      assert.ok(history.items.some((entry) => entry.trigger === 'OVERRIDE_CHANGE'));
    });

    await test('6. a second active BLOCK is refused', async () => {
      await assert.rejects(
        () =>
          EligibilityManagementService.createOverride(adminActor, eligible.profileId, {
            kind: 'BLOCK',
            reason: 'Second hold',
          }),
        (err: unknown) =>
          err instanceof AppError &&
          err.statusCode === 409 &&
          err.code === 'ELIGIBILITY_OVERRIDE_CONFLICT',
      );
    });

    await test('7. revoking the BLOCK restores the previous verdict', async () => {
      const detail = await EligibilityManagementService.get(eligible.profileId);
      const block = detail.overrides.find(
        (override) => override.kind === 'BLOCK' && override.status === 'ACTIVE',
      );
      assert.ok(block);

      const revoked = await EligibilityManagementService.revokeOverride(
        adminActor,
        eligible.profileId,
        block.id,
        { reason: 'Part 9 compliance hold cleared' },
      );
      assert.equal(revoked.eligibility.eligible, true);
      assert.ok(revoked.audit.some((entry) => entry.action === 'OVERRIDE_REVOKED'));
    });

    await test('8. EXEMPTION suppresses only an allow-listed reason', async () => {
      const before = await EligibilityService.evaluateOne(prisma, expiredDocument.userId);
      assert.ok(before.reasons.some((reason) => reason.code === 'DRIVER_DOCUMENT_EXPIRED'));

      const exempted = await EligibilityManagementService.createOverride(
        adminActor,
        expiredDocument.profileId,
        {
          kind: 'EXEMPTION',
          reason: 'Document renewal in progress',
          reasonCodes: ['DRIVER_DOCUMENT_EXPIRED'],
        },
      );
      assert.ok(
        !exempted.eligibility.reasons.some(
          (reason) => reason.code === 'DRIVER_DOCUMENT_EXPIRED',
        ),
      );
      assert.ok(
        exempted.eligibility.appliedOverrides.some(
          (override) => override.kind === 'EXEMPTION',
        ),
      );
    });

    await test('9. a non-exemptible reason code is rejected by validation', async () => {
      const parsed = EligibilityValidation.createOverride.body.safeParse({
        kind: 'EXEMPTION',
        reason: 'Invalid exemption',
        reasonCodes: ['KYC_NOT_APPROVED'],
      });
      assert.equal(parsed.success, false);
    });

    await test('10. an expired override is marked EXPIRED and no longer blocks', async () => {
      const expired = await EligibilityManagementService.createOverride(
        adminActor,
        primary.profileId,
        {
          kind: 'BLOCK',
          reason: 'Temporary hold that has already lapsed',
          startsAt: new Date(Date.now() - 7_200_000),
          expiresAt: new Date(Date.now() - 3_600_000),
        },
      );
      const block = expired.overrides.find((override) => override.kind === 'BLOCK');
      assert.ok(block);
      assert.equal(block.effectiveStatus, 'EXPIRED');
      assert.ok(
        !expired.eligibility.reasons.some(
          (reason) => reason.code === 'DRIVER_MANUALLY_BLOCKED',
        ),
      );
    });

    await test('11. recheck records an audit row and refreshes history', async () => {
      const result = await EligibilityManagementService.recheck(
        adminActor,
        primary.profileId,
        { note: 'Operator requested a fresh check' },
      );
      assert.equal(result.eligibility.eligible, false);
      const audit = await EligibilityManagementService.getAudit(primary.profileId, {
        page: 1,
        limit: 20,
      });
      assert.ok(audit.items.some((entry) => entry.action === 'RECHECKED'));
    });

    await test('12. suspending an assignment re-evaluates the Driver automatically', async () => {
      await AssignmentService.suspendAssignment(operatorActor, eligibleAssignment.id, {
        reason: 'Part 9 automatic re-evaluation test',
      });
      // The hook is deliberately non-blocking after commit.
      await new Promise((resolve) => setTimeout(resolve, 250));

      const result = await EligibilityService.evaluateOne(prisma, eligible.userId);
      assert.equal(result.eligible, false);
      assert.ok(
        result.reasons.some((reason) =>
          ['VEHICLE_ASSIGNMENT_MISSING', 'VEHICLE_ASSIGNMENT_NOT_ACTIVE'].includes(reason.code),
        ),
      );

      const history = await EligibilityManagementService.getHistory(eligible.profileId, {
        page: 1,
        limit: 20,
      });
      assert.ok(history.items.some((entry) => entry.trigger === 'ASSIGNMENT_CHANGE'));
    });

    await test('13. driver self history reads only that Driver', async () => {
      const own = await EligibilityManagementService.getDriverHistory(eligible.userId, {
        page: 1,
        limit: 20,
      });
      assert.equal(own.driverProfileId, eligible.profileId);
      assert.ok(own.items.length >= 1);
    });

    console.log(`\n${passed} Part 9 eligibility management tests passed.`);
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
  });
