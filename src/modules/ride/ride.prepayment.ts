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

/**
 * A promotion covered the whole estimate and no fare beyond it has been billed: nothing can be
 * charged, so nothing has to be paid first. A zero estimate without a discount does not count.
 */
export const isFreeRide = async (
  db: TransactionClient,
  rideId: string,
  customerId?: string,
): Promise<boolean> => {
  const free = await db.ride.count({
    where: {
      id: rideId,
      ...(customerId ? { customerId } : {}),
      estimatedFare: 0,
      promoDiscount: { gt: 0 },
      OR: [{ rideFare: { is: null } }, { rideFare: { is: { finalPayableAmount: 0 } } }],
    },
  });
  return free > 0;
};

export const isRidePrepaid = async (db: TransactionClient, rideId: string): Promise<boolean> => {
  if (await isFreeRide(db, rideId)) return true;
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
