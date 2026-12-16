import type { AdminActionContext } from '../admin/admin-actor';
import type { DocumentStatus } from '@prisma/client';

export type DocumentType =
  'DRIVING_LICENSE' | 'NATIONAL_ID' | 'DRIVER_SELFIE' | 'PROOF_OF_ADDRESS' | 'TAX_ID';

export type KycDecision = Exclude<DocumentStatus, 'PENDING'>;

export interface RequiredDocument {
  type: DocumentType;
  label: string;
  description: string;
  requiresExpiry: boolean;
}

export interface SingleDocumentPayload {
  documentType: DocumentType;
  documentUrl: string;
  expiryDate?: string;
}

export interface ApplyKycDecisionParams {
  driverProfileId: string;
  userId: string;
  decision: KycDecision;
  reviewNote?: string | null;
  rejectionReason?: string | null;
  /** The administrator deciding. */
  actor: AdminActionContext;
}

export interface FlattenedKycDocuments {
  drivingLicenseUrl: string;
  drivingLicenseExpiresAt: Date;
  nationalIdUrl: string;
  driverSelfieUrl: string;
  proofOfAddressUrl: string;
  taxIdUrl: string;
}

export interface KycRequirementItem {
  documentType: DocumentType;
  label: string;
  description: string;
  requiresExpiry: boolean;
}

export interface UserKycActionResponse {
  message: string;
  userId: string;
  role: string;
  status: string;
  /**
   * Present only for a Driver whose stored standing was missing or ambiguous and was not guessed
   * (an unblock with no usable record). The Driver was returned to review.
   */
  reconciliationRequired?: boolean;
  /** Present when the result differs from what the stored record alone would give, and why. */
  note?: string;
}

export interface OperatorLicenceExpiryResponse {
  message: string;
  userId: string;
  operator: {
    id: string;
    tradingName: string | null;
    imtLicenceNumber: string | null;
    status: string;
    licenceExpiresAt: Date;
    updatedAt: Date;
  };
  /** The value before this call; null when no expiry was on file. */
  previousLicenceExpiresAt: Date | null;
  /** Set when the new date is already in the past (it blocks dispatch at once); otherwise null. */
  warning: string | null;
}
