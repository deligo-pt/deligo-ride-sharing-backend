import crypto from 'node:crypto';
import bcrypt from 'bcrypt';
import type { ExtendedPrismaClient } from '../../src/config/db';
import {
  addQualifications,
  addVehicleDocuments,
  verifiedCompliance,
} from './compliance-fixtures';

const FUTURE = new Date(Date.now() + 365 * 86_400_000);
const ISSUED = new Date('2020-01-01T00:00:00.000Z');
const DOC_URL = 'http://localhost:9001/deligo-ride-sharing/part10-doc.pdf';

export interface Part10Fixtures {
  blockedDriverUserId: string;
  blockedDriverProfileId: string;
  blockedDriverEmail: string;
  operatorId: string;
  cleanup: () => Promise<void>;
}

interface Created {
  userIds: string[];
  operatorIds: string[];
  profileIds: string[];
  vehicleIds: string[];
}

/**
 * Dedicated Part 10 fixtures: an otherwise-eligible Driver with a manual BLOCK override, so the
 * go-online request is refused and the dispatch restriction is audited. Never touches the seeded
 * ready Driver or its assignment, and removes every row it creates.
 */
export const createPart10Fixtures = async (
  db: ExtendedPrismaClient,
  ownerEmail: string,
  password: string,
): Promise<Part10Fixtures> => {
  const run = crypto.randomBytes(4).toString('hex');
  let seq = 0;
  const next = (prefix: string): string => `${prefix}-${run}-${++seq}`;
  const email = (label: string): string => `part10.${run}.${label}@deligo.test`;

  const created: Created = { userIds: [], operatorIds: [], profileIds: [], vehicleIds: [] };

  const owner = await db.user.findUnique({
    where: { email: ownerEmail },
    select: { tvdeOperatorProfile: { select: { id: true, status: true } } },
  });
  const operatorId = owner?.tvdeOperatorProfile?.id;
  if (!operatorId || owner.tvdeOperatorProfile?.status !== 'APPROVED') {
    throw new Error('A seeded APPROVED Operator owner is required. Run `npm run seed:dev`.');
  }

  const driverEmail = email('blocked-driver');
  const driverUser = await db.user.create({
    data: {
      email: driverEmail,
      role: 'DRIVER',
      status: 'ACTIVE',
      isEmailVerified: true,
      referralCode: `P10${run}${String(++seq).toUpperCase()}`,
    },
    select: { id: true, email: true },
  });
  created.userIds.push(driverUser.id);
  await db.account.create({
    data: {
      userId: driverUser.id,
      provider: 'CREDENTIALS',
      providerAccountId: driverUser.id,
      email: driverEmail,
      passwordHash: await bcrypt.hash(password, 10),
    },
  });

  const profile = await db.driverProfile.create({
    data: {
      userId: driverUser.id,
      kycStatus: 'APPROVED',
      licenseNumber: next('DL'),
      licenseExpiresAt: FUTURE,
      imtDriverRegistrationNumber: next('IMT-DRV'),
      ...verifiedCompliance(),
      isAvailable: false,
    },
    select: { id: true },
  });
  created.profileIds.push(profile.id);
  await addQualifications(db, profile.id, driverUser.id);

  await db.driverDocument.create({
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

  await db.driverOperatorAssociation.create({
    data: {
      driverProfileId: profile.id,
      tvdeOperatorId: operatorId,
      status: 'ACTIVE',
      initiatedBy: 'OPERATOR',
      requestedById: driverUser.id,
      driverConsentAt: new Date(),
      operatorApprovedAt: new Date(),
      activatedAt: new Date(),
    },
  });

  const vehicle = await db.vehicle.create({
    data: {
      tvdeOperatorId: operatorId,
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
      createdById: driverUser.id,
    },
    select: { id: true },
  });
  created.vehicleIds.push(vehicle.id);
  await addVehicleDocuments(db, vehicle.id, driverUser.id);

  await db.driverVehicleAssignment.create({
    data: {
      driverProfileId: profile.id,
      vehicleId: vehicle.id,
      tvdeOperatorId: operatorId,
      status: 'ACTIVE',
      assignedById: driverUser.id,
      assignedAt: new Date(),
      activatedAt: new Date(),
    },
  });

  // Manual BLOCK makes the otherwise-eligible Driver TEMPORARILY_BLOCKED.
  await db.driverEligibilityOverride.create({
    data: {
      driverProfileId: profile.id,
      kind: 'BLOCK',
      reason: 'Part 10 E2E dispatch restriction',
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
      where: { association: { is: { driverProfileId: { in: created.profileIds } } } },
    });
    await db.driverOperatorAssociation.deleteMany({
      where: { driverProfileId: { in: created.profileIds } },
    });
    await db.vehicleHistory.deleteMany({ where: { vehicleId: { in: created.vehicleIds } } });
    await db.vehicleDocument.deleteMany({ where: { vehicleId: { in: created.vehicleIds } } });
    await db.vehicle.deleteMany({ where: { id: { in: created.vehicleIds } } });
    await db.driverDocumentRecord.deleteMany({
      where: { driverProfileId: { in: created.profileIds } },
    });
    await db.driverDocument.deleteMany({ where: { driverProfileId: { in: created.profileIds } } });
    await db.driverProfile.deleteMany({ where: { id: { in: created.profileIds } } });
    await db.account.deleteMany({ where: { userId: { in: created.userIds } } });
    await db.session.deleteMany({ where: { userId: { in: created.userIds } } });
    await db.user.deleteMany({ where: { id: { in: created.userIds } } });
  };

  return {
    blockedDriverUserId: driverUser.id,
    blockedDriverProfileId: profile.id,
    blockedDriverEmail: driverEmail,
    operatorId,
    cleanup,
  };
};
