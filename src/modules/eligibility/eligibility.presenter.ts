import type { Prisma } from '@prisma/client';
import type { EligibilityResult } from '../driver/eligibility.service';
import { driverUser } from '../driver/driver.identity';

export const LIVE_ASSOCIATION_STATUSES = [
  'ACTIVE',
  'SUSPENDED',
  'TERMINATION_REQUESTED',
] as const;

export const eligibilityUserSummarySelect = {
  id: true,
  firstName: true,
  lastName: true,
  email: true,
  phone: true,
  status: true,
  isDeleted: true,
} as const;

export const eligibilityProfileSelect = {
  id: true,
  userId: true,
  licenseNumber: true,
  licenseExpiresAt: true,
  imtDriverRegistrationNumber: true,
  kycStatus: true,
  isAvailable: true,
  createdAt: true,
  user: { select: eligibilityUserSummarySelect },
  operatorAssociations: {
    orderBy: { updatedAt: 'desc' },
    select: {
      id: true,
      status: true,
      tvdeOperatorId: true,
      tvdeOperator: {
        select: {
          id: true,
          tradingName: true,
          legalCompanyName: true,
          status: true,
        },
      },
    },
  },
} as const satisfies Prisma.DriverProfileSelect;

export const eligibilityHistorySelect = {
  id: true,
  driverProfileId: true,
  seq: true,
  previousEligible: true,
  eligible: true,
  reasonCodes: true,
  previousStatus: true,
  status: true,
  reasons: true,
  calculatedAt: true,
  trigger: true,
  createdAt: true,
} as const satisfies Prisma.DriverEligibilityHistorySelect;

export const eligibilityOverrideSelect = {
  id: true,
  driverProfileId: true,
  kind: true,
  status: true,
  reasonCodes: true,
  reason: true,
  startsAt: true,
  expiresAt: true,
  createdById: true,
  createdBy: { select: eligibilityUserSummarySelect },
  revokedAt: true,
  revokedById: true,
  revokedBy: { select: eligibilityUserSummarySelect },
  revocationReason: true,
  createdAt: true,
  updatedAt: true,
} as const satisfies Prisma.DriverEligibilityOverrideSelect;

export const eligibilityAuditSelect = {
  id: true,
  driverProfileId: true,
  action: true,
  actorId: true,
  actor: { select: eligibilityUserSummarySelect },
  actorRole: true,
  reason: true,
  metadata: true,
  createdAt: true,
} as const satisfies Prisma.DriverEligibilityAuditSelect;

export type EligibilityProfileRow = Prisma.DriverProfileGetPayload<{
  select: typeof eligibilityProfileSelect;
}>;
export type EligibilityHistoryRow = Prisma.DriverEligibilityHistoryGetPayload<{
  select: typeof eligibilityHistorySelect;
}>;
export type EligibilityOverrideRow = Prisma.DriverEligibilityOverrideGetPayload<{
  select: typeof eligibilityOverrideSelect;
}>;
export type EligibilityAuditRow = Prisma.DriverEligibilityAuditGetPayload<{
  select: typeof eligibilityAuditSelect;
}>;

const liveAssociation = (profile: EligibilityProfileRow) =>
  profile.operatorAssociations.find((association) =>
    (LIVE_ASSOCIATION_STATUSES as readonly string[]).includes(association.status),
  ) ?? null;

export const presentEligibilityProfile = (profile: EligibilityProfileRow) => {
  const association = liveAssociation(profile);
  return {
    driverProfileId: profile.id,
    userId: profile.userId,
    firstName: driverUser(profile).firstName,
    lastName: driverUser(profile).lastName,
    email: driverUser(profile).email,
    phone: driverUser(profile).phone,
    accountStatus: driverUser(profile).status,
    kycStatus: profile.kycStatus,
    licenseNumber: profile.licenseNumber,
    licenseExpiresAt: profile.licenseExpiresAt,
    imtDriverRegistrationNumber: profile.imtDriverRegistrationNumber,
    isAvailable: profile.isAvailable,
    operatorId: association?.tvdeOperator.id ?? null,
    operatorName:
      association?.tvdeOperator.tradingName ?? association?.tvdeOperator.legalCompanyName ?? null,
    operatorStatus: association?.tvdeOperator.status ?? null,
    associationId: association?.id ?? null,
    associationStatus: association?.status ?? null,
    createdAt: profile.createdAt,
  };
};

export const presentEligibility = (result: EligibilityResult) => ({
  driverProfileId: result.driverProfileId,
  status: result.status,
  eligible: result.eligible,
  qualified: result.qualified,
  isAvailable: result.isAvailable,
  reasonCodes: result.reasonCodes,
  canonicalReasons: result.canonicalReasons,
  reasons: result.reasons,
  warnings: result.warnings,
  appliedOverrides: result.appliedOverrides,
  calculatedAt: result.calculatedAt,
});

export const presentEligibilityItem = (
  profile: EligibilityProfileRow,
  result: EligibilityResult,
) => ({
  ...presentEligibilityProfile(profile),
  status: result.status,
  eligible: result.eligible,
  qualified: result.qualified,
  reasonCodes: result.reasonCodes,
  canonicalReasons: result.canonicalReasons,
  reasons: result.reasons,
  warnings: result.warnings,
  appliedOverrides: result.appliedOverrides,
  calculatedAt: result.calculatedAt,
});

export const presentEligibilityHistory = (row: EligibilityHistoryRow) => row;

export const presentEligibilityOverride = (row: EligibilityOverrideRow, now = new Date()) => ({
  ...row,
  effectiveStatus:
    row.status === 'ACTIVE' && row.expiresAt !== null && row.expiresAt.getTime() <= now.getTime()
      ? 'EXPIRED'
      : row.status,
});

export const presentEligibilityAudit = (row: EligibilityAuditRow) => row;
