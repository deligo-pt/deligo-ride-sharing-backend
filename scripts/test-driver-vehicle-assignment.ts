/**
 * Part 8 — Driver-Vehicle Assignment integration suite.
 *
 * Runs against a throwaway local PostgreSQL database (name must start with "throwaway") with all
 * migrations applied. It exercises the service layer directly so the test does not depend on an
 * HTTP server or Redis:
 *
 *  - RBAC: Operator owner, authorised Fleet Manager, under-permissioned Fleet Manager, no membership
 *  - pre-assignment validation: association, KYC/documents, licence, vehicle approval/compliance
 *  - conflict prevention for Driver and Vehicle
 *  - create, change/replacement chain, suspend, reactivate, terminate
 *  - dynamic operational validity after the world changes
 *  - append-only history/audit logs and candidate selection
 *
 * Run `npm run test:driver-assignment` with a throwaway DATABASE_URL.
 */
import { network } from './helpers/local-only-env';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import prisma from '../src/config/db';
import { AssignmentService } from '../src/modules/assignment/assignment.service';
import { AssignmentValidation } from '../src/modules/assignment/assignment.validation';
import { AppError } from '../src/utils/errors';
import { addQualifications, verifiedCompliance } from './helpers/compliance-fixtures';

const RUN = crypto.randomBytes(4).toString('hex');
const FUTURE = new Date(Date.now() + 365 * 86_400_000);
const PAST = new Date(Date.now() - 86_400_000);
const ISSUED = new Date('2020-01-01T00:00:00.000Z');
const DOC_URL = 'http://localhost:9001/deligo/test-doc.pdf';
let seq = 0;
let passed = 0;

const test = async (name: string, fn: () => Promise<void>): Promise<void> => {
  await fn();
  passed += 1;
  console.log(`PASS ${name}`);
};

const next = (prefix: string): string => `${prefix}-${RUN}-${++seq}`;
const email = (label: string): string => `p8.${RUN}.${label}.${++seq}@deligo.test`;
const plate = (): string => `P8${RUN.slice(0, 4).toUpperCase()}${String(++seq).padStart(2, '0')}`;

interface Actor {
  id: string;
  role: string;
}

interface OperatorFixture {
  user: { id: string };
  operator: { id: string };
}

interface DriverFixture {
  userId: string;
  profileId: string;
  associationId: string | null;
}

interface FleetManagerFixture {
  user: { id: string };
  member: { id: string };
}

const makeUser = async (label: string, role: 'DRIVER' | 'TVDE_OPERATOR' | 'FLEET_MANAGER' | 'ADMIN') =>
  prisma.user.create({
    data: {
      email: email(label),
      role,
      status: 'ACTIVE',
      isEmailVerified: true,
      referralCode: `P8${RUN}${String(++seq).toUpperCase()}`,
    },
    select: { id: true, email: true, role: true },
  });

const makeOperator = async (label: string, status: 'APPROVED' | 'UNDER_REVIEW' = 'APPROVED') => {
  const user = await makeUser(label, 'TVDE_OPERATOR');
  const operator = await prisma.tvdeOperator.create({
    data: {
      userId: user.id,
      tradingName: `Part 8 ${label}`,
      legalCompanyName: `Part 8 ${label} Lda`,
      imtLicenceNumber: next('IMT-OP'),
      nif: next('NIF-OP'),
      licenceExpiresAt: FUTURE,
      status,
      submittedAt: new Date(),
    },
    select: { id: true },
  });
  return { user, operator } satisfies OperatorFixture;
};

const makeFleetManager = async (
  label: string,
  operatorId: string,
  permissions: string[],
) => {
  const user = await makeUser(label, 'FLEET_MANAGER');
  const member = await prisma.operatorMember.create({
    data: {
      userId: user.id,
      tvdeOperatorId: operatorId,
      status: 'ACTIVE',
      activatedAt: new Date(),
      permissions: permissions as never,
    },
    select: { id: true },
  });
  return { user, member } satisfies FleetManagerFixture;
};

interface DriverOptions {
  operatorId?: string;
  associationStatus?: 'ACTIVE' | 'SUSPENDED' | 'TERMINATION_REQUESTED' | 'PENDING_REVIEW';
  kycStatus?: 'APPROVED' | 'UNDER_REVIEW' | 'SUSPENDED';
  documents?: 'legacy' | 'records' | 'none';
  documentStatus?: 'APPROVED' | 'PENDING' | 'REJECTED';
  licenceExpiresAt?: Date;
  userStatus?: 'ACTIVE' | 'SUSPENDED';
  imtRegistration?: string | null;
}

const makeDriver = async (label: string, options: DriverOptions = {}): Promise<DriverFixture> => {
  const user = await makeUser(label, 'DRIVER');
  if (options.userStatus === 'SUSPENDED') {
    await prisma.user.update({ where: { id: user.id }, data: { status: 'SUSPENDED' } });
  }

  const profile = await prisma.driverProfile.create({
    data: {
      userId: user.id,
      kycStatus: options.kycStatus ?? 'APPROVED',
      licenseNumber: next('DL'),
      licenseExpiresAt: options.licenceExpiresAt ?? FUTURE,
      imtDriverRegistrationNumber:
        options.imtRegistration === undefined ? next('IMT-DRV') : options.imtRegistration,
      ...verifiedCompliance(),
      isAvailable: false,
    },
    select: { id: true },
  });

  if ((options.documents ?? 'legacy') === 'legacy') {
    await prisma.driverDocument.create({
      data: {
        driverProfileId: profile.id,
        verificationStatus: options.documentStatus ?? 'APPROVED',
        drivingLicenseUrl: DOC_URL,
        drivingLicenseExpiresAt: options.licenceExpiresAt ?? FUTURE,
        nationalIdUrl: DOC_URL,
        driverSelfieUrl: DOC_URL,
        proofOfAddressUrl: DOC_URL,
        taxIdUrl: DOC_URL,
      },
    });
  }

  if (options.documents === 'records') {
    for (const type of [
      'DRIVING_LICENCE',
      'IDENTITY_DOCUMENT',
      'DRIVER_SELFIE',
      'PROOF_OF_ADDRESS',
      'TAX_ID',
    ] as const) {
      await prisma.driverDocumentRecord.create({
        data: {
          driverProfileId: profile.id,
          type,
          version: 1,
          isCurrent: true,
          status: 'VERIFIED',
          expiresAt: type === 'DRIVING_LICENCE' ? options.licenceExpiresAt ?? FUTURE : null,
          submittedAt: new Date(),
          uploadedById: user.id,
          reviewedAt: new Date(),
          reviewedById: user.id,
        },
      });
    }
  }

  await addQualifications(prisma, profile.id, user.id);

  let associationId: string | null = null;
  if (options.operatorId) {
    const association = await prisma.driverOperatorAssociation.create({
      data: {
        driverProfileId: profile.id,
        tvdeOperatorId: options.operatorId,
        status: options.associationStatus ?? 'ACTIVE',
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

interface VehicleOptions {
  approvalStatus?: 'APPROVED' | 'SUSPENDED' | 'DEACTIVATED' | 'EXPIRED' | 'PENDING_REVIEW';
  insuranceExpiryDate?: Date;
  inspectionExpiryDate?: Date;
  registrationExpiryDate?: Date;
  tvdeRegistrationExpiryDate?: Date;
  documents?: 'verified' | 'none';
  documentStatus?: 'VERIFIED' | 'SUBMITTED' | 'EXPIRED';
}

const makeVehicle = async (
  operator: OperatorFixture,
  options: VehicleOptions = {},
) => {
  const vehicle = await prisma.vehicle.create({
    data: {
      tvdeOperatorId: operator.operator.id,
      vehicleClass: 'ECONOMY',
      vehicleType: 'Sedan',
      brand: 'Part8',
      model: 'Test',
      year: 2023,
      color: 'White',
      licensePlate: plate(),
      capacity: 4,
      registrationNumber: next('REG'),
      registrationAuthority: 'IMT',
      registrationDate: PAST,
      registrationExpiryDate: options.registrationExpiryDate ?? FUTURE,
      insuranceProvider: 'Part8 Insurance',
      insurancePolicyNumber: next('POL'),
      insuranceStartDate: PAST,
      insuranceExpiryDate: options.insuranceExpiryDate ?? FUTURE,
      inspectionType: 'PERIODIC',
      inspectionDate: PAST,
      inspectionExpiryDate: options.inspectionExpiryDate ?? FUTURE,
      tvdeRegistrationNumber: next('TVDE'),
      tvdeRegistrationDate: PAST,
      tvdeRegistrationExpiryDate: options.tvdeRegistrationExpiryDate ?? FUTURE,
      tvdeRegistrationEvidenceUrl: DOC_URL,
      approvalStatus: options.approvalStatus ?? 'APPROVED',
      submittedAt: new Date(),
      approvedAt: options.approvalStatus === 'PENDING_REVIEW' ? null : new Date(),
      createdById: operator.user.id,
    },
    select: { id: true, tvdeOperatorId: true },
  });

  if ((options.documents ?? 'verified') === 'verified') {
    const documents = [
      ['VEHICLE_REGISTRATION_CERTIFICATE', options.registrationExpiryDate ?? FUTURE],
      ['INSURANCE_CERTIFICATE', options.insuranceExpiryDate ?? FUTURE],
      ['PERIODIC_INSPECTION_CERTIFICATE', options.inspectionExpiryDate ?? FUTURE],
      ['TVDE_REGISTRATION_EVIDENCE', options.tvdeRegistrationExpiryDate ?? FUTURE],
    ] as const;

    for (const [category, expiresAt] of documents) {
      await prisma.vehicleDocument.create({
        data: {
          vehicleId: vehicle.id,
          category,
          fileUrl: DOC_URL,
          version: 1,
          isCurrent: true,
          status: options.documentStatus ?? 'VERIFIED',
          issuedAt: ISSUED,
          expiresAt,
          uploadedById: operator.user.id,
          submittedAt: new Date(),
          reviewedAt: options.documentStatus === 'SUBMITTED' ? null : new Date(),
          reviewedById: options.documentStatus === 'SUBMITTED' ? null : operator.user.id,
        },
      });
    }
  }

  return vehicle;
};

const expectFailure = async (
  fn: () => Promise<unknown>,
  code: string,
  statusCode?: number,
): Promise<AppError> => {
  try {
    await fn();
    assert.fail(`Expected ${code}, but the call succeeded`);
  } catch (err) {
    assert.ok(err instanceof AppError, `Expected AppError, got ${String(err)}`);
    assert.equal(err.code, code);
    if (statusCode !== undefined) assert.equal(err.statusCode, statusCode);
    return err;
  }
};

const operatorActor = (operator: OperatorFixture): Actor => ({
  id: operator.user.id,
  role: 'TVDE_OPERATOR',
});
const fleetActor = (fm: FleetManagerFixture): Actor => ({
  id: fm.user.id,
  role: 'FLEET_MANAGER',
});

const cleanup = async (): Promise<void> => {
  const users = await prisma.user.findMany({
    where: { email: { startsWith: `p8.${RUN}.` } },
    select: { id: true },
  });
  const userIds = users.map((user) => user.id);
  if (userIds.length === 0) return;

  const operators = await prisma.tvdeOperator.findMany({
    where: { userId: { in: userIds } },
    select: { id: true },
  });
  const operatorIds = operators.map((operator) => operator.id);

  const profiles = await prisma.driverProfile.findMany({
    where: { userId: { in: userIds } },
    select: { id: true },
  });
  const profileIds = profiles.map((profile) => profile.id);

  const vehicles = await prisma.vehicle.findMany({
    where: { tvdeOperatorId: { in: operatorIds } },
    select: { id: true },
  });
  const vehicleIds = vehicles.map((vehicle) => vehicle.id);

  const assignments = await prisma.driverVehicleAssignment.findMany({
    where: { tvdeOperatorId: { in: operatorIds } },
    select: { id: true },
  });
  const assignmentIds = assignments.map((assignment) => assignment.id);

  const records = await prisma.driverDocumentRecord.findMany({
    where: { driverProfileId: { in: profileIds } },
    select: { id: true },
  });

  await prisma.driverVehicleAssignmentHistory.deleteMany({
    where: { assignmentId: { in: assignmentIds } },
  });
  await prisma.driverVehicleAssignment.deleteMany({ where: { id: { in: assignmentIds } } });
  await prisma.driverOperatorAssociation.deleteMany({
    where: { tvdeOperatorId: { in: operatorIds } },
  });
  await prisma.vehicleHistory.deleteMany({ where: { vehicleId: { in: vehicleIds } } });
  await prisma.vehicleDocument.deleteMany({ where: { vehicleId: { in: vehicleIds } } });
  await prisma.vehicle.deleteMany({ where: { id: { in: vehicleIds } } });
  await prisma.driverDocumentFile.deleteMany({
    where: { documentRecordId: { in: records.map((record) => record.id) } },
  });
  await prisma.driverDocumentRecord.deleteMany({ where: { driverProfileId: { in: profileIds } } });
  await prisma.driverDocument.deleteMany({ where: { driverProfileId: { in: profileIds } } });
  await prisma.driverProfile.deleteMany({ where: { id: { in: profileIds } } });
  await prisma.operatorMember.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.tvdeOperator.deleteMany({ where: { id: { in: operatorIds } } });
  await prisma.session.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
};

async function run(): Promise<void> {
  console.log(`Part 8 assignment suite ${RUN}\n`);

  const operatorA = await makeOperator('op-a');
  const operatorB = await makeOperator('op-b');
  const suspendedOperator = await makeOperator('op-suspended', 'UNDER_REVIEW');
  const fmFull = await makeFleetManager('fm-full', operatorA.operator.id, [
    'ASSIGNMENT_VIEW',
    'ASSIGNMENT_CREATE',
    'ASSIGNMENT_UPDATE',
    'ASSIGNMENT_SUSPEND',
    'ASSIGNMENT_REACTIVATE',
    'ASSIGNMENT_TERMINATE',
  ]);
  const fmView = await makeFleetManager('fm-view', operatorA.operator.id, ['ASSIGNMENT_VIEW']);
  const fmNoMembership = await makeUser('fm-no-membership', 'FLEET_MANAGER');
  const admin = await makeUser('admin', 'ADMIN');

  try {
    await test('request validation rejects malformed assignment payloads', async () => {
      assert.equal(
        AssignmentValidation.create.body.safeParse({ driverProfileId: 'x', vehicleId: 'y' })
          .success,
        false,
      );
      assert.equal(AssignmentValidation.change.body.safeParse({ reason: 'valid reason' }).success, false);
      assert.equal(AssignmentValidation.suspend.body.safeParse({ reason: 'x' }).success, false);
      assert.equal(AssignmentValidation.terminate.body.safeParse({ reason: 'valid reason' }).success, true);
      assert.equal(AssignmentValidation.reactivate.body.safeParse({}).success, true);
    });

    await test('RBAC rejects unauthorised Fleet Managers and Admins', async () => {
      const driver = await makeDriver('rbac-driver', { operatorId: operatorA.operator.id });
      const vehicle = await makeVehicle(operatorA);
      const input = { driverProfileId: driver.profileId, vehicleId: vehicle.id };

      await expectFailure(
        () => AssignmentService.createAssignment(fleetActor(fmView), input),
        'FORBIDDEN',
        403,
      );
      await expectFailure(
        () =>
          AssignmentService.createAssignment(
            { id: fmNoMembership.id, role: 'FLEET_MANAGER' },
            input,
          ),
        'FORBIDDEN',
        403,
      );
      await expectFailure(
        () => AssignmentService.createAssignment({ id: admin.id, role: 'ADMIN' }, input),
        'FORBIDDEN',
        403,
      );
      const suspendedOperatorDriver = await makeDriver('suspended-op-driver', {
        operatorId: suspendedOperator.operator.id,
      });
      const suspendedOperatorVehicle = await makeVehicle(suspendedOperator);
      await expectFailure(
        () =>
          AssignmentService.createAssignment(operatorActor(suspendedOperator), {
            driverProfileId: suspendedOperatorDriver.profileId,
            vehicleId: suspendedOperatorVehicle.id,
          }),
        'FORBIDDEN',
        403,
      );
    });

    await test('an authorised Fleet Manager can create an assignment and it is audited', async () => {
      const driver = await makeDriver('fm-create-driver', {
        operatorId: operatorA.operator.id,
      });
      const vehicle = await makeVehicle(operatorA);

      const created = await AssignmentService.createAssignment(fleetActor(fmFull), {
        driverProfileId: driver.profileId,
        vehicleId: vehicle.id,
        notes: 'Created by the full Fleet Manager',
      });

      assert.equal(created.status, 'ACTIVE');
      assert.equal(created.driverProfileId, driver.profileId);
      assert.equal(created.vehicleId, vehicle.id);
      assert.equal(created.operatorId, operatorA.operator.id);
      assert.equal(created.assignedById, fmFull.user.id);
      assert.ok(created.assignedAt instanceof Date);
      assert.ok(created.activatedAt instanceof Date);
      assert.equal(created.notes, 'Created by the full Fleet Manager');
      assert.equal(created.isOperationallyValid, true);
      assert.ok(created.history.some((entry) => entry.action === 'CREATED'));

      const history = await AssignmentService.getOperatorAssignmentHistory(
        operatorActor(operatorA),
        created.id,
      );
      const createdEntry = history.history.find((entry) => entry.action === 'CREATED');
      assert.ok(createdEntry);
      assert.equal(createdEntry.actorId, fmFull.user.id);
      assert.equal(createdEntry.actorRole, 'FLEET_MANAGER');
      assert.equal(
        (createdEntry.metadata as { operatorId?: string }).operatorId,
        operatorA.operator.id,
      );

      await AssignmentService.terminateAssignment(
        operatorActor(operatorA),
        created.id,
        { reason: 'Test cleanup' },
      );
    });

    await test('pre-assignment validation blocks ineligible Drivers and Vehicles', async () => {
      const vehicle = await makeVehicle(operatorA);

      const noAssociation = await makeDriver('no-association');
      const noAssociationError = await expectFailure(
        () =>
          AssignmentService.createAssignment(operatorActor(operatorA), {
            driverProfileId: noAssociation.profileId,
            vehicleId: vehicle.id,
          }),
        'ASSIGNMENT_DRIVER_NOT_ELIGIBLE',
        409,
      );
      assert.ok(
        (noAssociationError.details as Array<{ path: string }>).some((source) =>
          source.path.includes('OPERATOR_ASSOCIATION_MISSING'),
        ),
      );

      const suspendedAssociation = await makeDriver('suspended-association', {
        operatorId: operatorA.operator.id,
        associationStatus: 'SUSPENDED',
      });
      await expectFailure(
        () =>
          AssignmentService.createAssignment(operatorActor(operatorA), {
            driverProfileId: suspendedAssociation.profileId,
            vehicleId: vehicle.id,
          }),
        'ASSIGNMENT_DRIVER_NOT_ELIGIBLE',
        409,
      );

      const pendingKyc = await makeDriver('pending-kyc', {
        operatorId: operatorA.operator.id,
        kycStatus: 'UNDER_REVIEW',
      });
      await expectFailure(
        () =>
          AssignmentService.createAssignment(operatorActor(operatorA), {
            driverProfileId: pendingKyc.profileId,
            vehicleId: vehicle.id,
          }),
        'ASSIGNMENT_DRIVER_NOT_ELIGIBLE',
        409,
      );

      const missingDocuments = await makeDriver('missing-documents', {
        operatorId: operatorA.operator.id,
        documents: 'none',
      });
      await expectFailure(
        () =>
          AssignmentService.createAssignment(operatorActor(operatorA), {
            driverProfileId: missingDocuments.profileId,
            vehicleId: vehicle.id,
          }),
        'ASSIGNMENT_DRIVER_NOT_ELIGIBLE',
        409,
      );

      const expiredLicence = await makeDriver('expired-licence', {
        operatorId: operatorA.operator.id,
        licenceExpiresAt: PAST,
      });
      await expectFailure(
        () =>
          AssignmentService.createAssignment(operatorActor(operatorA), {
            driverProfileId: expiredLicence.profileId,
            vehicleId: vehicle.id,
          }),
        'ASSIGNMENT_DRIVER_NOT_ELIGIBLE',
        409,
      );

      const missingImtRegistration = await makeDriver('missing-imt', {
        operatorId: operatorA.operator.id,
        imtRegistration: null,
      });
      await expectFailure(
        () =>
          AssignmentService.createAssignment(operatorActor(operatorA), {
            driverProfileId: missingImtRegistration.profileId,
            vehicleId: vehicle.id,
          }),
        'ASSIGNMENT_DRIVER_NOT_ELIGIBLE',
        409,
      );

      const validDriver = await makeDriver('valid-driver', {
        operatorId: operatorA.operator.id,
        documents: 'records',
      });
      const otherOperatorVehicle = await makeVehicle(operatorB);
      await expectFailure(
        () =>
          AssignmentService.createAssignment(operatorActor(operatorA), {
            driverProfileId: validDriver.profileId,
            vehicleId: otherOperatorVehicle.id,
          }),
        'NOT_FOUND',
        404,
      );

      const suspendedVehicle = await makeVehicle(operatorA, { approvalStatus: 'SUSPENDED' });
      await expectFailure(
        () =>
          AssignmentService.createAssignment(operatorActor(operatorA), {
            driverProfileId: validDriver.profileId,
            vehicleId: suspendedVehicle.id,
          }),
        'ASSIGNMENT_VEHICLE_NOT_ELIGIBLE',
        409,
      );

      const missingVehicleDocuments = await makeVehicle(operatorA, { documents: 'none' });
      await expectFailure(
        () =>
          AssignmentService.createAssignment(operatorActor(operatorA), {
            driverProfileId: validDriver.profileId,
            vehicleId: missingVehicleDocuments.id,
          }),
        'ASSIGNMENT_VEHICLE_NOT_ELIGIBLE',
        409,
      );

      const expiredInsurance = await makeVehicle(operatorA, {
        insuranceExpiryDate: PAST,
      });
      await expectFailure(
        () =>
          AssignmentService.createAssignment(operatorActor(operatorA), {
            driverProfileId: validDriver.profileId,
            vehicleId: expiredInsurance.id,
          }),
        'ASSIGNMENT_VEHICLE_NOT_ELIGIBLE',
        409,
      );
      // Keep later candidate-list expiry sweeps from notifying about this deliberately expired row.
      await prisma.vehicle.update({
        where: { id: expiredInsurance.id },
        data: { approvalStatus: 'EXPIRED' },
      });

      const validVehicle = await makeVehicle(operatorA);
      const created = await AssignmentService.createAssignment(operatorActor(operatorA), {
        driverProfileId: validDriver.profileId,
        vehicleId: validVehicle.id,
      });
      assert.equal(created.status, 'ACTIVE');
      await AssignmentService.terminateAssignment(operatorActor(operatorA), created.id, {
        reason: 'Validation test cleanup',
      });
    });

    await test('candidate selection lists only available, eligible Drivers and Vehicles', async () => {
      const driver = await makeDriver('candidate-driver', {
        operatorId: operatorA.operator.id,
      });
      const vehicle = await makeVehicle(operatorA);

      const driversBefore = await AssignmentService.listEligibleDrivers(fleetActor(fmFull), {
        page: 1,
        limit: 100,
      });
      const vehiclesBefore = await AssignmentService.listEligibleVehicles(fleetActor(fmFull), {
        page: 1,
        limit: 100,
      });

      assert.ok(driversBefore.items.some((item) => item.driverProfileId === driver.profileId));
      assert.ok(vehiclesBefore.items.some((item) => item.id === vehicle.id));

      const created = await AssignmentService.createAssignment(operatorActor(operatorA), {
        driverProfileId: driver.profileId,
        vehicleId: vehicle.id,
      });

      const driversAfter = await AssignmentService.listEligibleDrivers(fleetActor(fmFull), {
        page: 1,
        limit: 100,
      });
      const vehiclesAfter = await AssignmentService.listEligibleVehicles(fleetActor(fmFull), {
        page: 1,
        limit: 100,
      });

      assert.ok(!driversAfter.items.some((item) => item.driverProfileId === driver.profileId));
      assert.ok(!vehiclesAfter.items.some((item) => item.id === vehicle.id));

      await AssignmentService.terminateAssignment(operatorActor(operatorA), created.id, {
        reason: 'Candidate test cleanup',
      });
    });

    await test('conflict prevention rejects a second live assignment for Driver or Vehicle', async () => {
      const driver = await makeDriver('conflict-driver', {
        operatorId: operatorA.operator.id,
      });
      const otherDriver = await makeDriver('conflict-other-driver', {
        operatorId: operatorA.operator.id,
      });
      const vehicle = await makeVehicle(operatorA);
      const otherVehicle = await makeVehicle(operatorA);

      const created = await AssignmentService.createAssignment(operatorActor(operatorA), {
        driverProfileId: driver.profileId,
        vehicleId: vehicle.id,
      });

      await expectFailure(
        () =>
          AssignmentService.createAssignment(operatorActor(operatorA), {
            driverProfileId: driver.profileId,
            vehicleId: otherVehicle.id,
          }),
        'ASSIGNMENT_CONFLICT',
        409,
      );

      await expectFailure(
        () =>
          AssignmentService.createAssignment(operatorActor(operatorA), {
            driverProfileId: otherDriver.profileId,
            vehicleId: vehicle.id,
          }),
        'ASSIGNMENT_CONFLICT',
        409,
      );

      await AssignmentService.terminateAssignment(operatorActor(operatorA), created.id, {
        reason: 'Conflict test cleanup',
      });
    });

    await test('change/reassignment preserves the old row and links the chain', async () => {
      const driver = await makeDriver('change-driver', {
        operatorId: operatorA.operator.id,
      });
      const replacementDriver = await makeDriver('change-replacement-driver', {
        operatorId: operatorA.operator.id,
      });
      const vehicleOne = await makeVehicle(operatorA);
      const vehicleTwo = await makeVehicle(operatorA);

      const original = await AssignmentService.createAssignment(operatorActor(operatorA), {
        driverProfileId: driver.profileId,
        vehicleId: vehicleOne.id,
        notes: 'Original assignment',
      });

      const changedVehicle = await AssignmentService.changeAssignment(
        operatorActor(operatorA),
        original.id,
        { vehicleId: vehicleTwo.id, reason: 'Vehicle swap' },
      );

      assert.equal(changedVehicle.status, 'ACTIVE');
      assert.equal(changedVehicle.vehicleId, vehicleTwo.id);
      assert.equal(changedVehicle.previousAssignmentId, original.id);
      assert.equal(changedVehicle.replacedByAssignmentId, null);

      const replacedOriginal = await prisma.driverVehicleAssignment.findUniqueOrThrow({
        where: { id: original.id },
        select: { status: true, terminatedAt: true, terminationReason: true },
      });
      assert.equal(replacedOriginal.status, 'REPLACED');
      assert.ok(replacedOriginal.terminatedAt);
      assert.equal(replacedOriginal.terminationReason, 'Vehicle swap');

      const changedDriver = await AssignmentService.changeAssignment(
        operatorActor(operatorA),
        changedVehicle.id,
        {
          driverProfileId: replacementDriver.profileId,
          reason: 'Driver swap',
        },
      );
      assert.equal(changedDriver.driverProfileId, replacementDriver.profileId);
      assert.equal(changedDriver.previousAssignmentId, changedVehicle.id);

      const oldDriver = await prisma.driverProfile.findUniqueOrThrow({
        where: { id: driver.profileId },
        select: { isAvailable: true },
      });
      assert.equal(oldDriver.isAvailable, false);

      const chain = await AssignmentService.listOperatorAssignmentHistory(
        operatorActor(operatorA),
        { driverProfileId: driver.profileId, page: 1, limit: 10 },
      );
      assert.equal(chain.items.length, 2);
      assert.ok(chain.items.every((item) => item.history.length >= 1));

      const replacementChain = await AssignmentService.getOperatorAssignmentHistory(
        operatorActor(operatorA),
        changedDriver.id,
      );
      assert.ok(replacementChain.history.some((entry) => entry.action === 'CREATED'));

      await expectFailure(
        () =>
          AssignmentService.changeAssignment(operatorActor(operatorA), changedDriver.id, {
            driverProfileId: replacementDriver.profileId,
            vehicleId: vehicleTwo.id,
            reason: 'No actual change',
          }),
        'ASSIGNMENT_UNCHANGED',
        400,
      );

      const ineligibleDriver = await makeDriver('change-ineligible-driver');
      await expectFailure(
        () =>
          AssignmentService.changeAssignment(operatorActor(operatorA), changedDriver.id, {
            driverProfileId: ineligibleDriver.profileId,
            reason: 'Invalid swap',
          }),
        'ASSIGNMENT_DRIVER_NOT_ELIGIBLE',
        409,
      );
      const stillActive = await prisma.driverVehicleAssignment.findUniqueOrThrow({
        where: { id: changedDriver.id },
        select: { status: true },
      });
      assert.equal(stillActive.status, 'ACTIVE');

      await AssignmentService.terminateAssignment(operatorActor(operatorA), changedDriver.id, {
        reason: 'Change test cleanup',
      });
    });

    await test('suspension, reactivation and termination follow the lifecycle', async () => {
      const driver = await makeDriver('lifecycle-driver', {
        operatorId: operatorA.operator.id,
      });
      const vehicle = await makeVehicle(operatorA);
      const otherVehicle = await makeVehicle(operatorA);

      const created = await AssignmentService.createAssignment(operatorActor(operatorA), {
        driverProfileId: driver.profileId,
        vehicleId: vehicle.id,
      });

      const suspended = await AssignmentService.suspendAssignment(
        operatorActor(operatorA),
        created.id,
        { reason: 'Compliance review' },
      );
      assert.equal(suspended.status, 'SUSPENDED');
      assert.equal(suspended.suspensionReason, 'Compliance review');
      assert.equal(suspended.suspendedById, operatorA.user.id);
      assert.ok(suspended.suspendedAt);
      assert.equal(suspended.isOperationallyValid, false);
      assert.ok(
        suspended.invalidityReasons.some((reason) => reason.code === 'ASSIGNMENT_SUSPENDED'),
      );

      await expectFailure(
        () =>
          AssignmentService.createAssignment(operatorActor(operatorA), {
            driverProfileId: driver.profileId,
            vehicleId: otherVehicle.id,
          }),
        'ASSIGNMENT_CONFLICT',
        409,
      );

      const reactivated = await AssignmentService.reactivateAssignment(
        operatorActor(operatorA),
        created.id,
        { note: 'Review cleared' },
      );
      assert.equal(reactivated.status, 'ACTIVE');
      assert.equal(reactivated.suspendedAt, null);
      assert.equal(reactivated.suspensionReason, null);

      await expectFailure(
        () =>
          AssignmentService.reactivateAssignment(operatorActor(operatorA), created.id, {
            note: 'Already active',
          }),
        'ASSIGNMENT_INVALID_STATE',
        409,
      );

      await AssignmentService.suspendAssignment(operatorActor(operatorA), created.id, {
        reason: 'Second review',
      });
      await prisma.vehicle.update({
        where: { id: vehicle.id },
        data: { insuranceExpiryDate: PAST },
      });
      await prisma.vehicleDocument.updateMany({
        where: { vehicleId: vehicle.id, category: 'INSURANCE_CERTIFICATE' },
        data: { expiresAt: PAST, status: 'EXPIRED' },
      });

      await expectFailure(
        () =>
          AssignmentService.reactivateAssignment(operatorActor(operatorA), created.id, {
            note: 'Should be blocked',
          }),
        'ASSIGNMENT_REACTIVATION_BLOCKED',
        409,
      );

      await prisma.vehicle.update({
        where: { id: vehicle.id },
        data: { insuranceExpiryDate: FUTURE },
      });
      await prisma.vehicleDocument.updateMany({
        where: { vehicleId: vehicle.id, category: 'INSURANCE_CERTIFICATE' },
        data: { expiresAt: FUTURE, status: 'VERIFIED' },
      });

      const reactivatedAgain = await AssignmentService.reactivateAssignment(
        operatorActor(operatorA),
        created.id,
        { note: 'Compliance fixed' },
      );
      assert.equal(reactivatedAgain.status, 'ACTIVE');

      const terminated = await AssignmentService.terminateAssignment(
        operatorActor(operatorA),
        created.id,
        { reason: 'Contract ended' },
      );
      assert.equal(terminated.status, 'TERMINATED');
      assert.equal(terminated.terminationReason, 'Contract ended');
      assert.equal(terminated.terminatedById, operatorA.user.id);
      assert.ok(terminated.terminatedAt);

      await expectFailure(
        () =>
          AssignmentService.terminateAssignment(operatorActor(operatorA), created.id, {
            reason: 'Again',
          }),
        'ASSIGNMENT_INVALID_STATE',
        409,
      );

      const fresh = await AssignmentService.createAssignment(operatorActor(operatorA), {
        driverProfileId: driver.profileId,
        vehicleId: vehicle.id,
      });
      assert.equal(fresh.status, 'ACTIVE');
      await AssignmentService.terminateAssignment(operatorActor(operatorA), fresh.id, {
        reason: 'Lifecycle test cleanup',
      });
    });

    await test('operational validity reacts to later association and vehicle changes', async () => {
      const driver = await makeDriver('validity-driver', {
        operatorId: operatorA.operator.id,
      });
      const vehicle = await makeVehicle(operatorA);
      const created = await AssignmentService.createAssignment(operatorActor(operatorA), {
        driverProfileId: driver.profileId,
        vehicleId: vehicle.id,
      });

      assert.equal(created.isOperationallyValid, true);

      await prisma.driverOperatorAssociation.update({
        where: { id: driver.associationId! },
        data: { status: 'SUSPENDED' },
      });
      const afterAssociation = await AssignmentService.getOperatorAssignment(
        operatorActor(operatorA),
        created.id,
      );
      assert.equal(afterAssociation.isOperationallyValid, false);
      assert.ok(
        afterAssociation.invalidityReasons.some(
          (reason) => reason.code === 'OPERATOR_ASSOCIATION_SUSPENDED',
        ),
      );

      await prisma.driverOperatorAssociation.update({
        where: { id: driver.associationId! },
        data: { status: 'ACTIVE' },
      });
      await prisma.vehicle.update({
        where: { id: vehicle.id },
        data: { approvalStatus: 'SUSPENDED' },
      });
      const afterVehicle = await AssignmentService.getOperatorAssignment(
        operatorActor(operatorA),
        created.id,
      );
      assert.equal(afterVehicle.isOperationallyValid, false);
      assert.ok(
        afterVehicle.invalidityReasons.some((reason) => reason.code === 'VEHICLE_SUSPENDED'),
      );

      const stored = await prisma.driverVehicleAssignment.findUniqueOrThrow({
        where: { id: created.id },
        select: { status: true },
      });
      assert.equal(stored.status, 'ACTIVE');

      await prisma.vehicle.update({
        where: { id: vehicle.id },
        data: { approvalStatus: 'APPROVED' },
      });
      await AssignmentService.terminateAssignment(operatorActor(operatorA), created.id, {
        reason: 'Validity test cleanup',
      });
    });

    await test('Admin oversight is read-only and can filter by Operator', async () => {
      const driver = await makeDriver('admin-driver', {
        operatorId: operatorA.operator.id,
      });
      const vehicle = await makeVehicle(operatorA);
      const created = await AssignmentService.createAssignment(operatorActor(operatorA), {
        driverProfileId: driver.profileId,
        vehicleId: vehicle.id,
      });

      const list = await AssignmentService.listAdminAssignments(
        { id: admin.id, role: 'ADMIN' },
        { page: 1, limit: 100, operatorId: operatorA.operator.id },
      );
      assert.ok(list.items.some((item) => item.id === created.id));

      const detail = await AssignmentService.getAdminAssignment(
        { id: admin.id, role: 'ADMIN' },
        created.id,
      );
      assert.equal(detail.id, created.id);

      const history = await AssignmentService.getAdminAssignmentHistory(
        { id: admin.id, role: 'ADMIN' },
        created.id,
      );
      assert.ok(history.history.length >= 1);

      await AssignmentService.terminateAssignment(operatorActor(operatorA), created.id, {
        reason: 'Admin test cleanup',
      });
    });

    await test('the audit trail records every lifecycle transition with actor and metadata', async () => {
      const driver = await makeDriver('audit-driver', {
        operatorId: operatorA.operator.id,
      });
      const vehicle = await makeVehicle(operatorA);
      const otherVehicle = await makeVehicle(operatorA);

      const created = await AssignmentService.createAssignment(operatorActor(operatorA), {
        driverProfileId: driver.profileId,
        vehicleId: vehicle.id,
      });
      const changed = await AssignmentService.changeAssignment(
        operatorActor(operatorA),
        created.id,
        { vehicleId: otherVehicle.id, reason: 'Audit swap' },
      );
      await AssignmentService.suspendAssignment(operatorActor(operatorA), changed.id, {
        reason: 'Audit suspension',
      });
      await AssignmentService.reactivateAssignment(operatorActor(operatorA), changed.id, {
        note: 'Audit reactivation',
      });
      await AssignmentService.terminateAssignment(operatorActor(operatorA), changed.id, {
        reason: 'Audit termination',
      });

      const oldHistory = await AssignmentService.getOperatorAssignmentHistory(
        operatorActor(operatorA),
        created.id,
      );
      assert.deepEqual(
        oldHistory.history.map((entry) => entry.action),
        ['CREATED', 'REPLACED'],
      );

      const newHistory = await AssignmentService.getOperatorAssignmentHistory(
        operatorActor(operatorA),
        changed.id,
      );
      assert.deepEqual(
        newHistory.history.map((entry) => entry.action),
        ['CREATED', 'SUSPENDED', 'REACTIVATED', 'TERMINATED'],
      );
      assert.ok(newHistory.history.every((entry) => entry.actorId === operatorA.user.id));
      assert.ok(newHistory.history.every((entry) => entry.actorRole === 'TVDE_OPERATOR'));
      const replacedEntry = oldHistory.history.find((entry) => entry.action === 'REPLACED');
      assert.ok(replacedEntry);
      assert.equal(
        (replacedEntry.metadata as { replacedByAssignmentId?: string }).replacedByAssignmentId,
        changed.id,
      );
    });

    assert.equal(network.blockedPosts, 0);
    console.log(`\n${passed} Part 8 assignment tests passed.`);
  } finally {
    await cleanup();
  }
}

run()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    process.exit(process.exitCode ?? 0);
  });
