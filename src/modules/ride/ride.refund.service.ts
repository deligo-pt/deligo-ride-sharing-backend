import { Prisma, type PaymentStatus, type RideStatus } from '@prisma/client';
import prisma from '../../config/db';
import { config } from '../../config';
import { roundMoney } from '../../utils/money';
import { PAYMENT_EVENT_NAMES } from '../payment/payment.constant';
import { publishRefundDomainEvent } from '../payment/payment.events';
import { PaymentService } from '../payment/payment.service';
import {
  applyPaymentTransition,
  canTransitionPayment,
  lockPaymentRow,
} from '../payment/payment.state';
import { refundIdempotencyKey, refundStatusesReservingBalance } from '../payment/payment.util';
import { PaymentRefundService } from '../payment/refund.service';
import { WalletPaymentService } from '../wallet/wallet.payment.service';
import { WalletRefundService } from '../wallet/wallet.refund.service';
import { logRide } from './ride.observability';

/**
 * A prepaid Ride that ends without a trip gives the Customer their money back, in full, the way it
 * was paid. A Ride whose trip had started, or that carries a cancellation fee, is left to an
 * administrator. Every step is safe to repeat: the ride events, a late payment confirmation and the
 * maintenance sweep all come here.
 */

const ENDED: RideStatus[] = ['CANCELLED', 'NO_DRIVER_FOUND', 'EXPIRED'];

/** No money has moved yet, so the payment is voided. */
const VOIDABLE: PaymentStatus[] = [
  'PENDING',
  'INITIATED',
  'REQUIRES_ACTION',
  'PROCESSING',
  'AUTHORIZED',
];
const REFUNDABLE: PaymentStatus[] = ['CAPTURED', 'SUCCEEDED', 'PARTIALLY_REFUNDED'];

const REASON = 'RIDE_ENDED_WITHOUT_TRIP';
const SWEEP_DAYS = 7;
const BATCH_SIZE = 100;

export type EndedRideOutcome = 'REFUNDED' | 'VOIDED' | 'MANUAL' | 'NOTHING_DUE';

const zero = new Prisma.Decimal(0);

const errorText = (err: unknown): string =>
  err instanceof Error ? err.message.slice(0, 200) : 'unknown';

const walletCredits = async (
  where: Prisma.WalletTransactionWhereInput,
): Promise<Prisma.Decimal> => {
  const sums = await prisma.walletTransaction.aggregate({
    where: { type: 'REFUND', status: { in: ['COMPLETED', 'REVERSED'] }, ...where },
    _sum: { grossAmount: true },
  });
  return sums._sum.grossAmount ?? zero;
};

/** Credits what is left of the Ride's wallet debit: a full wallet payment or a split part. */
const refundWalletDebit = async (rideId: string, customerId: string): Promise<boolean> => {
  const debit = await prisma.walletTransaction.findFirst({
    where: { rideId, type: 'RIDE_PAYMENT', status: 'COMPLETED' },
    orderBy: { createdAt: 'desc' },
  });
  if (!debit) return false;
  const remaining = roundMoney(
    debit.grossAmount.minus(await walletCredits({ originalTransactionId: debit.id })),
  );
  if (remaining.lessThanOrEqualTo(0)) return false;
  const credit = await WalletRefundService.credit({
    customerId,
    rideId,
    originalTransactionId: debit.id,
    amount: remaining.toFixed(2),
    currency: debit.currency,
    refundReference: `RIDE-ENDED-${rideId}`,
    idempotencyKey: `ride-ended:${rideId}`,
    reasonCode: REASON,
  });
  return credit.applied;
};

/** Brings a wallet payment's record in line with the credit, so it reads as refunded. */
const recordWalletRefund = async (rideId: string, paymentId: string): Promise<void> => {
  const credit = await prisma.walletTransaction.findUnique({
    where: { idempotencyKey: `wallet-refund:ride-ended:${rideId}` },
  });
  if (!credit) return;
  const refunded = await walletCredits({ rideId });
  await prisma.$transaction(async (tx) => {
    await lockPaymentRow(tx, paymentId);
    const key = refundIdempotencyKey(paymentId, 'ride-ended');
    if (await tx.paymentRefund.findUnique({ where: { idempotencyKey: key } })) return;
    const payment = await tx.payment.findUniqueOrThrow({ where: { id: paymentId } });
    const refund = await tx.paymentRefund.create({
      data: {
        paymentId,
        provider: payment.provider,
        providerRefundId: credit.id,
        amount: credit.grossAmount,
        currency: credit.currency,
        status: 'SUCCEEDED',
        reasonCode: REASON,
        idempotencyKey: key,
        completedAt: new Date(),
      },
    });
    const next: PaymentStatus = refunded.greaterThanOrEqualTo(payment.amount)
      ? 'REFUNDED'
      : 'PARTIALLY_REFUNDED';
    const updated =
      next !== payment.status && canTransitionPayment(payment.status, next)
        ? await applyPaymentTransition(tx, payment, next, {
            operationType: 'REFUND',
            actorId: null,
            actorType: 'SYSTEM',
            reasonCode: REASON,
            metadata: { refundId: refund.id, walletTransactionId: credit.id },
            publishEvent: false,
          })
        : payment;
    await publishRefundDomainEvent(tx, updated, refund, PAYMENT_EVENT_NAMES.REFUND_SUCCEEDED, {
      actorType: 'SYSTEM',
    });
  });
};

/** Refunds what neither the provider nor the wallet has already given back. */
const refundProviderPayment = async (paymentId: string): Promise<EndedRideOutcome> => {
  const payment = await prisma.payment.findUniqueOrThrow({
    where: { id: paymentId },
    include: { refunds: true },
  });
  const reserved = payment.refunds
    .filter((refund) => refundStatusesReservingBalance.includes(refund.status))
    .reduce((sum, refund) => sum.plus(refund.amount), zero);
  const toWallet = await walletCredits({
    paymentReference: payment.paymentReference,
    originalTransactionId: null,
  });
  const outstanding = roundMoney(payment.amount.minus(reserved).minus(toWallet));
  if (outstanding.lessThanOrEqualTo(0)) return 'NOTHING_DUE';

  const failed = payment.refunds.filter(
    (refund) => refund.reasonCode === REASON && refund.status === 'FAILED',
  ).length;
  if (failed > config.payment.maxRetries) return 'MANUAL';

  const { refund } = await PaymentRefundService.refundPayment({
    paymentId,
    // A new key only after a failure, so concurrent and repeated calls make one refund.
    idempotencyKey: `ride-ended:${failed}`,
    reasonCode: REASON,
    ...(toWallet.greaterThan(0) ? { amount: outstanding.toFixed(2) } : {}),
    actor: { userId: null, role: 'SYSTEM', correlationId: null },
  });
  return refund.status === 'FAILED' ? 'MANUAL' : 'REFUNDED';
};

const settleEndedRide = async (rideId: string): Promise<EndedRideOutcome> => {
  const ride = await prisma.ride.findUnique({
    where: { id: rideId },
    select: {
      status: true,
      startedAt: true,
      cancellationFeeReference: true,
      customerId: true,
    },
  });
  if (!ride || !ENDED.includes(ride.status)) return 'NOTHING_DUE';
  if (ride.startedAt || ride.cancellationFeeReference) return 'MANUAL';

  // A split payment whose card part is unfinished: the wallet part is only reserved.
  await WalletPaymentService.onExternalFailed(rideId, REASON);
  const creditedWallet = await refundWalletDebit(rideId, ride.customerId);

  const payment = await prisma.payment.findUnique({
    where: { rideId },
    select: { id: true, status: true, provider: true },
  });
  if (!payment) return creditedWallet ? 'REFUNDED' : 'NOTHING_DUE';
  if (payment.provider === 'WALLET') {
    await recordWalletRefund(rideId, payment.id);
    return creditedWallet ? 'REFUNDED' : 'NOTHING_DUE';
  }
  if (VOIDABLE.includes(payment.status)) {
    await PaymentService.cancelPayment(payment.id, REASON, {
      actor: { userId: null, role: 'SYSTEM', correlationId: null },
    });
    return 'VOIDED';
  }
  if (REFUNDABLE.includes(payment.status)) return refundProviderPayment(payment.id);
  return creditedWallet ? 'REFUNDED' : 'NOTHING_DUE';
};

/** Retries what the events could not finish. Older Rides are not touched. */
const settleEndedRides = async (now = new Date()): Promise<string[]> => {
  const rides = await prisma.ride.findMany({
    where: {
      status: { in: ENDED },
      startedAt: null,
      cancellationFeeReference: null,
      updatedAt: { gte: new Date(now.getTime() - SWEEP_DAYS * 24 * 60 * 60_000) },
      payment: { is: { status: { in: [...VOIDABLE, ...REFUNDABLE] } } },
    },
    orderBy: { updatedAt: 'desc' },
    take: BATCH_SIZE,
    select: { id: true },
  });
  const settled: string[] = [];
  for (const { id } of rides) {
    try {
      const outcome = await settleEndedRide(id);
      if (outcome === 'REFUNDED' || outcome === 'VOIDED') settled.push(id);
      else if (outcome === 'MANUAL') {
        logRide('error', { operation: 'maintenance:ride_refund', rideId: id, code: 'MANUAL' });
      }
    } catch (err) {
      logRide('error', {
        operation: 'maintenance:ride_refund',
        rideId: id,
        metadata: { message: errorText(err) },
      });
    }
  }
  return settled;
};

/** `ride.cancelled`, `ride.no_driver_found`, `ride.expired` and the payment confirmations. */
const onRideOrPaymentEvent = async (payload: Record<string, unknown>): Promise<void> => {
  if (typeof payload.rideId === 'string') await settleEndedRide(payload.rideId);
};

export const RideRefundService = { settleEndedRide, settleEndedRides, onRideOrPaymentEvent };
