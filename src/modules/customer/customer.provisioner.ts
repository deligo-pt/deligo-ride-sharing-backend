import type { TransactionClient } from '../../config/db';
import prisma from '../../config/db';
import { customerError } from './customer.errors';

/**
 * Creates the one `Customer` of a User (spec 2.2, 2.3). The database fills in its status, name and
 * preferences from the User, and also provisions on its own when the CUSTOMER role is bound later.
 */

const provision = async (tx: TransactionClient, userId: string): Promise<string> => {
  await tx.customerProfile.createMany({ data: [{ userId }], skipDuplicates: true });
  const row = await tx.customerProfile.findUniqueOrThrow({
    where: { userId },
    select: { id: true, accountStatus: true },
  });
  if (row.accountStatus === 'DELETED_ANONYMIZED') {
    throw customerError('CUSTOMER_ANONYMIZED', 'This customer account no longer exists.');
  }
  return row.id;
};

/** Creates any Customer that a live CUSTOMER role is missing. Returns how many were created. */
const reconcile = async (): Promise<number> => {
  const missing = await prisma.user.findMany({
    where: {
      customerProfile: null,
      isDeleted: false,
      status: { not: 'DELETED_ANONYMIZED' },
      roleBindings: {
        some: { role: 'CUSTOMER', revokedAt: null, grantSource: { not: 'SYSTEM_BOOTSTRAP' } },
      },
    },
    select: { id: true },
    take: 500,
  });
  const { count } = await prisma.customerProfile.createMany({
    data: missing.map((user) => ({ userId: user.id })),
    skipDuplicates: true,
  });
  return count;
};

export const CustomerProvisioner = { provision, reconcile };
