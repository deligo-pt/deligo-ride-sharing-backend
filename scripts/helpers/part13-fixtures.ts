/**
 * Isolated Part 13 fixtures: a fresh approved Operator, an eligible Driver with an approved Vehicle
 * and active assignment, a Fleet Manager with DRIVER_VIEW, and an Admin. The full Postman suite runs
 * earlier folders that terminate the seeded driver's assignment; Part 13 must not depend on that
 * mutable seed state.
 */
import crypto from 'node:crypto';
import bcrypt from 'bcrypt';
import type { ExtendedPrismaClient } from '../../src/config/db';
import { addQualifications, addVehicleDocuments, verifiedCompliance } from './compliance-fixtures';
import { grantAdminPermissions } from './admin-permissions';

const DAY = 86_400_000;
const FUTURE = new Date(Date.now() + 365 * DAY);
const ISSUED = new Date('2020-01-01T00:00:00.000Z');
const DOC_URL = 'http://localhost:9001/deligo-ride-sharing/part13-doc.pdf';

export interface Part13Fixtures {
  operatorId: string;
  operatorEmail: string;
  driverUserId: string;
  driverProfileId: string;
  driverEmail: string;
  secondDriverUserId: string;
  secondDriverProfileId: string;
  secondDriverEmail: string;
  fleetEmail: string;
  adminEmail: string;
  password: string;
  cleanup: () => Promise<void>;
}

export const createPart13Fixtures = async (db: ExtendedPrismaClient): Promise<Part13Fixtures> => {
  const run = crypto.randomBytes(4).toString('hex');
  const password = 'Part13@123';
  const email = (label: string): string => `part13.${run}.${label}@deligo.test`;
  const operatorEmail = email('operator');
  const driverEmail = email('driver');
  const fleetEmail = email('fleet');
  const adminEmail = email('admin');
  const secondDriverEmail = email('driver2');
  const userIds: string[] = [];
  let operatorId = '';
  let driverProfileId = '';
  let vehicleId = '';
  let secondDriverProfileId = '';
  let secondVehicleId = '';

  const createUser = async (
    userEmail: string,
    role: 'TVDE_OPERATOR' | 'DRIVER' | 'FLEET_MANAGER' | 'ADMIN',
  ) => {
    const user = await db.user.create({
      data: {
        email: userEmail,
        role,
        status: 'ACTIVE',
        isEmailVerified: true,
        referralCode: `P13${crypto.randomBytes(5).toString('hex')}`.toUpperCase(),
      },
      select: { id: true },
    });
    userIds.push(user.id);
    await db.account.create({
      data: {
        userId: user.id,
        provider: 'CREDENTIALS',
        providerAccountId: user.id,
        email: userEmail,
        passwordHash: await bcrypt.hash(password, 10),
      },
    });
    return user.id;
  };

  try {
    const operatorUserId = await createUser(operatorEmail, 'TVDE_OPERATOR');
    const operator = await db.tvdeOperator.create({
      data: {
        userId: operatorUserId,
        tradingName: `Part13 Operator ${run}`,
        imtLicenceNumber: `P13-IMT-${run}`,
        licenceIssuedAt: ISSUED,
        licenceExpiresAt: FUTURE,
        status: 'APPROVED',
      },
      select: { id: true },
    });
    operatorId = operator.id;

    const createEligibleDriver = async (label: string) => {
      const userEmail = email(label);
      const userId = await createUser(userEmail, 'DRIVER');
      const profile = await db.driverProfile.create({
        data: {
          userId,
          kycStatus: 'APPROVED',
          licenseNumber: `P13-DL-${run}-${label}`,
          licenseExpiresAt: FUTURE,
          imtDriverRegistrationNumber: `P13-IMT-DRV-${run}-${label}`,
          ...verifiedCompliance(),
          isAvailable: true,
        },
        select: { id: true },
      });
      await addQualifications(db, profile.id, userId);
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
          tvdeOperatorId: operator.id,
          status: 'ACTIVE',
          initiatedBy: 'OPERATOR',
          requestedById: userId,
          driverConsentAt: new Date(),
          operatorApprovedAt: new Date(),
          activatedAt: new Date(),
        },
      });

      const vehicle = await db.vehicle.create({
        data: {
          tvdeOperatorId: operator.id,
          vehicleClass: 'ECONOMY',
          vehicleType: 'Sedan',
          brand: 'Toyota',
          model: 'Corolla',
          year: 2023,
          color: 'White',
          licensePlate: `P13-${run}-${label}`.toUpperCase(),
          capacity: 4,
          vin: `P13VIN${run}${label}`.toUpperCase(),
          registrationNumber: `P13-REG-${run}-${label}`,
          registrationAuthority: 'IMT',
          registrationDate: ISSUED,
          registrationExpiryDate: FUTURE,
          registrationDocumentUrl: DOC_URL,
          insuranceProvider: 'Part13 Insurer',
          insurancePolicyNumber: `P13-POL-${run}-${label}`,
          insuranceStartDate: ISSUED,
          insuranceExpiryDate: FUTURE,
          insuranceDocumentUrl: DOC_URL,
          inspectionType: 'PERIODIC',
          inspectionDate: ISSUED,
          inspectionExpiryDate: FUTURE,
          inspectionDocumentUrl: DOC_URL,
          tvdeRegistrationNumber: `P13-TVDE-${run}-${label}`,
          tvdeRegistrationDate: ISSUED,
          tvdeRegistrationExpiryDate: FUTURE,
          tvdeRegistrationEvidenceUrl: DOC_URL,
          approvalStatus: 'APPROVED',
          submittedAt: new Date(),
          approvedAt: new Date(),
          createdById: operatorUserId,
        },
        select: { id: true },
      });
      await addVehicleDocuments(db, vehicle.id, operatorUserId);
      await db.driverVehicleAssignment.create({
        data: {
          driverProfileId: profile.id,
          vehicleId: vehicle.id,
          tvdeOperatorId: operator.id,
          status: 'ACTIVE',
          assignedById: operatorUserId,
          assignedAt: new Date(),
          activatedAt: new Date(),
        },
      });
      return { userId, profileId: profile.id, vehicleId: vehicle.id, email: userEmail };
    };

    const first = await createEligibleDriver('driver');
    driverProfileId = first.profileId;
    vehicleId = first.vehicleId;

    const second = await createEligibleDriver('driver2');
    secondDriverProfileId = second.profileId;
    secondVehicleId = second.vehicleId;

    const fleetUserId = await createUser(fleetEmail, 'FLEET_MANAGER');
    await db.operatorMember.create({
      data: {
        userId: fleetUserId,
        tvdeOperatorId: operator.id,
        status: 'ACTIVE',
        permissions: ['DRIVER_VIEW', 'ASSIGNMENT_VIEW', 'VEHICLE_VIEW'],
        activatedAt: new Date(),
      },
    });

    const adminUserId = await createUser(adminEmail, 'ADMIN');
    await db.adminProfile.create({ data: { userId: adminUserId, department: 'OPERATIONS' } });
    await grantAdminPermissions(adminUserId);

    const cleanup = async (): Promise<void> => {
      const profileIds = [driverProfileId, secondDriverProfileId];
      const vehicleIds = [vehicleId, secondVehicleId];
      const assignments = await db.rideAssignment.findMany({
        where: { driverProfileId: { in: profileIds } },
        select: { id: true },
      });
      await db.rideAssignment.deleteMany({
        where: { driverProfileId: { in: profileIds } },
      });
      await db.rideStatusHistory.deleteMany({
        where: { ride: { driverProfileId: { in: profileIds } } },
      });
      await db.rideEventOutbox.deleteMany({
        where: { ride: { driverProfileId: { in: profileIds } } },
      });
      await db.rideOffer.deleteMany({ where: { driverProfileId: { in: profileIds } } });
      await db.driverVehicleAssignmentHistory.deleteMany({
        where: { assignmentId: { in: assignments.map((a) => a.id) } },
      });
      await db.driverVehicleAssignment.deleteMany({
        where: { driverProfileId: { in: profileIds } },
      });
      await db.driverOperatorAssociation.deleteMany({
        where: { driverProfileId: { in: profileIds } },
      });
      await db.driverDocument.deleteMany({ where: { driverProfileId: { in: profileIds } } });
      await db.driverDocumentRecord.deleteMany({ where: { driverProfileId: { in: profileIds } } });
      await db.driverEligibility.deleteMany({ where: { driverProfileId: { in: profileIds } } });
      await db.driverEligibilityHistory.deleteMany({
        where: { driverProfileId: { in: profileIds } },
      });
      await db.driverEligibilityAudit.deleteMany({
        where: { driverProfileId: { in: profileIds } },
      });
      await db.driverProfile.deleteMany({ where: { id: { in: profileIds } } });
      await db.vehicleDocument.deleteMany({ where: { vehicleId: { in: vehicleIds } } });
      await db.vehicleHistory.deleteMany({ where: { vehicleId: { in: vehicleIds } } });
      await db.vehicle.deleteMany({ where: { id: { in: vehicleIds } } });
      await db.operatorMember.deleteMany({ where: { tvdeOperatorId: operatorId } });
      await db.tvdeOperator.deleteMany({ where: { id: operatorId } });
      const adminProfiles = await db.adminProfile.findMany({
        where: { userId: { in: userIds } },
        select: { id: true },
      });
      // Admin audit rows are append-only and may reference fixture accounts. Keep only the accounts
      // referenced by those immutable rows; the test database is throwaway.
      const auditRefs = await db.adminAuditLog.findMany({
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
      await db.adminProfile.deleteMany({
        where: {
          id: {
            in: adminProfiles
              .map((profile) => profile.id)
              .filter((id) => !auditedAdminProfileIds.has(id)),
          },
        },
      });
      await db.session.deleteMany({ where: { userId: { in: userIds } } });
      await db.user.deleteMany({
        where: { id: { in: userIds.filter((id) => !auditedUserIds.has(id)) } },
      });
    };

    return {
      operatorId,
      operatorEmail,
      driverUserId: first.userId,
      driverProfileId,
      driverEmail,
      secondDriverUserId: second.userId,
      secondDriverProfileId,
      secondDriverEmail,
      fleetEmail,
      adminEmail,
      password,
      cleanup,
    };
  } catch (err) {
    // Best effort: remove anything already created.
    await db.operatorMember
      .deleteMany({ where: { tvdeOperatorId: operatorId } })
      .catch(() => undefined);
    await db.tvdeOperator.deleteMany({ where: { id: operatorId } }).catch(() => undefined);
    await db.session.deleteMany({ where: { userId: { in: userIds } } }).catch(() => undefined);
    await db.user.deleteMany({ where: { id: { in: userIds } } }).catch(() => undefined);
    throw err;
  }
};
