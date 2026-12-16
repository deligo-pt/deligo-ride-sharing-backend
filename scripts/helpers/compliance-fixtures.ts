/**
 * What a Driver needs beyond the base KYC set to be eligible: verified Group 2 and CMTVDE
 * certificates, a verified IMT registration and a verified criminal record.
 */
import type { ExtendedPrismaClient } from '../../src/config/db';

const FUTURE = new Date(Date.now() + 365 * 86_400_000);
const ISSUED = new Date('2020-01-01T00:00:00.000Z');

/** Spread into `driverProfile.create` / `update` data. */
export const verifiedCompliance = () => ({
  // An eligible Driver's account is ACTIVE (Part 4 addendum); a new one starts PENDING_ACTIVATION.
  accountStatus: 'ACTIVE' as const,
  imtRegistrationExpiresAt: FUTURE,
  criminalRecordStatus: 'VALID' as const,
  criminalRecordCheckedAt: new Date(),
  criminalRecordValidUntil: FUTURE,
});

export const addQualifications = async (
  db: ExtendedPrismaClient,
  driverProfileId: string,
  uploadedById: string,
): Promise<void> => {
  for (const type of ['GROUP_2', 'CMTVDE'] as const) {
    await db.driverDocumentRecord.create({
      data: {
        driverProfileId,
        type,
        version: 1,
        isCurrent: true,
        status: 'VERIFIED',
        issuedAt: ISSUED,
        expiresAt: FUTURE,
        submittedAt: new Date(),
        uploadedById,
        reviewedAt: new Date(),
        reviewedById: uploadedById,
      },
    });
  }
};

/** The four mandatory Vehicle documents, current and verified. */
export const addVehicleDocuments = async (
  db: ExtendedPrismaClient,
  vehicleId: string,
  uploadedById: string,
): Promise<void> => {
  for (const category of [
    'VEHICLE_REGISTRATION_CERTIFICATE',
    'INSURANCE_CERTIFICATE',
    'PERIODIC_INSPECTION_CERTIFICATE',
    'TVDE_REGISTRATION_EVIDENCE',
  ] as const) {
    await db.vehicleDocument.create({
      data: {
        vehicleId,
        category,
        fileUrl: 'http://localhost:9001/deligo-ride-sharing/vehicle-doc.pdf',
        version: 1,
        isCurrent: true,
        status: 'VERIFIED',
        issuedAt: ISSUED,
        expiresAt: FUTURE,
        uploadedById,
        submittedAt: new Date(),
        reviewedAt: new Date(),
      },
    });
  }
};
