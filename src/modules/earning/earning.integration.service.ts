import prisma from '../../config/db';
import type { InstructionHandler } from '../cancellation-refund/instruction.service';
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

/**
 * `payment.refund.succeeded` from Part 17. `amount` there is the whole Payment; the refunded sum is
 * `refundAmount`.
 */
const onRefundSucceeded = async (payload: Record<string, unknown>): Promise<void> => {
  const rideId = text(payload.rideId);
  const refundId = text(payload.refundId);
  const amount = toDecimal(payload.refundAmount);
  if (!rideId || !refundId || !amount.isPositive() || amount.isZero()) return;
  const ride = await prisma.ride.findUnique({ where: { id: rideId }, select: { status: true } });
  // A Ride that ended without completing never earns anything.
  if (!ride || ['CANCELLED', 'NO_DRIVER_FOUND', 'EXPIRED'].includes(ride.status)) return;
  await EarningService.applyRefund({
    rideId,
    refundId,
    amount,
    currency: text(payload.refundCurrency) ?? EARNING_CURRENCY,
  });
};

/** `fare.adjusted` from Part 16. The adjustment itself is re-read, so only an approved one counts. */
const onFareAdjusted = async (payload: Record<string, unknown>): Promise<void> => {
  const rideId = text(payload.rideId);
  const adjustmentId = text(payload.adjustmentId);
  if (rideId && adjustmentId) await EarningService.applyFareAdjustment(rideId, adjustmentId);
};

const onDriverAccountStatusChanged = async (payload: Record<string, unknown>): Promise<void> => {
  const driverId = text(payload.driverId);
  if (!driverId) return;
  await PayoutService.returnToReview(driverId);
  await EarningService.syncAccountHold(driverId);
};

/** Part 21's instruction to share a collected cancellation fee. This module decides if it applies. */
const onCancellationInstruction: InstructionHandler = async (instruction) => {
  const earning = await EarningService.createCompensation({
    driverId: instruction.beneficiaryId,
    rideId: instruction.rideId,
    amount: instruction.amount,
    currency: instruction.currency,
    reason: instruction.reason,
    reference: instruction.idempotencyKey,
  });
  return earning
    ? { applied: true, reference: earning.id }
    : { applied: false, reason: 'NO_EARNING_POLICY' };
};

export const EarningIntegrationService = {
  onCancellationInstruction,
  onRideCompleted,
  onRefundSucceeded,
  onFareAdjusted,
  onDriverAccountStatusChanged,
};
