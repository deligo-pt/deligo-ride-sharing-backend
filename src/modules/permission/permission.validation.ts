import { z } from 'zod';

const params = z.object({ userId: z.string().uuid('userId must be a valid UUID') });

const setBody = z
  .object({
    permissionCodes: z.array(z.string().min(1).max(100)).max(300),
    reason: z.string().min(1, 'reason is required').max(500),
  })
  .strict();

export type SetAdminPermissionsDto = z.infer<typeof setBody>;

export const PermissionValidation = {
  byUser: { params },
  set: { params, body: setBody },
};
