import type { UserRole } from '@prisma/client';

export const isAdminRole = (role: string): role is 'ADMIN' | 'SUPER_ADMIN' =>
  role === 'ADMIN' || role === 'SUPER_ADMIN';

export const roleSatisfies = (actual: string, allowed: readonly UserRole[]): boolean =>
  (allowed as readonly string[]).includes(actual) ||
  (actual === 'SUPER_ADMIN' && allowed.includes('ADMIN'));
