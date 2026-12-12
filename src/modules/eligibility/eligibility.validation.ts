import { z } from 'zod';
import {
  ComplianceCheckStatus,
  DriverEligibilityAuditAction,
  DriverEligibilityOverrideKind,
  DriverEligibilityStatus,
  EligibilityTrigger,
  KycStatus,
} from '@prisma/client';
import {
  ELIGIBILITY_OVERRIDE_NOTE_MAX_LENGTH,
  ELIGIBILITY_OVERRIDE_REASON_MAX_LENGTH,
  ELIGIBILITY_OVERRIDE_REASON_MIN_LENGTH,
  ELIGIBILITY_PAGE_DEFAULT,
  ELIGIBILITY_PAGE_MAX,
  EXEMPTIBLE_REASON_CODES,
} from './eligibility.constant';

const uuid = (field: string): z.ZodString => z.string().uuid(`${field} must be a valid UUID`);

const booleanQuery = z
  .enum(['true', 'false'])
  .transform((value) => value === 'true');

const paginationShape = {
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(ELIGIBILITY_PAGE_MAX).default(ELIGIBILITY_PAGE_DEFAULT),
};

const reasonCode = z.string().trim().min(1).max(80);

const listQuerySchema = z.object({
  status: z.nativeEnum(DriverEligibilityStatus).optional(),
  eligible: booleanQuery.optional(),
  qualified: booleanQuery.optional(),
  isAvailable: booleanQuery.optional(),
  reasonCode: reasonCode.optional(),
  scope: z
    .enum(['USER', 'DRIVER', 'DOCUMENTS', 'OPERATOR', 'VEHICLE', 'ASSIGNMENT', 'REQUEST', 'ACTIVE_RIDE'])
    .optional(),
  operatorId: uuid('operatorId').optional(),
  kycStatus: z.nativeEnum(KycStatus).optional(),
  search: z.string().trim().max(120).optional(),
  ...paginationShape,
});

export type EligibilityListQuery = z.infer<typeof listQuerySchema>;

const historyQuerySchema = z.object({
  trigger: z.nativeEnum(EligibilityTrigger).optional(),
  eligible: booleanQuery.optional(),
  ...paginationShape,
});

export type EligibilityHistoryQuery = z.infer<typeof historyQuerySchema>;

const auditQuerySchema = z.object({
  action: z.nativeEnum(DriverEligibilityAuditAction).optional(),
  ...paginationShape,
});

export type EligibilityAuditQuery = z.infer<typeof auditQuerySchema>;

const recheckSchema = z
  .object({
    note: z
      .string()
      .trim()
      .min(ELIGIBILITY_OVERRIDE_REASON_MIN_LENGTH)
      .max(ELIGIBILITY_OVERRIDE_NOTE_MAX_LENGTH)
      .optional(),
  })
  .default({});

export type EligibilityRecheckInput = z.infer<typeof recheckSchema>;

const overrideSchema = z
  .object({
    kind: z.nativeEnum(DriverEligibilityOverrideKind),
    reason: z
      .string({ error: 'A reason is required' })
      .trim()
      .min(
        ELIGIBILITY_OVERRIDE_REASON_MIN_LENGTH,
        `The reason must be at least ${ELIGIBILITY_OVERRIDE_REASON_MIN_LENGTH} characters`,
      )
      .max(
        ELIGIBILITY_OVERRIDE_REASON_MAX_LENGTH,
        `The reason cannot exceed ${ELIGIBILITY_OVERRIDE_REASON_MAX_LENGTH} characters`,
      ),
    reasonCodes: z.array(z.enum(EXEMPTIBLE_REASON_CODES)).max(EXEMPTIBLE_REASON_CODES.length).optional(),
    startsAt: z.coerce.date().optional(),
    expiresAt: z.coerce.date().optional(),
    note: z
      .string()
      .trim()
      .min(ELIGIBILITY_OVERRIDE_REASON_MIN_LENGTH)
      .max(ELIGIBILITY_OVERRIDE_NOTE_MAX_LENGTH)
      .optional(),
  })
  .superRefine((data, ctx) => {
    if (data.kind === 'BLOCK' && data.reasonCodes !== undefined && data.reasonCodes.length > 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['reasonCodes'],
        message: 'A BLOCK override does not take reasonCodes',
      });
    }
    if (data.kind === 'EXEMPTION' && (!data.reasonCodes || data.reasonCodes.length === 0)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['reasonCodes'],
        message: 'An EXEMPTION override needs at least one exemptible reasonCode',
      });
    }
    if (data.startsAt && data.expiresAt && data.expiresAt.getTime() <= data.startsAt.getTime()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['expiresAt'],
        message: 'expiresAt must be after startsAt',
      });
    }
    if (data.expiresAt && !data.startsAt && data.expiresAt.getTime() <= Date.now()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['expiresAt'],
        message: 'expiresAt must be in the future',
      });
    }
  });

export type EligibilityOverrideInput = z.infer<typeof overrideSchema>;

const revokeOverrideSchema = z.object({
  reason: z
    .string({ error: 'A reason is required' })
    .trim()
    .min(
      ELIGIBILITY_OVERRIDE_REASON_MIN_LENGTH,
      `The reason must be at least ${ELIGIBILITY_OVERRIDE_REASON_MIN_LENGTH} characters`,
    )
    .max(
      ELIGIBILITY_OVERRIDE_REASON_MAX_LENGTH,
      `The reason cannot exceed ${ELIGIBILITY_OVERRIDE_REASON_MAX_LENGTH} characters`,
    ),
});

export type RevokeEligibilityOverrideInput = z.infer<typeof revokeOverrideSchema>;

const futureDate = (field: string) =>
  z.coerce
    .date({ error: `${field} must be a valid date` })
    .refine((value) => value.getTime() > Date.now(), `${field} must be in the future`);

const complianceSchema = z
  .object({
    criminalRecordStatus: z.nativeEnum(ComplianceCheckStatus).optional(),
    criminalRecordValidUntil: futureDate('criminalRecordValidUntil').optional(),
    // null withdraws a previous IMT registration verification.
    imtRegistrationExpiresAt: futureDate('imtRegistrationExpiresAt').nullable().optional(),
    note: z
      .string()
      .trim()
      .min(ELIGIBILITY_OVERRIDE_REASON_MIN_LENGTH)
      .max(ELIGIBILITY_OVERRIDE_NOTE_MAX_LENGTH)
      .optional(),
  })
  .superRefine((data, ctx) => {
    if (data.criminalRecordStatus === undefined && data.imtRegistrationExpiresAt === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['criminalRecordStatus'],
        message: 'Provide criminalRecordStatus and/or imtRegistrationExpiresAt',
      });
    }
    if (data.criminalRecordStatus === 'VALID' && !data.criminalRecordValidUntil) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['criminalRecordValidUntil'],
        message: 'criminalRecordValidUntil is required when the criminal record is VALID',
      });
    }
    if (data.criminalRecordStatus !== 'VALID' && data.criminalRecordValidUntil) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['criminalRecordValidUntil'],
        message: 'criminalRecordValidUntil only applies to a VALID criminal record',
      });
    }
  });

export type EligibilityComplianceInput = z.infer<typeof complianceSchema>;

const driverParamsSchema = z.object({ driverProfileId: uuid('driverProfileId') });
const overrideParamsSchema = driverParamsSchema.extend({ overrideId: uuid('overrideId') });

export const EligibilityValidation = {
  list: { query: listQuerySchema },
  history: { params: driverParamsSchema, query: historyQuerySchema },
  audit: { params: driverParamsSchema, query: auditQuerySchema },
  driver: { params: driverParamsSchema },
  recheck: { params: driverParamsSchema, body: recheckSchema },
  createOverride: { params: driverParamsSchema, body: overrideSchema },
  revokeOverride: { params: overrideParamsSchema, body: revokeOverrideSchema },
  verifyCompliance: { params: driverParamsSchema, body: complianceSchema },
  driverHistory: { query: historyQuerySchema },
};
