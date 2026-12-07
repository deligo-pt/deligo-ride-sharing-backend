import type { Prisma } from '@prisma/client';

/**
 * A Driver's current vehicle is the Vehicle of the Driver's ACTIVE DriverVehicleAssignment.
 * (The database allows at most one ACTIVE assignment per driver, so `take: 1` is exact.)
 */
export const activeAssignmentArgs = {
  where: { status: 'ACTIVE' },
  take: 1,
} as const;

/** Filter for drivers whose current vehicle matches `vehicle`. */
export const driverHasVehicle = (
  vehicle: Prisma.VehicleWhereInput = {},
): Prisma.DriverProfileWhereInput => ({
  vehicleAssignments: { some: { status: 'ACTIVE', vehicle } },
});

/** The vehicle out of a `vehicleAssignments` list loaded with `activeAssignmentArgs`. */
export const currentVehicleOf = <V>(assignments: ReadonlyArray<{ vehicle: V }>): V | null =>
  assignments[0]?.vehicle ?? null;

/** Replaces `vehicleAssignments` on a driver row with the flat `vehicle` that callers expect. */
export const withCurrentVehicle = <D extends { vehicleAssignments: Array<{ vehicle: unknown }> }>(
  driver: D,
): Omit<D, 'vehicleAssignments'> & {
  vehicle: D['vehicleAssignments'][number]['vehicle'] | null;
} => {
  const { vehicleAssignments, ...rest } = driver;
  return { ...rest, vehicle: currentVehicleOf(vehicleAssignments) };
};

/**
 * Like `withCurrentVehicle`, for rows whose type is only known at run time (queries that select
 * different fields per caller): a driver row carrying `vehicleAssignments` gets a flat `vehicle`,
 * any other row is returned as it is.
 */
export const flattenCurrentVehicle = <D extends object>(
  driver: D,
): D | (Omit<D, 'vehicleAssignments'> & { vehicle: unknown }) => {
  if (!('vehicleAssignments' in driver) || !Array.isArray(driver.vehicleAssignments)) {
    return driver;
  }

  const { vehicleAssignments, ...rest } = driver;
  const first: unknown = vehicleAssignments[0];
  const vehicle =
    typeof first === 'object' && first !== null && 'vehicle' in first ? first.vehicle : null;

  return { ...rest, vehicle };
};

export const vehicleUserSummarySelect = {
  id: true,
  firstName: true,
  lastName: true,
  email: true,
  phone: true,
} as const;

export const vehicleOperatorSummarySelect = {
  id: true,
  userId: true,
  tradingName: true,
  legalCompanyName: true,
  status: true,
  imtLicenceNumber: true,
  licenceExpiresAt: true,
  city: true,
  contactEmail: true,
  contactPhone: true,
} as const;

export const vehicleDocumentSelect = {
  id: true,
  vehicleId: true,
  category: true,
  label: true,
  documentNumber: true,
  fileUrl: true,
  issuedAt: true,
  expiresAt: true,
  version: true,
  isCurrent: true,
  status: true,
  uploadedById: true,
  submittedAt: true,
  reviewedById: true,
  reviewedAt: true,
  rejectionReason: true,
  createdAt: true,
  updatedAt: true,
  uploadedBy: { select: vehicleUserSummarySelect },
  reviewedBy: { select: vehicleUserSummarySelect },
} as const;

export const vehicleHistorySelect = {
  id: true,
  vehicleId: true,
  documentId: true,
  action: true,
  fromStatus: true,
  toStatus: true,
  fromDocumentStatus: true,
  toDocumentStatus: true,
  actorId: true,
  actorRole: true,
  reason: true,
  metadata: true,
  createdAt: true,
  actor: { select: vehicleUserSummarySelect },
} as const;

export const vehicleBaseSelect = {
  id: true,
  tvdeOperatorId: true,
  vehicleClass: true,
  vehicleType: true,
  brand: true,
  model: true,
  year: true,
  color: true,
  licensePlate: true,
  capacity: true,
  vin: true,

  registrationNumber: true,
  registrationAuthority: true,
  registrationDate: true,
  registrationDocumentUrl: true,
  registrationExpiryDate: true,

  insuranceProvider: true,
  insurancePolicyNumber: true,
  insuranceStartDate: true,
  insuranceDocumentUrl: true,
  insuranceExpiryDate: true,

  inspectionType: true,
  inspectionDate: true,
  inspectionExpiryDate: true,
  inspectionDocumentUrl: true,

  imtRegistrationNumber: true,
  imtRegistrationDate: true,
  tvdeRegistrationNumber: true,
  tvdeRegistrationDate: true,
  tvdeRegistrationExpiryDate: true,
  tvdeRegistrationEvidenceUrl: true,

  photoUrls: true,
  approvalStatus: true,
  previousStatus: true,
  adminNote: true,
  rejectionReason: true,
  suspensionReason: true,
  deactivationReason: true,

  submittedAt: true,
  reviewedAt: true,
  approvedAt: true,
  suspendedAt: true,
  deactivatedAt: true,
  expiredAt: true,

  createdById: true,
  reviewedById: true,
  createdAt: true,
  updatedAt: true,

  tvdeOperator: { select: vehicleOperatorSummarySelect },
  createdBy: { select: vehicleUserSummarySelect },
  reviewedBy: { select: vehicleUserSummarySelect },
  assignments: {
    ...activeAssignmentArgs,
    select: {
      id: true,
      status: true,
      assignedAt: true,
      activatedAt: true,
      driverProfile: {
        select: {
          id: true,
          licenseNumber: true,
          kycStatus: true,
          isAvailable: true,
          user: { select: vehicleUserSummarySelect },
        },
      },
    },
  },
} as const satisfies Prisma.VehicleSelect;

export const vehicleDetailSelect = {
  ...vehicleBaseSelect,
  documents: {
    orderBy: [{ category: 'asc' }, { version: 'desc' }],
    select: vehicleDocumentSelect,
  },
  history: {
    orderBy: { createdAt: 'desc' },
    select: vehicleHistorySelect,
  },
} as const satisfies Prisma.VehicleSelect;

export type VehicleBaseRow = Prisma.VehicleGetPayload<{ select: typeof vehicleBaseSelect }>;
export type VehicleDetailRow = Prisma.VehicleGetPayload<{ select: typeof vehicleDetailSelect }>;
export type VehicleDocumentRow = Prisma.VehicleDocumentGetPayload<{
  select: typeof vehicleDocumentSelect;
}>;
export type VehicleHistoryRow = Prisma.VehicleHistoryGetPayload<{
  select: typeof vehicleHistorySelect;
}>;

export const presentVehicleDocument = (document: VehicleDocumentRow, now = new Date()) => ({
  ...document,
  isExpired: document.expiresAt !== null && document.expiresAt.getTime() <= now.getTime(),
});

export const presentVehicleHistory = (entry: VehicleHistoryRow) => entry;

/**
 * Compatibility aliases: the stored names predate Part 7, but the Part 7 API exposes the
 * business-facing names as well.
 */
export const presentVehicle = (row: VehicleBaseRow) => {
  const { assignments, tvdeOperator, createdBy, reviewedBy, approvalStatus, ...vehicle } = row;

  return {
    ...vehicle,
    status: approvalStatus,
    approvalStatus,
    make: vehicle.brand,
    registrationPlate: vehicle.licensePlate,
    passengerCapacity: vehicle.capacity,
    vehicleCategory: vehicle.vehicleType,
    operator: tvdeOperator,
    createdBy,
    reviewedBy,
    activeAssignment: assignments[0] ?? null,
    assignedDriver: assignments[0]?.driverProfile ?? null,
  };
};

export const presentVehicleDetail = (row: VehicleDetailRow) => {
  const { documents, history, ...base } = row;

  return {
    ...presentVehicle(base),
    documents: documents.map((document) => presentVehicleDocument(document)),
    currentDocuments: documents
      .filter((document) => document.isCurrent)
      .map((document) => presentVehicleDocument(document)),
    history: history.map(presentVehicleHistory),
  };
};
