import { withoutAuditedUsers } from './audited-users';
import crypto from 'node:crypto';
import type { ExtendedPrismaClient } from '../../src/config/db';
import { addQualifications, verifiedCompliance } from './compliance-fixtures';

const FUTURE = new Date(Date.now() + 365 * 86_400_000);
const PAST = new Date(Date.now() - 86_400_000);
const ISSUED = new Date('2020-01-01T00:00:00.000Z');
const DOC_URL = 'http://localhost:9001/deligo-ride-sharing/part9-doc.pdf';

export interface Part9Fixtures {
  operatorId: string;
  primaryDriverProfileId: string;
  primaryDriverUserId: string;
  expiredDocumentDriverProfileId: string;
  eligibleDriverProfileId: string;
  foreignDriverProfileId: string;
  cleanup: () => Promise<void>;
}

interface Created {
  userIds: string[];
  operatorIds: string[];
  profileIds: string[];
  vehicleIds: string[];
}

/**
 * Dedicated Part 9 fixtures. Never uses the seeded ready Driver or its assignment, so the suite is
 * repeatable and leaves the local development data unchanged.
 */
export const createPart9Fixtures = async (
  db: ExtendedPrismaClient,
  ownerEmail: string,
): Promise<Part9Fixtures> => {
  const run = crypto.randomBytes(4).toString('hex');
  let seq = 0;
  const next = (prefix: string): string => `${prefix}-${run}-${++seq}`;
  const email = (label: string): string => `part9.${run}.${label}@deligo.test`;

  const created: Created = { userIds: [], operatorIds: [], profileIds: [], vehicleIds: [] };

  const owner = await db.user.findUnique({
    where: { email: ownerEmail },
    select: { tvdeOperatorProfile: { select: { id: true, status: true } } },
  });
  const operatorId = owner?.tvdeOperatorProfile?.id;
  if (!operatorId || owner.tvdeOperatorProfile?.status !== 'APPROVED') {
    throw new Error('A seeded APPROVED Operator owner is required. Run `npm run seed:dev`.');
  }

  const makeUser = async (label: string, role: 'DRIVER' | 'TVDE_OPERATOR') => {
    const user = await db.user.create({
      data: {
        email: email(label),
        role,
        status: 'ACTIVE',
        isEmailVerified: true,
        referralCode: `P9${run}${String(++seq).toUpperCase()}`,
      },
      select: { id: true, email: true },
    });
    created.userIds.push(user.id);
    return user;
  };

  const makeDriver = async (
    label: string,
    options: {
      operatorId?: string;
      licenceExpiresAt?: Date;
      documentExpiresAt?: Date;
    } = {},
  ) => {
    const user = await makeUser(label, 'DRIVER');
    const profile = await db.driverProfile.create({
      data: {
        userId: user.id,
        kycStatus: 'APPROVED',
        licenseNumber: next('DL'),
        licenseExpiresAt: options.licenceExpiresAt ?? FUTURE,
        imtDriverRegistrationNumber: next('IMT-DRV'),
        ...verifiedCompliance(),
        isAvailable: false,
      },
      select: { id: true },
    });
    created.profileIds.push(profile.id);
    await addQualifications(db, profile.id, user.id);

    await db.driverDocument.create({
      data: {
        driverProfileId: profile.id,
        verificationStatus: 'APPROVED',
        drivingLicenseUrl: DOC_URL,
        drivingLicenseExpiresAt:
          options.documentExpiresAt ?? options.licenceExpiresAt ?? FUTURE,
        nationalIdUrl: DOC_URL,
        driverSelfieUrl: DOC_URL,
        proofOfAddressUrl: DOC_URL,
        taxIdUrl: DOC_URL,
      },
    });

    if (options.operatorId) {
      await db.driverOperatorAssociation.create({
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
      });
    }

    return { user, profile };
  };

  const makeVehicle = async (operator: { id: string; userId: string }) => {
    const vehicle = await db.vehicle.create({
      data: {
        tvdeOperatorId: operator.id,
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
        createdById: operator.userId,
      },
      select: { id: true },
    });
    created.vehicleIds.push(vehicle.id);

    for (const category of [
      'VEHICLE_REGISTRATION_CERTIFICATE',
      'INSURANCE_CERTIFICATE',
      'PERIODIC_INSPECTION_CERTIFICATE',
      'TVDE_REGISTRATION_EVIDENCE',
    ] as const) {
      await db.vehicleDocument.create({
        data: {
          vehicleId: vehicle.id,
          category,
          fileUrl: DOC_URL,
          version: 1,
          isCurrent: true,
          status: 'VERIFIED',
          issuedAt: ISSUED,
          expiresAt: FUTURE,
          uploadedById: operator.userId,
          submittedAt: new Date(),
          reviewedAt: new Date(),
          reviewedById: operator.userId,
        },
      });
    }

    return vehicle;
  };

  const primary = await makeDriver('primary', { operatorId });
  const expiredDocument = await makeDriver('expired-document', {
    operatorId,
    licenceExpiresAt: PAST,
    documentExpiresAt: PAST,
  });

  const foreignOperatorUser = await makeUser('foreign-operator', 'TVDE_OPERATOR');
  const foreignOperator = await db.tvdeOperator.create({
    data: {
      userId: foreignOperatorUser.id,
      tradingName: `Part 9 foreign ${run}`,
      legalCompanyName: `Part 9 foreign ${run} Lda`,
      imtLicenceNumber: next('IMT-OP'),
      nif: next('NIF-OP'),
      licenceExpiresAt: FUTURE,
      status: 'APPROVED',
      submittedAt: new Date(),
    },
    select: { id: true },
  });
  created.operatorIds.push(foreignOperator.id);
  const foreign = await makeDriver('foreign-driver', { operatorId: foreignOperator.id });

  const eligible = await makeDriver('eligible', { operatorId });
  const eligibleVehicle = await makeVehicle({ id: operatorId, userId: primary.user.id });
  await db.driverVehicleAssignment.create({
    data: {
      driverProfileId: eligible.profile.id,
      vehicleId: eligibleVehicle.id,
      tvdeOperatorId: operatorId,
      status: 'ACTIVE',
      assignedById: primary.user.id,
      assignedAt: new Date(),
      activatedAt: new Date(),
    },
  });

  const cleanup = async (): Promise<void> => {
    const assignments = await db.driverVehicleAssignment.findMany({
      where: {
        OR: [
          { driverProfileId: { in: created.profileIds } },
          { vehicleId: { in: created.vehicleIds } },
          { tvdeOperatorId: { in: created.operatorIds } },
        ],
      },
      select: { id: true },
    });
    const assignmentIds = assignments.map((assignment) => assignment.id);

    await db.driverEligibilityOverride.deleteMany({
      where: { driverProfileId: { in: created.profileIds } },
    });
    await db.driverEligibilityAudit.deleteMany({
      where: { driverProfileId: { in: created.profileIds } },
    });
    await db.driverEligibilityHistory.deleteMany({
      where: { driverProfileId: { in: created.profileIds } },
    });
    await db.driverVehicleAssignmentHistory.deleteMany({
      where: { assignmentId: { in: assignmentIds } },
    });
    await db.driverVehicleAssignment.deleteMany({ where: { id: { in: assignmentIds } } });
    await db.driverOperatorAssociationHistory.deleteMany({
      where: {
        association: {
          is: {
            OR: [
              { tvdeOperatorId: { in: created.operatorIds } },
              { driverProfileId: { in: created.profileIds } },
            ],
          },
        },
      },
    });
    await db.driverOperatorAssociation.deleteMany({
      where: {
        OR: [
          { tvdeOperatorId: { in: created.operatorIds } },
          { driverProfileId: { in: created.profileIds } },
        ],
      },
    });
    await db.vehicleHistory.deleteMany({ where: { vehicleId: { in: created.vehicleIds } } });
    await db.vehicleDocument.deleteMany({ where: { vehicleId: { in: created.vehicleIds } } });
    await db.vehicle.deleteMany({ where: { id: { in: created.vehicleIds } } });
    await db.driverDocumentRecord.deleteMany({
      where: { driverProfileId: { in: created.profileIds } },
    });
    await db.driverDocument.deleteMany({ where: { driverProfileId: { in: created.profileIds } } });
    await db.driverProfile.deleteMany({ where: { id: { in: created.profileIds } } });
    await db.operatorMember.deleteMany({
      where: {
        OR: [{ userId: { in: created.userIds } }, { tvdeOperatorId: { in: created.operatorIds } }],
      },
    });
    await db.tvdeOperator.deleteMany({ where: { id: { in: created.operatorIds } } });
    await db.session.deleteMany({ where: { userId: { in: created.userIds } } });
    await db.user.deleteMany({
        where: { id: { in: await withoutAuditedUsers(db, created.userIds) } },
      });
  };

  return {
    operatorId,
    primaryDriverProfileId: primary.profile.id,
    primaryDriverUserId: primary.user.id,
    expiredDocumentDriverProfileId: expiredDocument.profile.id,
    eligibleDriverProfileId: eligible.profile.id,
    foreignDriverProfileId: foreign.profile.id,
    cleanup,
  };
};
