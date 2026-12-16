import type { OperatorStatus, Prisma } from '@prisma/client';

export const userSummarySelect = {
  id: true,
  firstName: true,
  lastName: true,
  email: true,
  phone: true,
  profilePicture: true,
} as const;

export const driverSummarySelect = {
  id: true,
  licenseNumber: true,
  kycStatus: true,
  isAvailable: true,
  user: { select: userSummarySelect },
} as const;

export const operatorSummarySelect = {
  id: true,
  userId: true,
  tradingName: true,
  legalCompanyName: true,
  status: true,
  imtLicenceNumber: true,
  licenceExpiresAt: true,
  photoUrl: true,
  city: true,
  contactEmail: true,
  contactPhone: true,
} as const;

export const historySelect = {
  id: true,
  action: true,
  fromStatus: true,
  toStatus: true,
  actorRole: true,
  reason: true,
  metadata: true,
  createdAt: true,
  actor: {
    select: {
      id: true,
      firstName: true,
      lastName: true,
      email: true,
    },
  },
} as const;

export const associationBaseSelect = {
  id: true,
  driverProfileId: true,
  tvdeOperatorId: true,
  status: true,
  initiatedBy: true,
  requestedById: true,
  requestedAt: true,

  driverConsentAt: true,
  operatorApprovedAt: true,
  operatorApprovedById: true,
  activatedAt: true,

  suspendedAt: true,
  suspendedById: true,
  suspensionReason: true,
  previousStatus: true,

  rejectedAt: true,
  rejectionReason: true,

  contractType: true,
  contractReference: true,
  contractStartDate: true,
  contractEndDate: true,
  contractDocumentUrl: true,
  contractStatus: true,
  contractSignedAt: true,
  contractVersion: true,

  terminationRequestedAt: true,
  terminationRequestedById: true,
  terminationRequestedByParty: true,
  terminationRequestReason: true,
  terminationConfirmedAt: true,
  terminationConfirmedById: true,
  terminationRejectedAt: true,
  terminationRejectionReason: true,

  terminatedAt: true,
  terminatedById: true,
  terminationReason: true,

  createdAt: true,
  updatedAt: true,

  driverProfile: { select: driverSummarySelect },
  tvdeOperator: { select: operatorSummarySelect },
} as const satisfies Prisma.DriverOperatorAssociationSelect;

export const associationDetailSelect = {
  ...associationBaseSelect,
  history: {
    orderBy: { createdAt: 'desc' },
    select: historySelect,
  },
} as const satisfies Prisma.DriverOperatorAssociationSelect;

export type AssociationBaseRow = Prisma.DriverOperatorAssociationGetPayload<{
  select: typeof associationBaseSelect;
}>;

export type AssociationDetailRow = Prisma.DriverOperatorAssociationGetPayload<{
  select: typeof associationDetailSelect;
}>;

export type AssociationHistoryRow = Prisma.DriverOperatorAssociationHistoryGetPayload<{
  select: typeof historySelect;
}>;

export interface OperatorLicenceInfo {
  status: OperatorStatus;
  imtLicenceNumber: string | null;
  licenceExpiresAt: Date | null;
}

export const isOperatorOperational = (
  operator: OperatorLicenceInfo,
  requireLicenceExpiry: boolean,
  now: Date = new Date(),
): boolean => {
  if (operator.status !== 'APPROVED' || !operator.imtLicenceNumber) return false;
  if (!operator.licenceExpiresAt) return !requireLicenceExpiry;
  return operator.licenceExpiresAt.getTime() > now.getTime();
};

export const isOperatorReadyForActivation = (
  operator: OperatorLicenceInfo,
  now: Date = new Date(),
): boolean =>
  operator.status === 'APPROVED' &&
  Boolean(operator.imtLicenceNumber) &&
  operator.licenceExpiresAt !== null &&
  operator.licenceExpiresAt.getTime() > now.getTime();

const presentCommon = (row: AssociationBaseRow, requireLicenceExpiry: boolean) => {
  const { driverProfile, tvdeOperator, ...scalars } = row;

  return {
    ...scalars,
    driver: driverProfile,
    operator: tvdeOperator,
    operatorOperational: isOperatorOperational(tvdeOperator, requireLicenceExpiry),
    contract: {
      type: row.contractType,
      reference: row.contractReference,
      startDate: row.contractStartDate,
      endDate: row.contractEndDate,
      documentUrl: row.contractDocumentUrl,
      status: row.contractStatus,
      signedAt: row.contractSignedAt,
      version: row.contractVersion,
    },
    consent: {
      driverConsentAt: row.driverConsentAt,
      operatorApprovedAt: row.operatorApprovedAt,
      activatedAt: row.activatedAt,
    },
    suspension: {
      suspendedAt: row.suspendedAt,
      reason: row.suspensionReason,
      previousStatus: row.previousStatus,
    },
    termination: {
      requestedAt: row.terminationRequestedAt,
      requestedByParty: row.terminationRequestedByParty,
      requestReason: row.terminationRequestReason,
      confirmedAt: row.terminationConfirmedAt,
      rejectedAt: row.terminationRejectedAt,
      rejectionReason: row.terminationRejectionReason,
      terminatedAt: row.terminatedAt,
      reason: row.terminationReason,
    },
  };
};

export const presentAssociation = (row: AssociationBaseRow, requireLicenceExpiry: boolean) =>
  presentCommon(row, requireLicenceExpiry);

export const presentAssociationDetail = (
  row: AssociationDetailRow,
  requireLicenceExpiry: boolean,
) => ({
  ...presentCommon(row, requireLicenceExpiry),
  history: row.history.map((entry) => ({
    id: entry.id,
    action: entry.action,
    fromStatus: entry.fromStatus,
    toStatus: entry.toStatus,
    actorRole: entry.actorRole,
    reason: entry.reason,
    metadata: entry.metadata,
    createdAt: entry.createdAt,
    actor: entry.actor,
  })),
});
