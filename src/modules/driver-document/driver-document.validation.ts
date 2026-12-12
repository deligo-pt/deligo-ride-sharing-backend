import { DriverDocumentFileRole, DriverDocumentType } from '@prisma/client';
import { z } from 'zod';
import { isoUtcDatetimeSchema, reviewReasonSchema } from '../kyc/kyc.validation';
import { REQUIRED_FILE_ROLES, requiresExpiry } from './driver-document.policy';
import { isQualificationType } from './driver-document.qualification';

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
    documentNumber: z.string().trim().min(1).max(64).optional(),
    issuedAt: isoUtcDatetimeSchema.optional(),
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
  .superRefine(({ documentType, expiresAt, issuedAt, files }, ctx) => {
    if (issuedAt !== undefined) {
      const issued = new Date(issuedAt).getTime();
      if (issued > Date.now()) {
        ctx.addIssue({ code: 'custom', path: ['issuedAt'], message: 'issuedAt is in the future' });
      }
      if (expiresAt !== undefined && new Date(expiresAt).getTime() <= issued) {
        ctx.addIssue({
          code: 'custom',
          path: ['expiresAt'],
          message: 'expiresAt must be after issuedAt',
        });
      }
    }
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
    if (isQualificationType(documentType) && issuedAt === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['issuedAt'],
        message: `issuedAt is required for ${documentType}`,
      });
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

const paging = {
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50),
};

const typeFilter = z
  .enum(DriverDocumentType, {
    error: `type must be one of: ${Object.values(DriverDocumentType).join(', ')}`,
  })
  .optional();

const historyQuerySchema = z.object({ type: typeFilter, ...paging });

const driverRecordsQuerySchema = z.object({
  type: typeFilter,
  reconciliationRequired: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .optional(),
  ...paging,
});

const driverParamsSchema = z.strictObject({
  driverProfileId: z.uuid('driverProfileId must be a driver profile id'),
});

const reconcileBodySchema = z
  .strictObject({
    reconciliationNote: reviewReasonSchema.optional(),
    documentNumber: z.string().trim().min(1).max(64).optional(),
    issuedAt: isoUtcDatetimeSchema.optional(),
    expiresAt: isoUtcDatetimeSchema.optional(),
  })
  .refine((body) => !body.issuedAt || new Date(body.issuedAt).getTime() <= Date.now(), {
    path: ['issuedAt'],
    message: 'issuedAt is in the future',
  });

const pendingQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export type UploadDocumentFileInput = z.infer<typeof uploadBodySchema>;
export type SubmitDocumentInput = z.infer<typeof submitBodySchema>;
export type ReviewVersionInput = z.infer<typeof reviewBodySchema>;
export type PendingVersionsQuery = z.infer<typeof pendingQuerySchema>;
export type HistoryQuery = z.infer<typeof historyQuerySchema>;
export type DriverRecordsQuery = z.infer<typeof driverRecordsQuerySchema>;
export type ReconcileInput = z.infer<typeof reconcileBodySchema>;

export const DriverDocumentValidation = {
  upload: { body: uploadBodySchema },
  download: { params: fileParamsSchema },
  submit: { body: submitBodySchema },
  pending: { query: pendingQuerySchema },
  review: { params: recordParamsSchema, body: reviewBodySchema },
  history: { query: historyQuerySchema },
  driverRecords: { params: driverParamsSchema, query: driverRecordsQuerySchema },
  reconcile: { params: recordParamsSchema, body: reconcileBodySchema },
};
