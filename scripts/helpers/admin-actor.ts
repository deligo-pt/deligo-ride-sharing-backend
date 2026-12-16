/** The acting administrator, as a controller hands it to a service. */
export const asAdmin = (
  userId: string,
  role: 'ADMIN' | 'SUPER_ADMIN' = 'ADMIN',
): { userId: string; role: 'ADMIN' | 'SUPER_ADMIN' } => ({ userId, role });
