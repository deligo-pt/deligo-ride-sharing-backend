import prisma from '../../config/db';
import { toDecimal } from '../../utils/money';
import { PayoutService } from '../payout/payout.service';
import { EARNING_CURRENCY } from './earning.constant';
import { EarningService } from './earning.service';

/** Consumers of other modules' events. Each re-reads state, so a repeat or a late event is safe. */

const text = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);

/** `ride.completed` and `fare.final.calculated`: whichever finds both the completed Ride and its fare. */
const onRideCompleted = async (
  payload: Record<string, unknown>,
  aggregateId: string,
): Promise<void> => {
  const rideId = text(payload.rideId) ?? aggregateId;
  if (rideId) await EarningService.generateForRide(rideId);
};

/** `refund.succeeded` from Part 21: `{ refundId, rideId, amount, currency }`. */
const onRefundSucceeded = async (payload: Record<string, unknown>): Promise<void> => {
  const rideId = text(payload.rideId);
  const refundId = text(payload.refundId);
  const amount = toDecimal(payload.amount);
  if (!rideId || !refundId || !amount.isPositive() || amount.isZero()) return;
  const ride = await prisma.ride.findUnique({ where: { id: rideId }, select: { status: true } });
  // A Ride that was cancelled before completion never earned anything.
  if (ride?.status !== 'COMPLETED') return;
  await EarningService.applyRefund({
    rideId,
    refundId,
    amount,
    currency: text(payload.currency) ?? EARNING_CURRENCY,
  });
};

const onDriverAccountStatusChanged = async (payload: Record<string, unknown>): Promise<void> => {
  const driverId = text(payload.driverId);
  if (!driverId) return;
  await PayoutService.returnToReview(driverId);
  await EarningService.syncAccountHold(driverId);
};

export const EarningIntegrationService = {
  onRideCompleted,
  onRefundSucceeded,
  onDriverAccountStatusChanged,
};
