import type { PaymentStatus } from '@prisma/client';
import type { TransactionClient } from '../../config/db';
import { RideErrors } from './ride.errors';

/**
 * The platform is prepaid-only: a Ride is searched, assigned and started only while its payment is
 * authorized or captured. Kept free of service imports so that dispatch can use it too.
 */

export const PREPAID_PAYMENT_STATUSES: readonly PaymentStatus[] = [
  'AUTHORIZED',
  'CAPTURED',
  'SUCCEEDED',
  'PARTIALLY_REFUNDED',
];

export const isRidePrepaid = async (db: TransactionClient, rideId: string): Promise<boolean> => {
  const payment = await db.payment.findUnique({
    where: { rideId },
    select: { status: true, authorizationExpiresAt: true },
  });
  if (!payment || !PREPAID_PAYMENT_STATUSES.includes(payment.status)) return false;
  return (
    payment.status !== 'AUTHORIZED' ||
    !payment.authorizationExpiresAt ||
    payment.authorizationExpiresAt.getTime() > Date.now()
  );
};

export const assertRidePrepaid = async (db: TransactionClient, rideId: string): Promise<void> => {
  if (!(await isRidePrepaid(db, rideId))) throw RideErrors.paymentRequired();
};
