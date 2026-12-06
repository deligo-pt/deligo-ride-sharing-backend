import { z } from 'zod';
import {
  AssociationContractStatus,
  AssociationContractType,
  DriverOperatorAssociationStatus,
  FleetManagerPermission,
} from '@prisma/client';
import { storedFileUrlSchema } from '../upload/upload.validation';
import { ALL_FLEET_MANAGER_PERMISSIONS } from './association.constant';

const uuid = (field: string): z.ZodString => z.string().uuid(`${field} must be a valid UUID`);

const isoDate = (field: string): z.ZodString =>
  z
    .string()
    .datetime({ message: `${field} must be a valid ISO 8601 date (e.g. 2030-12-31T00:00:00Z)` });

const requiredReason = z
  .string({ error: 'A reason is required' })
  .trim()
  .min(3, 'The reason must be at least 3 characters')
  .max(1000, 'The reason cannot exceed 1000 characters');

const optionalReason = z
  .string()
  .trim()
  .min(3, 'The reason must be at least 3 characters')
  .max(1000, 'The reason cannot exceed 1000 characters')
  .optional();

const optionalNote = z
  .string()
  .trim()
  .max(1000, 'The note cannot exceed 1000 characters')
  .optional();

const message = z
  .string()
  .trim()
  .max(500, 'The message cannot exceed 500 characters')
  .optional();

const contractShape = {
  contractType: z
    .nativeEnum(AssociationContractType, {
      error: `contractType must be one of: ${Object.values(AssociationContractType).join(', ')}`,
    })
    .optional(),
  contractReference: z
    .string()
    .trim()
    .min(1, 'The contract reference cannot be empty')
    .max(120, 'The contract reference cannot exceed 120 characters')
    .optional(),
  contractStartDate: isoDate('contractStartDate').optional(),
  contractEndDate: isoDate('contractEndDate').optional(),
  contractDocumentUrl: storedFileUrlSchema('association-contracts').optional(),
  contractStatus: z
    .nativeEnum(AssociationContractStatus, {
      error: `contractStatus must be one of: ${Object.values(AssociationContractStatus).join(', ')}`,
    })
    .optional(),
  contractSignedAt: isoDate('contractSignedAt').optional(),
};

const addContractDateIssues = (data: {
  contractStartDate?: string;
  contractEndDate?: string;
}, ctx: z.RefinementCtx): void => {
  if (data.contractStartDate && data.contractEndDate) {
    const start = new Date(data.contractStartDate).getTime();
    const end = new Date(data.contractEndDate).getTime();
    if (end <= start) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['contractEndDate'],
        message: 'contractEndDate must be after contractStartDate',
      });
    }
  }
};

const createInvitationSchema = z
  .object({
    driverProfileId: uuid('driverProfileId'),
    ...contractShape,
    message,
  })
  .superRefine(addContractDateIssues);

export type CreateInvitationInput = z.infer<typeof createInvitationSchema>;

const driverRequestSchema = z.object({
  operatorId: uuid('operatorId'),
  message,
});

export type DriverRequestInput = z.infer<typeof driverRequestSchema>;

const acceptInvitationSchema = z.object({
  consent: z.literal(true, {
    message: 'You must explicitly accept the association and its contract',
  }),
});

export type AcceptInvitationInput = z.infer<typeof acceptInvitationSchema>;

const driverRejectSchema = z.object({ reason: optionalReason });
export type DriverRejectInput = z.infer<typeof driverRejectSchema>;

const operatorRejectSchema = z.object({ reason: requiredReason });
export type OperatorRejectInput = z.infer<typeof operatorRejectSchema>;

const confirmAssociationSchema = z.object({ note: optionalNote });
export type ConfirmAssociationInput = z.infer<typeof confirmAssociationSchema>;

const suspendAssociationSchema = z.object({ reason: requiredReason });
export type SuspendAssociationInput = z.infer<typeof suspendAssociationSchema>;

const reinstateAssociationSchema = z.object({ note: optionalNote });
export type ReinstateAssociationInput = z.infer<typeof reinstateAssociationSchema>;

const terminationRequestSchema = z.object({ reason: requiredReason });
export type TerminationRequestInput = z.infer<typeof terminationRequestSchema>;

const terminationConfirmSchema = z.object({ reason: optionalReason });
export type TerminationConfirmInput = z.infer<typeof terminationConfirmSchema>;

const terminationDeclineSchema = z.object({ reason: optionalReason });
export type TerminationDeclineInput = z.infer<typeof terminationDeclineSchema>;

const updateContractSchema = z
  .object({
    ...contractShape,
    reason: optionalReason,
  })
  .superRefine((data, ctx) => {
    addContractDateIssues(data, ctx);

    const contractKeys = Object.keys(contractShape);
    const provided = contractKeys.filter(
      (key) => data[key as keyof typeof contractShape] !== undefined,
    );
    if (provided.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Provide at least one contract field to update',
      });
    }
  });

export type UpdateContractInput = z.infer<typeof updateContractSchema>;

const paginationShape = {
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
};

const listAssociationsQuerySchema = z.object({
  status: z
    .nativeEnum(DriverOperatorAssociationStatus, {
      error: `status must be one of: ${Object.values(DriverOperatorAssociationStatus).join(', ')}`,
    })
    .optional(),
  search: z.string().trim().max(120).optional(),
  ...paginationShape,
});

export type ListAssociationsQuery = z.infer<typeof listAssociationsQuerySchema>;

const adminListAssociationsQuerySchema = listAssociationsQuerySchema.extend({
  operatorId: uuid('operatorId').optional(),
  driverProfileId: uuid('driverProfileId').optional(),
});

export type AdminListAssociationsQuery = z.infer<typeof adminListAssociationsQuerySchema>;

const operatorDriversQuerySchema = z.object({
  search: z.string().trim().max(120).optional(),
  ...paginationShape,
});

export type OperatorDriversQuery = z.infer<typeof operatorDriversQuerySchema>;

const availableOperatorsQuerySchema = z.object({
  search: z.string().trim().max(120).optional(),
  ...paginationShape,
});

export type AvailableOperatorsQuery = z.infer<typeof availableOperatorsQuerySchema>;

const idParamsSchema = z.object({ id: uuid('id') });
const memberParamsSchema = z.object({ memberId: uuid('memberId') });

const updateMemberPermissionsSchema = z.object({
  permissions: z
    .array(
      z.nativeEnum(FleetManagerPermission, {
        error: `permissions must contain values from: ${ALL_FLEET_MANAGER_PERMISSIONS.join(', ')}`,
      }),
    )
    .max(
      ALL_FLEET_MANAGER_PERMISSIONS.length,
      `At most ${ALL_FLEET_MANAGER_PERMISSIONS.length} permissions can be granted`,
    )
    .refine(
      (permissions) => new Set(permissions).size === permissions.length,
      'Duplicate permissions are not allowed',
    ),
});

export type UpdateMemberPermissionsInput = z.infer<typeof updateMemberPermissionsSchema>;

export const AssociationValidation = {
  createInvitation: { body: createInvitationSchema },
  driverRequest: { body: driverRequestSchema },
  acceptInvitation: { params: idParamsSchema, body: acceptInvitationSchema },
  driverReject: { params: idParamsSchema, body: driverRejectSchema },
  operatorReject: { params: idParamsSchema, body: operatorRejectSchema },
  confirm: { params: idParamsSchema, body: confirmAssociationSchema },
  suspend: { params: idParamsSchema, body: suspendAssociationSchema },
  reinstate: { params: idParamsSchema, body: reinstateAssociationSchema },
  terminationRequest: { params: idParamsSchema, body: terminationRequestSchema },
  terminationConfirm: { params: idParamsSchema, body: terminationConfirmSchema },
  terminationDecline: { params: idParamsSchema, body: terminationDeclineSchema },
  updateContract: { params: idParamsSchema, body: updateContractSchema },
  list: { query: listAssociationsQuerySchema },
  adminList: { query: adminListAssociationsQuerySchema },
  operatorDrivers: { query: operatorDriversQuerySchema },
  availableOperators: { query: availableOperatorsQuerySchema },
  id: { params: idParamsSchema },
  memberPermissions: { params: memberParamsSchema, body: updateMemberPermissionsSchema },
};
