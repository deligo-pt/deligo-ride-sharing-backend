import { DriverDocumentFileRole, DriverDocumentType } from '@prisma/client';
import { z } from 'zod';
import { isoUtcDatetimeSchema, reviewReasonSchema } from '../kyc/kyc.validation';
import { REQUIRED_FILE_ROLES, requiresExpiry } from './driver-document.policy';

const uploadBodySchema = z
  .strictObject({
    documentType: z.enum(DriverDocumentType, {
      error: `documentType must be one of: ${Object.values(DriverDocumentType).join(', ')}`,
    }),
    role: z.enum(DriverDocumentFileRole, {
      error: `role must be one of: ${Object.values(DriverDocumentFileRole).join(', ')}`,
    }),
  })
  .superRefine(({ documentType, role }, ctx) => {
    if (!REQUIRED_FILE_ROLES[documentType].includes(role)) {
      ctx.addIssue({
        code: 'custom',
        path: ['role'],
        message: `role for ${documentType} must be ${REQUIRED_FILE_ROLES[documentType].join(' or ')}`,
      });
    }
  });

const fileParamsSchema = z.strictObject({
  fileId: z.uuid('fileId must be a document file id'),
});

const submitBodySchema = z
  .strictObject({
    documentType: z.enum(DriverDocumentType, {
      error: `documentType must be one of: ${Object.values(DriverDocumentType).join(', ')}`,
    }),
    expiresAt: isoUtcDatetimeSchema.optional(),
    files: z
      .array(
        z.strictObject({
          role: z.enum(DriverDocumentFileRole),
          storageKey: z.string().min(1).max(1024),
        }),
      )
      .min(1)
      .max(2),
  })
  .superRefine(({ documentType, expiresAt, files }, ctx) => {
    const required = REQUIRED_FILE_ROLES[documentType];
    const roles = files.map((file) => file.role);
    if (roles.length !== required.length || !required.every((role) => roles.includes(role))) {
      ctx.addIssue({
        code: 'custom',
        path: ['files'],
        message: `${documentType} needs exactly these files: ${required.join(' and ')}`,
      });
    }
    if (new Set(files.map((file) => file.storageKey)).size !== files.length) {
      ctx.addIssue({ code: 'custom', path: ['files'], message: 'Each file must be different' });
    }
    if (requiresExpiry(documentType) && expiresAt === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['expiresAt'],
        message: `expiresAt is required for ${documentType}`,
      });
    }
  });

const recordParamsSchema = z.strictObject({
  recordId: z.uuid('recordId must be a document record id'),
});

const reviewBodySchema = z
  .strictObject({
    decision: z.enum(['APPROVED', 'REJECTED'], { error: 'decision must be APPROVED or REJECTED' }),
    rejectionReason: reviewReasonSchema.optional(),
  })
  .refine((body) => body.decision === 'APPROVED' || !!body.rejectionReason, {
    path: ['rejectionReason'],
    message: 'rejectionReason is required when rejecting',
  });

const pendingQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export type UploadDocumentFileInput = z.infer<typeof uploadBodySchema>;
export type SubmitDocumentInput = z.infer<typeof submitBodySchema>;
export type ReviewVersionInput = z.infer<typeof reviewBodySchema>;
export type PendingVersionsQuery = z.infer<typeof pendingQuerySchema>;

export const DriverDocumentValidation = {
  upload: { body: uploadBodySchema },
  download: { params: fileParamsSchema },
  submit: { body: submitBodySchema },
  pending: { query: pendingQuerySchema },
  review: { params: recordParamsSchema, body: reviewBodySchema },
};
