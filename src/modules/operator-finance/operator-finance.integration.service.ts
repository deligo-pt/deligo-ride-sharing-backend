import prisma from '../../config/db';
import type { InstructionHandler } from '../cancellation-refund/instruction.service';
import { OperatorAdjustmentService } from './adjustment.service';
import { OperatorRevenueService } from './revenue.service';

/** Consumers of other modules' events. Each re-reads state, so a repeat or a late event is safe. */

const text = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);

/**
 * `ride.completed`, `fare.final.calculated` and `earning.created`: whichever is last finds all the
 * information the revenue needs.
 */
const onRideInformation = async (
  payload: Record<string, unknown>,
  aggregateId: string,
): Promise<void> => {
  const rideId = text(payload.rideId) ?? aggregateId;
  if (rideId) await OperatorRevenueService.generateForRide(rideId);
};

/** Validates the revenue against the payment, refunds and disputes as Part 17 records them now. */
const revalidate = async (paymentId: string): Promise<void> => {
  const payment = await prisma.payment.findUnique({
    where: { id: paymentId },
    select: { rideId: true, operatorRevenues: { select: { id: true } } },
  });
  const revenue = payment?.operatorRevenues[0];
  if (revenue) await OperatorRevenueService.confirm(revenue.id);
  else if (payment?.rideId) await OperatorRevenueService.generateForRide(payment.rideId);
};

/** Captured, succeeded, refunded or disputed payments from Part 17. */
const onPaymentChanged = (payload: Record<string, unknown>, aggregateId: string): Promise<void> =>
  revalidate(text(payload.paymentId) ?? aggregateId);

/** `refund.succeeded` from Part 21. It counts only through the refund Part 17 really executed. */
const onRefundSucceeded = async (payload: Record<string, unknown>): Promise<void> => {
  const refundId = text(payload.refundId);
  if (!refundId) return;
  const refund = await prisma.paymentRefund.findUnique({
    where: { refundId },
    select: { paymentId: true },
  });
  if (refund) await revalidate(refund.paymentId);
};

/** Part 21's instruction to share a collected cancellation fee. The agreement decides if it applies. */
const onCancellationInstruction: InstructionHandler = async (instruction) => {
  const adjustment = await OperatorAdjustmentService.applyCancellationShare({
    operatorId: instruction.beneficiaryId,
    rideId: instruction.rideId,
    amount: instruction.amount,
    currency: instruction.currency,
    reason: instruction.reason,
    reference: instruction.idempotencyKey,
  });
  return adjustment
    ? { applied: true, reference: adjustment.id }
    : { applied: false, reason: 'NO_COMMERCIAL_AGREEMENT' };
};

export const OperatorFinanceIntegrationService = {
  onCancellationInstruction,
  onRideInformation,
  onPaymentChanged,
  onRefundSucceeded,
};
