import type { CancellationFeeStatus, Refund, Ride } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { config } from '../../config';
import { ZERO, clampZero, minDecimal, toFixedMoney } from '../../utils/money';
import { SYSTEM_ACTOR } from '../earning/earning.state';
import { PaymentService } from '../payment/payment.service';
import { WalletPaymentService } from '../wallet/wallet.payment.service';
import {
  ENDED_WITHOUT_TRIP,
  VOIDABLE_PAYMENT_STATUSES,
  type RefundReason,
} from './cancellation-refund.constant';
import { notifyUsers, ridePeople } from './cancellation-refund.notification';
import { lockRideRefunds, recordCancellationHistory } from './cancellation-refund.state';
import { CancellationRecorder, type RecordedCancellation } from './cancellation.recorder';
import { RefundEligibilityService } from './eligibility.service';
import { AdjustmentInstructionService } from './instruction.service';
import { RefundService } from './refund.service';

/**
 * What happens to the money of a prepaid Ride that ended without a trip: an authorization is
 * released, captured money goes back the way it came, and an approved fee stays. Every step can be
 * repeated: the ride events, a late payment confirmation and the maintenance job all come here.
 */

export type EndedRideOutcome = 'REFUNDED' | 'VOIDED' | 'MANUAL' | 'NOTHING_DUE';

const RELEASE_REASON = 'RIDE_ENDED_WITHOUT_TRIP';
const PAYMENT_ACTOR = { userId: null, role: 'SYSTEM', correlationId: null };

const refundReason = (ride: Ride, { cancellation }: RecordedCancellation): RefundReason => {
  if (ride.status === 'NO_DRIVER_FOUND') return 'NO_DRIVER_FOUND';
  if (cancellation.cancellationSource === 'CUSTOMER') return 'CUSTOMER_CANCELLATION';
  if (cancellation.cancellationSource === 'DRIVER') return 'DRIVER_CANCELLATION';
  return cancellation.cancellationSource === 'ADMIN' ? 'ADMIN_CANCELLATION' : 'SYSTEM_CANCELLATION';
};

const automaticReference = (rideId: string): string => `ride-ended:${rideId}:`;

/** Voids what was never captured, or captures only an approved fee from the authorization. */
const releasePayment = async (rideId: string, recorded: RecordedCancellation): Promise<boolean> => {
  const payment = await prisma.payment.findUnique({ where: { rideId } });
  if (!payment || !VOIDABLE_PAYMENT_STATUSES.includes(payment.status)) return false;
  const { cancellation, fee } = recorded;
  const due = fee?.feePayer === 'CUSTOMER' ? fee.adjustedAmount : ZERO;
  if (fee && due.greaterThan(0) && payment.status === 'AUTHORIZED') {
    await PaymentService.capturePayment(payment.id, {
      actor: PAYMENT_ACTOR,
      cancellationFee: {
        amount: minDecimal(due, payment.amount),
        currency: fee.currency,
        reference: fee.id,
      },
    });
    return false;
  }
  await PaymentService.cancelPayment(payment.id, RELEASE_REASON, { actor: PAYMENT_ACTOR });
  await prisma.$transaction((tx) =>
    recordCancellationHistory(tx, {
      rideId,
      cancellationId: cancellation.id,
      action: 'PAYMENT_RELEASED',
      actor: SYSTEM_ACTOR,
      metadata: { paymentReference: payment.paymentReference, previousStatus: payment.status },
      idempotencyKey: `payment-released:${payment.id}`,
    }),
  );
  return true;
};

/** Refunds everything that is not an approved fee. A new reference only follows a failure. */
const refundRemaining = async (
  ride: Ride,
  recorded: RecordedCancellation,
): Promise<EndedRideOutcome> => {
  const earlier = await prisma.refund.findMany({
    where: { rideId: ride.id, requestReference: { startsWith: automaticReference(ride.id) } },
  });
  const failed = new Set(
    earlier
      .filter((refund) => refund.refundStatus === 'FAILED')
      .map((refund) => refund.requestReference),
  ).size;
  let refunds: Refund[] = earlier.filter(RefundService.executable);
  if (refunds.length === 0) {
    const position = await prisma.$transaction((tx) =>
      RefundEligibilityService.position(tx, ride.id),
    );
    if (!position || position.available.isZero()) return 'NOTHING_DUE';
    if (failed > config.payment.maxRetries) return 'MANUAL';
    refunds = await RefundService.create({
      rideId: ride.id,
      amount: null,
      reason: refundReason(ride, recorded),
      requestReference: `${automaticReference(ride.id)}${failed}`,
      actor: SYSTEM_ACTOR,
      approvalRequired: () => false,
    });
  }
  const pending = refunds.filter(RefundService.executable);
  if (pending.length === 0) return 'NOTHING_DUE';
  let outcome: EndedRideOutcome = 'REFUNDED';
  for (const refund of pending) {
    const result = await RefundService.execute(refund.id);
    if (result.refundStatus === 'FAILED') outcome = 'MANUAL';
  }
  return outcome;
};

const settleEndedRide = async (rideId: string): Promise<EndedRideOutcome> => {
  const ride = await prisma.ride.findUnique({ where: { id: rideId } });
  if (!ride || !ENDED_WITHOUT_TRIP.includes(ride.status)) return 'NOTHING_DUE';
  const recorded = await CancellationRecorder.ensureRecorded(rideId);
  // A trip that had started, or a fee agreed outside the platform, is for an administrator.
  const external =
    ride.cancellationFeeReference !== null && ride.cancellationFeeReference !== recorded?.fee?.id;
  if (!recorded || external) return 'MANUAL';
  if (ride.startedAt) {
    await finalizeFee(rideId);
    return 'MANUAL';
  }

  // A split payment whose card part is unfinished: the wallet part is only reserved.
  await WalletPaymentService.onExternalFailed(rideId, RELEASE_REASON);
  const voided = await releasePayment(rideId, recorded);
  const refunded = recorded.cancellation.refundApplicable
    ? await refundRemaining(ride, recorded).catch((err: unknown) => {
        // Another worker settled the same Ride in between.
        if ((err as { code?: string }).code === 'REFUND_NOT_ELIGIBLE')
          return 'NOTHING_DUE' as const;
        throw err;
      })
    : 'NOTHING_DUE';
  await finalizeFee(rideId);
  return refunded === 'NOTHING_DUE' && voided ? 'VOIDED' : refunded;
};

const feeStatus = (
  due: CancellationFeeAmount,
  collected: CancellationFeeAmount,
  uncertain: boolean,
): CancellationFeeStatus => {
  if (due.isZero()) return 'WAIVED';
  if (collected.greaterThanOrEqualTo(due)) return 'COLLECTED';
  if (uncertain) return 'PENDING';
  return collected.isZero() ? 'OUTSTANDING' : 'PARTIALLY_COLLECTED';
};
type CancellationFeeAmount = typeof ZERO;

/** Writes down what Part 17 and Part 18 really kept. Expects the Ride's lock. */
const syncFeeInTx = async (tx: TransactionClient, rideId: string): Promise<boolean> => {
  const fee = await tx.cancellationFee.findFirst({
    where: { rideId, feePayer: 'CUSTOMER', collectionStatus: { notIn: ['REQUIRES_REVIEW'] } },
    include: { policy: { select: { scenario: true } } },
  });
  if (!fee) return false;
  const position = (await RefundEligibilityService.position(tx, rideId))!;
  const kept = position.sources.reduce(
    (sum, source) =>
      sum.plus(clampZero(source.captured.minus(source.refunded).minus(source.reserved))),
    ZERO,
  );
  const collected = minDecimal(kept, fee.adjustedAmount);
  const uncertain =
    position.payment !== null &&
    [...VOIDABLE_PAYMENT_STATUSES, 'DISPUTED'].includes(position.payment.status);
  const status = feeStatus(fee.adjustedAmount, collected, uncertain);
  if (status === fee.collectionStatus && collected.equals(fee.collectedAmount)) return false;
  const updated = await tx.cancellationFee.update({
    where: { id: fee.id },
    data: {
      collectionStatus: status,
      collectedAmount: collected,
      paymentReference: position.sources[0]?.reference ?? null,
    },
    include: { policy: { select: { scenario: true } } },
  });
  await tx.rideCancellation.update({
    where: { id: fee.cancellationId },
    data: { feeStatus: status },
  });
  await recordCancellationHistory(tx, {
    rideId,
    cancellationId: fee.cancellationId,
    action: 'FEE_STATUS_CHANGED',
    previousStatus: fee.collectionStatus,
    newStatus: status,
    actor: SYSTEM_ACTOR,
    metadata: { due: toFixedMoney(fee.adjustedAmount), collected: toFixedMoney(collected) },
  });
  await AdjustmentInstructionService.createForFee(tx, updated);
  return status === 'COLLECTED' && fee.collectionStatus === 'PENDING';
};

const finalizeFee = async (rideId: string): Promise<void> => {
  const applied = await prisma.$transaction(async (tx) => {
    await lockRideRefunds(tx, rideId);
    return syncFeeInTx(tx, rideId);
  });
  if (applied) {
    const { customer } = await ridePeople(rideId);
    notifyUsers([customer], 'Cancellation fee applied', 'A cancellation fee was kept.', { rideId });
  }
  await AdjustmentInstructionService.deliverForRide(rideId);
};

const outcomeText = (err: unknown): string =>
  err instanceof Error ? err.message.slice(0, 200) : 'unknown';

/** Retries what the events could not finish. Older Rides are left alone. */
const settleEndedRides = async (now = new Date()): Promise<string[]> => {
  const { lookbackDays, batchSize } = config.cancellationRefund;
  const since = new Date(now.getTime() - lookbackDays * 86_400_000);
  // Only Rides that still hold money or miss their record, so finished ones never fill the batch.
  const rides = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT r."id"
      FROM "rides" r
      LEFT JOIN "payments" p ON p."rideId" = r."id"
      LEFT JOIN "cancellation_fees" f ON f."rideId" = r."id"
     WHERE r."status" IN ('CANCELLED', 'NO_DRIVER_FOUND', 'EXPIRED')
       AND r."updatedAt" >= ${since}
       AND (
         NOT EXISTS (SELECT 1 FROM "ride_cancellations" c
                      WHERE c."rideId" = r."id" AND c."status" = 'COMPLETED')
         OR (
           r."startedAt" IS NULL
           AND (r."cancellationFeeReference" IS NULL OR r."cancellationFeeReference" = f."id")
           AND (
             p."status" IN ('PENDING', 'INITIATED', 'REQUIRES_ACTION', 'PROCESSING', 'AUTHORIZED')
             OR (p."status" IN ('CAPTURED', 'SUCCEEDED', 'PARTIALLY_REFUNDED')
                 AND f."id" IS NULL
                 AND NOT EXISTS (SELECT 1 FROM "ride_cancellations" c
                                  WHERE c."rideId" = r."id" AND NOT c."refundApplicable"))
             OR f."collectionStatus" = 'PENDING'
             OR EXISTS (SELECT 1 FROM "refunds" x
                         WHERE x."rideId" = r."id" AND x."refundStatus" = 'FAILED'
                           AND x."requestReference" LIKE 'ride-ended:%'
                           AND NOT EXISTS (SELECT 1 FROM "refunds" y
                                            WHERE y."rideId" = r."id"
                                              AND y."requestReference" LIKE 'ride-ended:%'
                                              AND y."requestedAt" > x."requestedAt"))
             OR EXISTS (SELECT 1 FROM "wallet_reservations" w
                         WHERE w."sourceId" = r."id" AND w."status" = 'ACTIVE')
           )
         )
       )
     ORDER BY r."updatedAt" DESC
     LIMIT ${batchSize}`;
  const settled: string[] = [];
  for (const { id } of rides) {
    try {
      const outcome = await settleEndedRide(id);
      if (outcome === 'REFUNDED' || outcome === 'VOIDED') settled.push(id);
    } catch (err) {
      console.error('[cancellation-refund] ended ride not settled', id, outcomeText(err));
    }
  }
  return settled;
};

export const EndedRideSettlementService = {
  settleEndedRide,
  settleEndedRides,
  finalizeFee,
  syncFeeInTx,
};
