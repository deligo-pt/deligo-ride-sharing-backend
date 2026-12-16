import { MakerCheckerActionType, MakerCheckerStatus } from '@prisma/client';
import { z } from 'zod';

const ApprovalId = z.object({ approvalId: z.string().uuid('approvalId must be a valid UUID') });

const ListQuery = z.object({
  scope: z.enum(['awaiting_me', 'mine', 'all']).default('awaiting_me'),
  status: z.nativeEnum(MakerCheckerStatus).optional(),
  actionType: z.nativeEnum(MakerCheckerActionType).optional(),
  subjectType: z.string().max(100).optional(),
  subjectId: z.string().max(200).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
export type ApprovalListQuery = z.infer<typeof ListQuery>;

export const ApprovalBodies = {
  approve: z.object({
    expectedPayloadHash: z.string().regex(/^[0-9a-f]{64}$/, 'expectedPayloadHash is required'),
    note: z.string().trim().min(3).max(500).optional(),
  }),
  reject: z.object({ note: z.string().trim().min(3).max(500) }),
  cancel: z.object({ reason: z.string().trim().min(3).max(500) }),
};

export const ApprovalValidation = {
  list: { query: ListQuery },
  byId: { params: ApprovalId },
  approve: { params: ApprovalId, body: ApprovalBodies.approve },
  reject: { params: ApprovalId, body: ApprovalBodies.reject },
  cancel: { params: ApprovalId, body: ApprovalBodies.cancel },
};
