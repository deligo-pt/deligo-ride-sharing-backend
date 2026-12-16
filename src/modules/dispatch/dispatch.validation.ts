import { z } from 'zod';
import { DispatchSessionStatus } from '@prisma/client';

export const DispatchOfferIdParamSchema = z.object({
  offerId: z.string().uuid('offerId must be a valid UUID'),
});

export const DispatchSessionIdParamSchema = z.object({
  sessionId: z.string().uuid('sessionId must be a valid UUID'),
});

export const DispatchRideIdParamSchema = z.object({
  rideId: z.string().uuid('rideId must be a valid UUID'),
});

export const RejectDispatchOfferSchema = z
  .object({
    rejectionReason: z.string().trim().max(500).optional(),
    reason: z.string().trim().max(500).optional(),
  })
  .transform((value) => ({
    rejectionReason: value.rejectionReason ?? value.reason,
  }));
export type RejectDispatchOfferDto = z.infer<typeof RejectDispatchOfferSchema>;

export const UpdateDispatchAvailabilitySchema = z.object({
  isAvailable: z.boolean({ error: 'isAvailable must be a boolean' }),
});
export type UpdateDispatchAvailabilityDto = z.infer<typeof UpdateDispatchAvailabilitySchema>;

export const ListDispatchSessionsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z.nativeEnum(DispatchSessionStatus).optional(),
  rideId: z.string().uuid('rideId must be a valid UUID').optional(),
});
export type ListDispatchSessionsQuery = z.infer<typeof ListDispatchSessionsQuerySchema>;

export const AdminDispatchRideActionSchema = z.object({
  reason: z.string().trim().min(1).max(500).optional(),
});
export type AdminDispatchRideActionDto = z.infer<typeof AdminDispatchRideActionSchema>;

export const AdminDispatchStopSchema = z.object({
  reason: z.string().trim().min(3).max(500),
});
