import type { Prisma } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { notifyVehicleParties, systemVehicleActor } from './vehicle.notification';
import { presentVehicleDetail, vehicleDetailSelect, type VehicleDetailRow } from './vehicle.util';
import { EligibilityService } from '../driver/eligibility.service';

const isPast = (date: Date | null, now: Date): boolean =>
  date !== null && date.getTime() <= now.getTime();

const hasTvdeRegistrationData = (vehicle: VehicleDetailRow): boolean =>
  Boolean(
    vehicle.imtRegistrationNumber ||
    vehicle.imtRegistrationDate ||
    vehicle.tvdeRegistrationNumber ||
    vehicle.tvdeRegistrationDate ||
    vehicle.tvdeRegistrationExpiryDate ||
    vehicle.tvdeRegistrationEvidenceUrl,
  );

export interface ExpiredCompliance {
  expiredDocuments: VehicleDetailRow['documents'];
  expiredFields: string[];
}

/** Pure: which documents/vehicle dates have lapsed at `now`. */
export const findExpiredCompliance = (vehicle: VehicleDetailRow, now: Date): ExpiredCompliance => {
  const expiredDocuments = vehicle.documents.filter(
    (document) => document.isCurrent && isPast(document.expiresAt, now),
  );

  const expiredFields = [
    [vehicle.registrationExpiryDate, 'registrationExpiryDate'],
    [vehicle.insuranceExpiryDate, 'insuranceExpiryDate'],
    [vehicle.inspectionExpiryDate, 'inspectionExpiryDate'],
    ...(hasTvdeRegistrationData(vehicle)
      ? [[vehicle.tvdeRegistrationExpiryDate, 'tvdeRegistrationExpiryDate'] as const]
      : []),
  ]
    .filter(([date]) => isPast(date as Date | null, now))
    .map(([, label]) => label as string);

  return { expiredDocuments, expiredFields };
};

const expireDocumentsAndHistory = async (
  tx: TransactionClient,
  vehicle: VehicleDetailRow,
  now: Date,
): Promise<void> => {
  for (const document of vehicle.documents) {
    if (!document.isCurrent || !isPast(document.expiresAt, now)) continue;
    if (document.status === 'EXPIRED') continue;

    await tx.vehicleDocument.update({
      where: { id: document.id },
      data: { status: 'EXPIRED' },
    });

    await tx.vehicleHistory.create({
      data: {
        vehicleId: vehicle.id,
        documentId: document.id,
        action: 'DOCUMENT_EXPIRED',
        fromStatus: vehicle.approvalStatus,
        toStatus: vehicle.approvalStatus,
        fromDocumentStatus: document.status,
        toDocumentStatus: 'EXPIRED',
        actorId: systemVehicleActor.id,
        actorRole: systemVehicleActor.role,
        reason: 'Document expiry date passed',
        metadata: {
          category: document.category,
          expiresAt: document.expiresAt?.toISOString() ?? null,
        },
      },
    });
  }
};

const syncOne = async (vehicle: VehicleDetailRow, now: Date): Promise<VehicleDetailRow | null> => {
  const compliance = findExpiredCompliance(vehicle, now);
  const hasExpiredDocuments = compliance.expiredDocuments.length > 0;
  const shouldExpireVehicle =
    vehicle.approvalStatus === 'APPROVED' &&
    (hasExpiredDocuments || compliance.expiredFields.length > 0);

  if (!hasExpiredDocuments && !shouldExpireVehicle) {
    return null;
  }

  const updated = await prisma.$transaction(async (tx) => {
    await expireDocumentsAndHistory(tx, vehicle, now);

    if (!shouldExpireVehicle) {
      return tx.vehicle.findUniqueOrThrow({
        where: { id: vehicle.id },
        select: vehicleDetailSelect,
      });
    }

    await tx.vehicle.update({
      where: { id: vehicle.id },
      data: {
        approvalStatus: 'EXPIRED',
        previousStatus: 'APPROVED',
        expiredAt: now,
      },
    });

    await tx.vehicleHistory.create({
      data: {
        vehicleId: vehicle.id,
        action: 'EXPIRED',
        fromStatus: 'APPROVED',
        toStatus: 'EXPIRED',
        actorId: systemVehicleActor.id,
        actorRole: systemVehicleActor.role,
        reason: 'A mandatory vehicle document or date has expired',
        metadata: {
          expiredDocuments: compliance.expiredDocuments.map((document) => ({
            id: document.id,
            category: document.category,
            expiresAt: document.expiresAt?.toISOString() ?? null,
          })),
          expiredFields: compliance.expiredFields,
        },
      },
    });

    return tx.vehicle.findUniqueOrThrow({
      where: { id: vehicle.id },
      select: vehicleDetailSelect,
    });
  });

  if (shouldExpireVehicle) {
    const labels = [
      ...new Set([
        ...compliance.expiredFields,
        ...compliance.expiredDocuments.map((document) => document.category),
      ]),
    ];
    notifyVehicleParties(
      vehicle,
      'Vehicle expired',
      `Your vehicle expired because mandatory compliance evidence has lapsed: ${labels.join(', ')}.`,
      {
        status: 'EXPIRED',
        expiredFields: compliance.expiredFields,
        expiredDocuments: compliance.expiredDocuments.map((document) => document.id),
      },
    );
  }
  void EligibilityService.observeDriversForVehicle(vehicle.id, 'VEHICLE_CHANGE');

  return updated;
};

/** Synchronises one vehicle, for detail endpoints and targeted checks. */
const syncVehicle = async (vehicleId: string, now = new Date()) => {
  const vehicle = await prisma.vehicle.findUnique({
    where: { id: vehicleId },
    select: vehicleDetailSelect,
  });
  if (!vehicle) return null;

  const updated = await syncOne(vehicle, now);
  return updated ? presentVehicleDetail(updated) : null;
};

/**
 * Synchronises every vehicle that has a lapsed current document, or is APPROVED and has a lapsed
 * mandatory date. The optional `where` scopes the read path to the current Operator/list filter.
 */
const syncMatching = async (where: Prisma.VehicleWhereInput = {}, now = new Date()) => {
  const dueWhere: Prisma.VehicleWhereInput = {
    OR: [
      { documents: { some: { isCurrent: true, expiresAt: { lte: now } } } },
      {
        AND: [
          { approvalStatus: 'APPROVED' },
          {
            OR: [
              { registrationExpiryDate: { lte: now } },
              { insuranceExpiryDate: { lte: now } },
              { inspectionExpiryDate: { lte: now } },
              { tvdeRegistrationExpiryDate: { lte: now } },
            ],
          },
        ],
      },
    ],
  };

  const vehicles = await prisma.vehicle.findMany({
    where: { AND: [where, dueWhere] },
    select: { id: true },
  });

  let expiredVehicles = 0;
  for (const { id } of vehicles) {
    try {
      const result = await syncVehicle(id, now);
      if (result?.status === 'EXPIRED' && result.previousStatus === 'APPROVED') {
        expiredVehicles += 1;
      }
    } catch (err) {
      console.error(`[VehicleExpiry] Could not synchronise vehicle ${id}:`, err);
    }
  }

  return { scanned: vehicles.length, expiredVehicles };
};

/** Daily maintenance sweep. Safe to run repeatedly. */
const sweep = async (now = new Date()) => syncMatching({}, now);

export const VehicleExpiryService = {
  findExpiredCompliance,
  syncVehicle,
  syncMatching,
  sweep,
};
