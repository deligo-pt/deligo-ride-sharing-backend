import { z } from 'zod';
import { DriverVehicleAssignmentStatus } from '@prisma/client';
import {
  ASSIGNMENT_NOTES_MAX_LENGTH,
  ASSIGNMENT_REASON_MAX_LENGTH,
  ASSIGNMENT_REASON_MIN_LENGTH,
} from './assignment.constant';

const uuid = (field: string): z.ZodString => z.string().uuid(`${field} must be a valid UUID`);

const reason = z
  .string({ error: 'A reason is required' })
  .trim()
  .min(ASSIGNMENT_REASON_MIN_LENGTH, `The reason must be at least ${ASSIGNMENT_REASON_MIN_LENGTH} characters`)
  .max(ASSIGNMENT_REASON_MAX_LENGTH, `The reason cannot exceed ${ASSIGNMENT_REASON_MAX_LENGTH} characters`);

const optionalNote = z
  .string()
  .trim()
  .min(ASSIGNMENT_REASON_MIN_LENGTH, 'The note must be at least 3 characters')
  .max(ASSIGNMENT_REASON_MAX_LENGTH, `The note cannot exceed ${ASSIGNMENT_REASON_MAX_LENGTH} characters`)
  .optional();

const notes = z
  .string()
  .trim()
  .min(1, 'notes cannot be empty')
  .max(ASSIGNMENT_NOTES_MAX_LENGTH, `notes cannot exceed ${ASSIGNMENT_NOTES_MAX_LENGTH} characters`)
  .optional();

const paginationShape = {
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
};

const assignmentStatus = z.nativeEnum(DriverVehicleAssignmentStatus, {
  error: `status must be one of: ${Object.values(DriverVehicleAssignmentStatus).join(', ')}`,
});

const listAssignmentsQuerySchema = z.object({
  status: assignmentStatus.optional(),
  driverProfileId: uuid('driverProfileId').optional(),
  vehicleId: uuid('vehicleId').optional(),
  search: z.string().trim().max(120).optional(),
  ...paginationShape,
});

export type ListAssignmentsQuery = z.infer<typeof listAssignmentsQuerySchema>;

const adminListAssignmentsQuerySchema = listAssignmentsQuerySchema.extend({
  operatorId: uuid('operatorId').optional(),
});

export type AdminListAssignmentsQuery = z.infer<typeof adminListAssignmentsQuerySchema>;

const candidateQuerySchema = z.object({
  search: z.string().trim().max(120).optional(),
  ...paginationShape,
});

export type CandidateQuery = z.infer<typeof candidateQuerySchema>;

const createAssignmentSchema = z.object({
  driverProfileId: uuid('driverProfileId'),
  vehicleId: uuid('vehicleId'),
  notes,
});

export type CreateAssignmentInput = z.infer<typeof createAssignmentSchema>;

const changeAssignmentSchema = z
  .object({
    driverProfileId: uuid('driverProfileId').optional(),
    vehicleId: uuid('vehicleId').optional(),
    reason,
    notes,
  })
  .superRefine((data, ctx) => {
    if (!data.driverProfileId && !data.vehicleId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['driverProfileId'],
        message: 'Provide a replacement driverProfileId, vehicleId, or both',
      });
    }
  });

export type ChangeAssignmentInput = z.infer<typeof changeAssignmentSchema>;

const suspendAssignmentSchema = z.object({ reason });

export type SuspendAssignmentInput = z.infer<typeof suspendAssignmentSchema>;

const reactivateAssignmentSchema = z.object({ note: optionalNote });

export type ReactivateAssignmentInput = z.infer<typeof reactivateAssignmentSchema>;

const terminateAssignmentSchema = z.object({ reason });

export type TerminateAssignmentInput = z.infer<typeof terminateAssignmentSchema>;

const idParamsSchema = z.object({ id: uuid('id') });

const historyQuerySchema = z.object({
  driverProfileId: uuid('driverProfileId').optional(),
  vehicleId: uuid('vehicleId').optional(),
  status: assignmentStatus.optional(),
  ...paginationShape,
});

export type AssignmentHistoryQuery = z.infer<typeof historyQuerySchema>;

export const AssignmentValidation = {
  list: { query: listAssignmentsQuerySchema },
  adminList: { query: adminListAssignmentsQuerySchema },
  candidates: { query: candidateQuerySchema },
  create: { body: createAssignmentSchema },
  change: { params: idParamsSchema, body: changeAssignmentSchema },
  suspend: { params: idParamsSchema, body: suspendAssignmentSchema },
  reactivate: { params: idParamsSchema, body: reactivateAssignmentSchema },
  terminate: { params: idParamsSchema, body: terminateAssignmentSchema },
  id: { params: idParamsSchema },
  history: { query: historyQuerySchema },
  idHistory: { params: idParamsSchema },
};
