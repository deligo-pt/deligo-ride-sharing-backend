import { z } from 'zod';
import { FareAdjustmentType } from '@prisma/client';

export const CreateFareAdjustmentSchema = z
  .object({
    adjustmentType: z.nativeEnum(FareAdjustmentType, {
      error: `adjustmentType must be one of: ${Object.values(FareAdjustmentType).join(', ')}`,
    }),
    adjustmentAmount: z
      .number({ error: 'adjustmentAmount must be a number' })
      .finite('adjustmentAmount must be finite')
      .refine((value) => value !== 0, 'adjustmentAmount cannot be zero')
      .refine(
        (value) => Math.abs(value * 100 - Math.round(value * 100)) < 1e-6,
        'adjustmentAmount supports at most two decimal places',
      ),
    reason: z.string().trim().min(3, 'reason must be at least 3 characters').max(500),
    evidenceReference: z.string().trim().min(1).max(300).optional(),
    paymentReference: z.string().trim().min(1).max(300).optional(),
    idempotencyKey: z.string().trim().min(8).max(128).optional(),
  })
  .strict();

export const FareAdjustmentRideParamSchema = z.object({
  rideId: z.string().uuid('rideId must be a valid UUID'),
});

export const FareAdjustmentItemParamSchema = z.object({
  rideId: z.string().uuid('rideId must be a valid UUID'),
  adjustmentId: z.string().uuid('adjustmentId must be a valid UUID'),
});

export const ListFareAdjustmentsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  approvalStatus: z.enum(['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED']).optional(),
});

export type CreateFareAdjustmentInput = z.infer<typeof CreateFareAdjustmentSchema>;
export type ListFareAdjustmentsQuery = z.infer<typeof ListFareAdjustmentsQuerySchema>;
