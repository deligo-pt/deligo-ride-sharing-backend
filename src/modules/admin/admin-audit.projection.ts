import crypto from 'node:crypto';

/**
 * Allow-list projections for `AdminAuditLog.beforeSummary` / `afterSummary` (Admin spec 6.5 rule 4).
 *
 * The audit log is immutable, so it must not become a second copy of personal data. A summary is built
 * only from the fields a projection lists for the resource type; everything else is dropped. A field is
 * masked by strategy:
 *   NONE  keep as is (non-personal values only)
 *   MASK  keep the last two characters, hide the rest
 *   HASH  keep a fingerprint, so equality can be shown without the value
 *   OMIT  never recorded (the field may still be listed, to say it was deliberately excluded)
 *
 * A resource type with no registered projection yields no summary at all (fail closed).
 * HASH is an unkeyed SHA-256 with a fixed domain prefix: it hides a value from a reader, but a
 * low-entropy value (a short code) can be guessed offline. Do not HASH those; OMIT them.
 */
export type AuditMasking = 'NONE' | 'MASK' | 'HASH' | 'OMIT';

export interface AuditProjectionField {
  /** Dotted path into the object, for example `status` or `limits.max`. */
  path: string;
  masking: AuditMasking;
}

const projections = new Map<string, readonly AuditProjectionField[]>();

export const registerAuditProjection = (
  resourceType: string,
  fields: readonly AuditProjectionField[],
): void => {
  const existing = projections.get(resourceType);
  if (existing && JSON.stringify(existing) !== JSON.stringify(fields)) {
    throw new Error(`Audit projection for "${resourceType}" is already registered differently`);
  }
  projections.set(resourceType, fields);
};

export const hasAuditProjection = (resourceType: string): boolean => projections.has(resourceType);

const getPath = (source: unknown, path: string): unknown => {
  let current: unknown = source;
  for (const part of path.split('.')) {
    if (typeof current !== 'object' || current === null || !(part in current)) return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
};

const setPath = (target: Record<string, unknown>, path: string, value: unknown): void => {
  const parts = path.split('.');
  let current = target;
  for (const part of parts.slice(0, -1)) {
    const next = current[part];
    if (typeof next !== 'object' || next === null) current[part] = {};
    current = current[part] as Record<string, unknown>;
  }
  current[parts[parts.length - 1]] = value;
};

const fingerprint = (value: unknown): string =>
  `sha256:${crypto
    .createHash('sha256')
    .update(`deligo-admin-audit-fingerprint:${JSON.stringify(value)}`)
    .digest('hex')
    .slice(0, 16)}`;

const mask = (value: unknown): unknown => {
  if (typeof value !== 'string') return '***';
  return value.length <= 2 ? '***' : `***${value.slice(-2)}`;
};

const applyMasking = (value: unknown, masking: AuditMasking): unknown => {
  switch (masking) {
    case 'NONE':
      return value;
    case 'MASK':
      return mask(value);
    case 'HASH':
      return fingerprint(value);
    case 'OMIT':
      return undefined;
  }
};

/** The summary for `value`, or null when there is no projection or nothing survives it. */
export const projectAuditSummary = (
  resourceType: string,
  value: unknown,
): Record<string, unknown> | null => {
  const fields = projections.get(resourceType);
  if (!fields || value === null || value === undefined) return null;

  const summary: Record<string, unknown> = {};
  for (const field of fields) {
    const raw = getPath(value, field.path);
    if (raw === undefined) continue;
    const masked = applyMasking(raw, field.masking);
    if (masked !== undefined) setPath(summary, field.path, masked);
  }
  return Object.keys(summary).length > 0 ? summary : null;
};

/** Registered by the module that owns the resource. Permission sets hold codes, not people. */
export const ADMIN_PERMISSION_SET_RESOURCE = 'ADMIN_PERMISSION_SET';
export const ADMIN_ACCOUNT_RESOURCE = 'ADMIN_ACCOUNT';
export const USER_ACCOUNT_RESOURCE = 'USER_ACCOUNT';

registerAuditProjection(ADMIN_PERMISSION_SET_RESOURCE, [
  { path: 'permissionCodes', masking: 'NONE' },
  { path: 'count', masking: 'NONE' },
]);

registerAuditProjection(USER_ACCOUNT_RESOURCE, [
  { path: 'role', masking: 'NONE' },
  { path: 'status', masking: 'NONE' },
]);

registerAuditProjection('DRIVER_KYC', [
  { path: 'status', masking: 'NONE' },
  { path: 'kycStatus', masking: 'NONE' },
]);

registerAuditProjection('OPERATOR_LICENCE', [
  { path: 'licenceExpiresAt', masking: 'NONE' },
  { path: 'renewalStatus', masking: 'NONE' },
]);

registerAuditProjection('DRIVER_DOCUMENT', [{ path: 'status', masking: 'NONE' }]);

// The criminal record outcome is special category data: the change is recorded, never the value.
registerAuditProjection('DRIVER_COMPLIANCE', [
  { path: 'criminalRecordStatus', masking: 'OMIT' },
  { path: 'criminalRecordValidUntil', masking: 'NONE' },
  { path: 'imtRegistrationExpiresAt', masking: 'NONE' },
]);

registerAuditProjection('ELIGIBILITY_OVERRIDE', [
  { path: 'kind', masking: 'NONE' },
  { path: 'status', masking: 'NONE' },
]);

registerAuditProjection('WALLET', [
  { path: 'status', masking: 'NONE' },
  { path: 'walletReference', masking: 'NONE' },
]);

registerAuditProjection('WALLET_ADJUSTMENT', [
  { path: 'status', masking: 'NONE' },
  { path: 'adjustmentType', masking: 'NONE' },
  { path: 'amount', masking: 'NONE' },
  { path: 'currency', masking: 'NONE' },
  { path: 'walletReference', masking: 'NONE' },
]);

registerAuditProjection('DRIVER_EARNING', [
  { path: 'earningStatus', masking: 'NONE' },
  { path: 'earningReference', masking: 'NONE' },
  { path: 'adjustmentReference', masking: 'NONE' },
  { path: 'adjustmentType', masking: 'NONE' },
  { path: 'amount', masking: 'NONE' },
]);

registerAuditProjection('DRIVER_EARNING_POLICY', [
  { path: 'status', masking: 'NONE' },
  { path: 'policyKey', masking: 'NONE' },
  { path: 'version', masking: 'NONE' },
]);

registerAuditProjection('DRIVER_PAYOUT', [
  { path: 'payoutStatus', masking: 'NONE' },
  { path: 'payoutReference', masking: 'NONE' },
  { path: 'amount', masking: 'NONE' },
  { path: 'outcome', masking: 'NONE' },
]);

registerAuditProjection('DRIVER_PAYOUT_DESTINATION', [
  { path: 'verificationStatus', masking: 'NONE' },
]);

registerAuditProjection(
  'OPERATOR_FINANCE',
  [
    'status',
    'reference',
    'version',
    'amount',
    'adjustmentType',
    'holdType',
    'settlementFrequency',
    'automaticSettlement',
    'approvalRequired',
  ].map((path) => ({ path, masking: 'NONE' as const })),
);

registerAuditProjection('REFUND', [
  { path: 'refundReference', masking: 'NONE' },
  { path: 'refundStatus', masking: 'NONE' },
  { path: 'approvalStatus', masking: 'NONE' },
  { path: 'amount', masking: 'NONE' },
]);

registerAuditProjection('RIDE_CANCELLATION', [
  { path: 'status', masking: 'NONE' },
  { path: 'decision', masking: 'NONE' },
  { path: 'cancellationReason', masking: 'NONE' },
  { path: 'feeAmount', masking: 'NONE' },
  { path: 'feeStatus', masking: 'NONE' },
]);

registerAuditProjection('CANCELLATION_POLICY', [
  { path: 'policyKey', masking: 'NONE' },
  { path: 'version', masking: 'NONE' },
  { path: 'isActive', masking: 'NONE' },
]);

registerAuditProjection('RIDE_NO_SHOW', [{ path: 'status', masking: 'NONE' }]);

registerAuditProjection('REFUND_DISPUTE', [
  { path: 'status', masking: 'NONE' },
  { path: 'reviewDecision', masking: 'NONE' },
]);

registerAuditProjection('RIDE', [
  { path: 'driverProfileId', masking: 'NONE' },
  { path: 'sessionStatus', masking: 'NONE' },
  { path: 'rideStatus', masking: 'NONE' },
]);

registerAuditProjection(ADMIN_ACCOUNT_RESOURCE, [
  { path: 'role', masking: 'NONE' },
  { path: 'department', masking: 'NONE' },
  { path: 'onboardingStatus', masking: 'NONE' },
  { path: 'status', masking: 'NONE' },
  { path: 'displayName', masking: 'OMIT' },
  { path: 'jobTitle', masking: 'OMIT' },
]);
