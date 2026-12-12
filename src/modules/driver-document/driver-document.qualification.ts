/**
 * The professional-qualification documents (Group 2 and CMTVDE). They are uploaded and verified
 * like any versioned driver document, but they are not part of KYC onboarding: they are required
 * before a Driver may be assigned a vehicle or offered rides. Pure.
 */
import type { DocumentVerificationStatus, DriverDocumentType } from '@prisma/client';

export const QUALIFICATION_DOCUMENT_TYPES = [
  'GROUP_2',
  'CMTVDE',
] as const satisfies readonly DriverDocumentType[];

export type QualificationDocumentType = (typeof QUALIFICATION_DOCUMENT_TYPES)[number];

/** The KYC documents: the only types with columns on the legacy `DriverDocument` row. */
export type KycDocumentRecordType = Exclude<DriverDocumentType, QualificationDocumentType>;

export const isQualificationType = (type: DriverDocumentType): type is QualificationDocumentType =>
  (QUALIFICATION_DOCUMENT_TYPES as readonly DriverDocumentType[]).includes(type);

export interface QualificationRecord {
  type: DriverDocumentType;
  status: DocumentVerificationStatus;
  issuedAt: Date | null;
  expiresAt: Date | null;
  reconciliationRequired: boolean;
}

/**
 * Why the current certificate of this type does not qualify the Driver, or null when it does.
 * `records` are the Driver's CURRENT document versions.
 */
export const qualificationProblem = (
  records: readonly QualificationRecord[],
  type: QualificationDocumentType,
  now: Date,
): string | null => {
  const record = records.find((row) => row.type === type);
  if (!record) return 'no verified certificate on file';
  if (record.status !== 'VERIFIED' || record.reconciliationRequired) {
    return `certificate is ${record.reconciliationRequired ? 'awaiting reconciliation' : record.status}`;
  }
  if (record.issuedAt === null) return 'certificate has no issue date';
  if (record.issuedAt.getTime() > now.getTime()) return 'certificate issue date is in the future';
  if (record.expiresAt === null) return 'certificate has no expiry date';
  if (record.expiresAt.getTime() <= record.issuedAt.getTime()) {
    return 'certificate expires before it was issued';
  }
  if (record.expiresAt.getTime() <= now.getTime()) return 'certificate has expired';
  return null;
};
