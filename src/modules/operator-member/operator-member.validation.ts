import { z } from 'zod';
import { FleetManagerPermission, OperatorMemberStatus } from '@prisma/client';
import { contactNumberSchema, emailSchema } from '../auth/auth.validation';

const name = z.string().trim().min(1).max(100).optional();
const reason = z
  .string({ error: 'A reason is required' })
  .trim()
  .min(5, 'The reason must be at least 5 characters')
  .max(500, 'The reason cannot exceed 500 characters');

const inviteSchema = z.strictObject({
  email: emailSchema,
  permissions: z
    .array(z.nativeEnum(FleetManagerPermission))
    .max(Object.keys(FleetManagerPermission).length)
    .default([])
    .transform((values) => [...new Set(values)]),
});

const token = z.string({ error: 'token is required' }).trim().min(20).max(200);

const acceptSchema = z.strictObject({
  token,
  password: z.string().min(1, 'Password is required').max(72),
  firstName: name,
  lastName: name,
  phone: contactNumberSchema.optional(),
});

const memberParams = z.object({ memberId: z.string().uuid('memberId must be a UUID') });

const adminListQuery = z.object({
  status: z.nativeEnum(OperatorMemberStatus).optional(),
  operatorId: z.string().uuid().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export type InviteMemberInput = z.infer<typeof inviteSchema>;
export type AcceptMemberInvitationInput = z.infer<typeof acceptSchema>;
export type AdminMemberListQuery = z.infer<typeof adminListQuery>;

export const OperatorMemberValidation = {
  invite: { body: inviteSchema },
  member: { params: memberParams },
  withReason: { params: memberParams, body: z.strictObject({ reason }) },
  withOptionalReason: {
    params: memberParams,
    body: z.strictObject({ reason: reason.optional() }).optional(),
  },
  accept: { body: acceptSchema },
  reject: { body: z.strictObject({ token }) },
  adminList: { query: adminListQuery },
};
