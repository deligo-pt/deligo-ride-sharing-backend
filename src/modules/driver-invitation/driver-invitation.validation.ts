import { z } from 'zod';
import { DriverInvitationStatus } from '@prisma/client';
import { contactNumberSchema, emailSchema } from '../auth/auth.validation';

const name = z.string().trim().min(1).max(100).optional();
const token = z.string({ error: 'token is required' }).trim().min(20).max(200);

const inviteSchema = z.strictObject({ email: emailSchema });

const acceptSchema = z.strictObject({
  token,
  password: z.string().min(1, 'Password is required').max(72),
  firstName: name,
  lastName: name,
  phone: contactNumberSchema.optional(),
});

const listQuery = z.object({
  status: z.nativeEnum(DriverInvitationStatus).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export type InviteDriverInput = z.infer<typeof inviteSchema>;
export type AcceptDriverInvitationInput = z.infer<typeof acceptSchema>;
export type DriverInvitationListQuery = z.infer<typeof listQuery>;

export const DriverInvitationValidation = {
  invite: { body: inviteSchema },
  list: { query: listQuery },
  invitation: {
    params: z.object({ invitationId: z.string().uuid('invitationId must be a UUID') }),
  },
  accept: { body: acceptSchema },
};
