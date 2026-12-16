import type { CustomerAccountStatus, CustomerStatusSource } from '@prisma/client';
import type { TransactionClient } from '../../config/db';
import { customerError } from './customer.errors';
import { enqueueOutboxEvent } from '../../utils/outbox';

/**
 * The row lock and the compare-and-swap every customer write goes through. Ride creation takes the
 * same row `FOR SHARE`, so a status change and a booking cannot both succeed (spec 12.3).
 */

export const lockCustomer = async (tx: TransactionClient, customerId: string) => {
  await tx.$queryRaw`SELECT 1 FROM "customer_profiles" WHERE "id" = ${customerId} FOR UPDATE`;
  const row = await tx.customerProfile.findUnique({
    where: { id: customerId },
    include: { user: { select: { status: true, isDeleted: true } } },
  });
  if (!row) throw customerError('CUSTOMER_NOT_FOUND', 'Customer not found.');
  return row;
};

/** For the writes only an ACTIVE Customer may make, re-checked under the lock. */
export const lockActiveCustomer = async (tx: TransactionClient, customerId: string) => {
  const row = await lockCustomer(tx, customerId);
  if (row.accountStatus !== 'ACTIVE') {
    throw customerError(
      'CUSTOMER_NOT_ACTIVE',
      'Your customer account does not allow this at the moment.',
      { status: [row.accountStatus] },
    );
  }
  return row;
};

export const assertVersion = (row: { version: number }, version: number): void => {
  if (row.version !== version) {
    throw customerError(
      'CUSTOMER_VERSION_CONFLICT',
      'This customer changed since you loaded it. Reload and try again.',
    );
  }
};

export const assertTransition = (
  row: { accountStatus: CustomerAccountStatus },
  from: readonly CustomerAccountStatus[],
): void => {
  if (!from.includes(row.accountStatus)) {
    throw customerError(
      'CUSTOMER_STATUS_TRANSITION_INVALID',
      'This status change is not allowed.',
      { status: [row.accountStatus] },
    );
  }
};

/** The caller has locked the row and checked the version and the transition. */
export const writeStatus = async (
  tx: TransactionClient,
  customerId: string,
  change: {
    to: CustomerAccountStatus;
    source: CustomerStatusSource;
    reasonCode: string | null;
    actorUserId: string | null;
  },
) => {
  const before = await tx.customerProfile.findUniqueOrThrow({
    where: { id: customerId },
    select: { accountStatus: true },
  });
  const row = await tx.customerProfile.update({
    where: { id: customerId },
    data: {
      accountStatus: change.to,
      statusSource: change.source,
      statusReasonCode: change.reasonCode,
      statusChangedAt: new Date(),
      statusChangedByUserId: change.actorUserId,
      version: { increment: 1 },
    },
  });
  await publishCustomerStatusChanged(tx, row, before.accountStatus);
  return row;
};

/** `customer.status.changed` (Customer Management §9). Ids and codes only. */
export const publishCustomerStatusChanged = async (
  tx: TransactionClient,
  row: {
    id: string;
    userId: string;
    accountStatus: CustomerAccountStatus;
    statusSource: CustomerStatusSource;
    statusReasonCode: string | null;
    statusChangedByUserId: string | null;
    version: number;
  },
  fromStatus: CustomerAccountStatus,
): Promise<void> => {
  await enqueueOutboxEvent(tx, {
    eventName: 'customer.status.changed',
    aggregateType: 'CUSTOMER',
    aggregateId: row.id,
    actorId: row.statusChangedByUserId,
    payload: {
      customerId: row.id,
      userId: row.userId,
      fromStatus,
      toStatus: row.accountStatus,
      statusSource: row.statusSource,
      statusReasonCode: row.statusReasonCode,
      version: row.version,
    },
  });
};
