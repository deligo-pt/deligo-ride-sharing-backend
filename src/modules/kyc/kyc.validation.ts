import { z } from 'zod';
import { storedFileUrlSchema } from '../upload/upload.validation';
import { EXPIRY_REQUIRED_TYPES, REQUIRED_DOCUMENT_TYPES } from './kyc.constant';
import type { DocumentType } from './kyc.interface';

/**
 * The one definition of a KYC expiry date: an ISO 8601 UTC datetime with a `Z` suffix and a real
 * calendar date. Date-only values, offsets (+01:00) and local times are rejected. The request
 * schema and the service-level guard both use it so the two cannot drift apart.
 */
export const isoUtcDatetimeSchema = z
  .string()
  .datetime({ message: 'Must be a valid ISO 8601 datetime (e.g. 2030-12-31T00:00:00Z)' })
  .refine((value) => !Number.isNaN(new Date(value).getTime()), {
    message: 'Must be a real calendar date (e.g. 2030-12-31T00:00:00Z)',
  });

const isoDatetime = isoUtcDatetimeSchema.optional();

const kycDocumentSchema = z
  .object({
    documentType: z.enum(REQUIRED_DOCUMENT_TYPES as [DocumentType, ...DocumentType[]], {
      error: `documentType must be one of: ${REQUIRED_DOCUMENT_TYPES.join(', ')}`,
    }),
    documentUrl: storedFileUrlSchema('kyc-documents'),
    expiryDate: isoDatetime,
  })
  .superRefine((doc, ctx) => {
    if (EXPIRY_REQUIRED_TYPES.includes(doc.documentType) && doc.expiryDate === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['expiryDate'],
        message: `expiryDate is required for ${doc.documentType} (ISO 8601 UTC datetime, e.g. 2030-12-31T00:00:00Z)`,
      });
    }
  });

// No route takes this any more (POST /kyc/documents is retired). It and `submitAllDocuments` only
// describe how the URL-based rows that still exist were written; remove them with those columns.
const submitKycDocumentsSchema = z
  .object({
    documents: z.array(kycDocumentSchema, { error: 'documents must be an array' }),
  })
  .superRefine((data, ctx) => {
    const seen = new Set<string>();
    data.documents.forEach((doc, index) => {
      if (seen.has(doc.documentType)) {
        ctx.addIssue({
          code: 'custom',
          path: ['documents', index, 'documentType'],
          message: `Duplicate document type ${doc.documentType}`,
        });
      }
      seen.add(doc.documentType);
    });

    const missing = REQUIRED_DOCUMENT_TYPES.filter((type) => !seen.has(type));
    if (missing.length > 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['documents'],
        message: `All ${REQUIRED_DOCUMENT_TYPES.length} documents are required. Missing: ${missing.join(', ')}`,
      });
    }
  });

export type SubmitKycDocumentsInput = z.infer<typeof submitKycDocumentsSchema>;

/**
 * The one definition of a reason an administrator gives (a rejection, a suspension) and of a review
 * note, shared by every review route so the same input is accepted or refused the same way.
 */
export const reviewReasonSchema = z.string().trim().min(5).max(500);
const reviewNoteSchema = z.string().trim().max(500);

const reviewDocumentBodySchema = z
  .object({
    verificationStatus: z.enum(['APPROVED', 'REJECTED', 'SUSPENDED', 'TEMPORARILY_BLOCKED']),
    reviewNote: reviewNoteSchema.optional(),
    rejectionReason: reviewReasonSchema.optional(),
  })
  .refine((data) => data.verificationStatus === 'APPROVED' || !!data.rejectionReason, {
    message: 'rejectionReason is required when rejecting, suspending, or blocking a document',
    path: ['rejectionReason'],
  });

export type ReviewDocumentInput = z.infer<typeof reviewDocumentBodySchema>;

const ReviewKycSchema = z
  .object({
    kycStatus: z.enum(['APPROVED', 'REJECTED'], {
      error: 'kycStatus must be APPROVED or REJECTED',
    }),

    rejectionReason: reviewReasonSchema.optional(),

    reviewNote: reviewNoteSchema.optional(),
  })
  .superRefine((data, ctx) => {
    if (data.kycStatus === 'REJECTED' && !data.rejectionReason) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['rejectionReason'],
        message: 'rejectionReason is required when kycStatus is REJECTED',
      });
    }
  });

export type ReviewKycInput = z.infer<typeof ReviewKycSchema>;

const DriverProfileIdParamSchema = z.object({
  driverProfileId: z.string().uuid('driverProfileId must be a valid UUID'),
});

export type DriverProfileIdParam = z.infer<typeof DriverProfileIdParamSchema>;

const UserIdParamSchema = z.object({
  id: z.string().uuid('Invalid user ID format'),
});

export type UserIdParam = z.infer<typeof UserIdParamSchema>;

const PendingKycQuerySchema = z.object({
  role: z.enum(['DRIVER', 'TVDE_OPERATOR']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export type PendingKycQueryInput = z.infer<typeof PendingKycQuerySchema>;

const RejectUserBodySchema = z.object({
  rejectionReason: reviewReasonSchema,
});

export type RejectUserInput = z.infer<typeof RejectUserBodySchema>;

// `.strict()` is deliberate: an unknown field is rejected (422) instead of being silently dropped,
// so a client cannot believe that `status`, `licenceIssuedAt` or any other field was accepted here.
// This endpoint changes the licence expiry date and nothing else.
const SetOperatorLicenceExpiryBodySchema = z
  .object({
    licenceExpiresAt: isoUtcDatetimeSchema,
    /** Why an administrator is setting the date. Written to the audit log. */
    reason: reviewReasonSchema,
  })
  .strict();

export type SetOperatorLicenceExpiryInput = z.infer<typeof SetOperatorLicenceExpiryBodySchema>;

const LicenceRenewalParamsSchema = z.object({ requestId: z.uuid('requestId must be a UUID') });

const LicenceRenewalListQuerySchema = z.object({
  status: z.enum(['PENDING', 'APPROVED', 'REJECTED', 'SUPERSEDED']).default('PENDING'),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export type LicenceRenewalListQuery = z.infer<typeof LicenceRenewalListQuerySchema>;

const ReviewLicenceRenewalBodySchema = z
  .strictObject({
    decision: z.enum(['APPROVED', 'REJECTED'], { error: 'decision must be APPROVED or REJECTED' }),
    rejectionReason: reviewReasonSchema.optional(),
    /** For the audit log. Required when approving; a rejection falls back to `rejectionReason`. */
    reason: reviewReasonSchema.optional(),
  })
  .refine((body) => body.decision === 'APPROVED' || !!body.rejectionReason, {
    path: ['rejectionReason'],
    message: 'rejectionReason is required when rejecting',
  });

export type ReviewLicenceRenewalInput = z.infer<typeof ReviewLicenceRenewalBodySchema>;

// Account actions carry their reason for the audit log. A Driver approval or unblock is Tier 1 and
// may leave it out; the audit service refuses an Operator one without it.
const OptionalReasonBodySchema = z.preprocess(
  (value) => value ?? {},
  z.object({ reason: reviewReasonSchema.optional() }),
);
const BlockUserBodySchema = z.object({ reason: reviewReasonSchema });

export type AccountActionInput = z.infer<typeof OptionalReasonBodySchema>;
export type BlockUserInput = z.infer<typeof BlockUserBodySchema>;

export const KycValidation = {
  listLicenceRenewals: { query: LicenceRenewalListQuerySchema },
  reviewLicenceRenewal: {
    params: LicenceRenewalParamsSchema,
    body: ReviewLicenceRenewalBodySchema,
  },
  reviewProfile: { params: DriverProfileIdParamSchema, body: ReviewKycSchema },
  submitDocuments: { body: submitKycDocumentsSchema },
  reviewDocument: { body: reviewDocumentBodySchema },
  getPendingKyc: { query: PendingKycQuerySchema },
  acceptUser: { params: UserIdParamSchema, body: OptionalReasonBodySchema },
  rejectUser: { params: UserIdParamSchema, body: RejectUserBodySchema },
  blockUser: { params: UserIdParamSchema, body: BlockUserBodySchema },
  unblockUser: { params: UserIdParamSchema, body: OptionalReasonBodySchema },
  setOperatorLicenceExpiry: { params: UserIdParamSchema, body: SetOperatorLicenceExpiryBodySchema },
};
