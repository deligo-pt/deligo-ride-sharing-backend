import { AppError } from '../../utils/errors';

/**
 * Turns the exceptions raised by the M2 database guards into the application errors the specs name.
 * The application checks first and returns a readable error; these triggers are the second line of
 * defence for every other writer, and their message starts with the error code.
 *
 *   USER_LAST_SUPER_ADMIN            409  (Authentication 11.1)
 *   ADMIN_PROFILE_USER_NOT_ADMIN     422
 *   ADMIN_PROFILE_USER_IMMUTABLE     409
 *   RBAC_PERMISSION_NOT_GRANTABLE    403  (Authentication 6.7)
 *
 * Returns null for anything else, so the caller rethrows the original error.
 */
const INVARIANTS: ReadonlyArray<{ code: string; status: number; message: string }> = [
  {
    code: 'USER_LAST_SUPER_ADMIN',
    status: 409,
    message:
      'This is the last active SUPER_ADMIN. Appoint another SUPER_ADMIN before suspending, deactivating or demoting this one.',
  },
  {
    code: 'ADMIN_PROFILE_USER_NOT_ADMIN',
    status: 422,
    message: 'An admin profile can only belong to an administrator.',
  },
  {
    code: 'ADMIN_PROFILE_USER_IMMUTABLE',
    status: 409,
    message: 'An admin profile cannot be moved to another user.',
  },
  {
    code: 'RBAC_PERMISSION_NOT_GRANTABLE',
    status: 403,
    message: 'A platform permission can only be granted to an ADMIN.',
  },
];

const messageOf = (err: unknown): string => {
  const parts: string[] = [];
  let current: unknown = err;
  for (let depth = 0; depth < 4 && current instanceof Error; depth += 1) {
    parts.push(current.message);
    current = (current as Error & { cause?: unknown }).cause;
  }
  return parts.join('\n');
};

export const translateAdminInvariantError = (err: unknown): AppError | null => {
  const text = messageOf(err);
  for (const invariant of INVARIANTS) {
    if (text.includes(invariant.code)) {
      return new AppError(invariant.message, invariant.status, invariant.code);
    }
  }
  return null;
};
