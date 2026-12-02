import type { UserRole } from '@prisma/client';

/** ADMIN and SUPER_ADMIN both staff the back office; SUPER_ADMIN can do everything ADMIN can. */
export const isAdminRole = (role: string): role is 'ADMIN' | 'SUPER_ADMIN' =>
  role === 'ADMIN' || role === 'SUPER_ADMIN';

/** Whether `actual` satisfies a route that allows `allowed`, where SUPER_ADMIN implies ADMIN. */
export const roleSatisfies = (actual: string, allowed: readonly UserRole[]): boolean =>
  (allowed as readonly string[]).includes(actual) ||
  (actual === 'SUPER_ADMIN' && allowed.includes('ADMIN'));
