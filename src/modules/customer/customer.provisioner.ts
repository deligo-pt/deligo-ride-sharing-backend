import type { TransactionClient } from '../../config/db';
import prisma from '../../config/db';
import { generateReferenceCode, REFERENCE_CODE_ATTEMPTS } from '../../utils/referenceCode';
import { customerError } from './customer.errors';

/**
 * Creates the one `Customer` of a User (spec 2.2, 2.3). The database fills in its status, name and
 * preferences from the User, and also provisions on its own when the CUSTOMER role is bound later.
 */

/**
 * Inserts the User's Customer unless it is there already, and says whether it inserted one. A taken
 * reference code is skipped like any duplicate, so it is drawn again until the Customer exists.
 */
const createIfMissing = async (db: TransactionClient, userId: string): Promise<boolean> => {
  for (let attempt = 0; attempt < REFERENCE_CODE_ATTEMPTS; attempt++) {
    const { count } = await db.customerProfile.createMany({
      data: [{ userId, customerReference: generateReferenceCode('customer') }],
      skipDuplicates: true,
    });
    if (count > 0) return true;
    if (await db.customerProfile.findUnique({ where: { userId }, select: { id: true } })) {
      return false;
    }
  }
  throw new Error('Could not generate a unique customer reference code.');
};

const provision = async (tx: TransactionClient, userId: string): Promise<string> => {
  await createIfMissing(tx, userId);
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
  let count = 0;
  for (const user of missing) {
    if (await createIfMissing(prisma, user.id)) count++;
  }
  return count;
};

export const CustomerProvisioner = { createIfMissing, provision, reconcile };
