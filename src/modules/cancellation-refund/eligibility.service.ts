import type { CancellationFee, Payment, PaymentRefund, Prisma, Ride } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { config } from '../../config';
import { ZERO, clampZero, minDecimal, multiply, roundMoney, toFixedMoney } from '../../utils/money';
import { getPaymentGateway } from '../payment/gateway/payment.gateway.registry';
import { REFUNDABLE_PAYMENT_STATUSES } from '../payment/payment.constant';
import {
  ACTIVE_REFUND_STATUSES,
  ENDED_WITHOUT_TRIP,
  VOIDABLE_PAYMENT_STATUSES,
} from './cancellation-refund.constant';
import { CancellationRecorder } from './cancellation.recorder';

/**
 * §9 and §23.3. What can still be given back, per source of the original payment:
 * captured − refunded − reserved − approved cancellation fee. Read under the Ride's lock.
 */

export interface RefundSource {
  kind: 'GATEWAY' | 'WALLET';
  /** Part of the refund's business key: Payment.id or WalletTransaction.id. */
  id: string;
  paymentId: string | null;
  walletTransactionId: string | null;
  reference: string;
  currency: string;
  captured: Prisma.Decimal;
  refunded: Prisma.Decimal;
  reserved: Prisma.Decimal;
  retainedFee: Prisma.Decimal;
  available: Prisma.Decimal;
  partialSupported: boolean;
}

export interface RefundPosition {
  ride: Ride;
  payment: (Payment & { refunds: PaymentRefund[] }) | null;
  fee: CancellationFee | null;
  refundApplicable: boolean;
  sources: RefundSource[];
  available: Prisma.Decimal;
}

const sum = (amounts: Prisma.Decimal[]): Prisma.Decimal =>
  amounts.reduce((total, amount) => total.plus(amount), ZERO);

const walletCredits = async (
  tx: TransactionClient,
  where: Prisma.WalletTransactionWhereInput,
): Promise<{ total: Prisma.Decimal; references: Set<string> }> => {
  const credits = await tx.walletTransaction.findMany({
    where: { type: 'REFUND', status: { in: ['COMPLETED', 'REVERSED'] }, ...where },
    select: { grossAmount: true, refundReference: true },
  });
  return {
    total: sum(credits.map((credit) => credit.grossAmount)),
    references: new Set(credits.map((credit) => credit.refundReference ?? '')),
  };
};

type RawSource = Omit<RefundSource, 'retainedFee' | 'available'>;

/** The fee stays with the platform in the same proportion as the two parts were paid (§19.2). */
const retainFee = (sources: RawSource[], fee: CancellationFee | null): RefundSource[] => {
  const captured = sum(sources.map((source) => source.captured));
  const due = fee && fee.feePayer === 'CUSTOMER' ? minDecimal(fee.adjustedAmount, captured) : ZERO;
  let left = due;
  return sources.map((source, index) => {
    const share =
      index === sources.length - 1 || captured.isZero()
        ? left
        : roundMoney(multiply(due, source.captured).div(captured));
    left = left.minus(share);
    const available = clampZero(
      source.captured.minus(source.refunded).minus(source.reserved).minus(share),
    );
    return { ...source, retainedFee: share, available: roundMoney(available) };
  });
};

const position = async (tx: TransactionClient, rideId: string): Promise<RefundPosition | null> => {
  const ride = await tx.ride.findUnique({ where: { id: rideId } });
  if (!ride) return null;
  const cancellation = await CancellationRecorder.current(rideId, tx);
  const payment = await tx.payment.findUnique({
    where: { rideId },
    include: { refunds: true },
  });
  const debit = await tx.walletTransaction.findFirst({
    where: { rideId, type: 'RIDE_PAYMENT', status: 'COMPLETED' },
    orderBy: { createdAt: 'desc' },
  });
  const active = await tx.refund.findMany({
    where: { rideId, refundStatus: { in: [...ACTIVE_REFUND_STATUSES] } },
  });

  const sources: RawSource[] = [];
  if (
    payment &&
    payment.provider !== 'WALLET' &&
    REFUNDABLE_PAYMENT_STATUSES.includes(payment.status)
  ) {
    const toWallet = await walletCredits(tx, {
      paymentReference: payment.paymentReference,
      originalTransactionId: null,
    });
    const instructed = new Set(payment.refunds.map((refund) => refund.refundId));
    // Reserved here until Part 17 or Part 18 holds a record of its own.
    const waiting = active.filter(
      (refund) =>
        refund.originalWalletTransactionId === null &&
        !instructed.has(refund.id) &&
        !toWallet.references.has(refund.id),
    );
    const byStatus = (statuses: PaymentRefund['status'][]): Prisma.Decimal =>
      sum(
        payment.refunds
          .filter((refund) => statuses.includes(refund.status))
          .map((refund) => refund.amount),
      );
    sources.push({
      kind: 'GATEWAY',
      id: payment.id,
      paymentId: payment.id,
      walletTransactionId: null,
      reference: payment.paymentReference,
      currency: payment.currency,
      captured: payment.amount,
      refunded: byStatus(['SUCCEEDED']).plus(toWallet.total),
      reserved: byStatus(['PENDING', 'PROCESSING']).plus(
        sum(waiting.map((refund) => refund.refundAmount)),
      ),
      partialSupported: getPaymentGateway(payment.provider).capabilities.partialRefund,
    });
  }
  if (debit) {
    const credits = await walletCredits(tx, { originalTransactionId: debit.id });
    const waiting = active.filter(
      (refund) =>
        refund.originalWalletTransactionId === debit.id && !credits.references.has(refund.id),
    );
    sources.push({
      kind: 'WALLET',
      id: debit.id,
      paymentId: payment?.provider === 'WALLET' ? payment.id : null,
      walletTransactionId: debit.id,
      reference: debit.transactionReference ?? debit.id,
      currency: debit.currency,
      captured: debit.grossAmount,
      refunded: credits.total,
      reserved: sum(waiting.map((refund) => refund.refundAmount)),
      partialSupported: true,
    });
  }

  const priced = retainFee(sources, cancellation?.fee ?? null);
  return {
    ride,
    payment,
    fee: cancellation?.fee ?? null,
    refundApplicable: cancellation?.refundApplicable ?? true,
    sources: priced,
    available: sum(priced.map((source) => source.available)),
  };
};

export type IneligibleReason =
  | 'RIDE_NOT_ENDED'
  | 'COMPLETED_RIDE_NOT_ENABLED'
  | 'POLICY_NOT_REFUNDABLE'
  | 'PAYMENT_NOT_CAPTURED'
  | 'PAYMENT_UNCERTAIN'
  | 'NOTHING_LEFT';

/** Why nothing can be refunded, or null. `asCustomer` applies the rules for a Customer's request. */
const ineligibleReason = (
  { ride, payment, sources, available, refundApplicable }: RefundPosition,
  asCustomer: boolean,
): IneligibleReason | null => {
  const ended = ENDED_WITHOUT_TRIP.includes(ride.status);
  if (!ended && ride.status !== 'COMPLETED') return 'RIDE_NOT_ENDED';
  if (asCustomer) {
    if (!ended && !config.cancellationRefund.completedRideRequestsEnabled) {
      return 'COMPLETED_RIDE_NOT_ENABLED';
    }
    if (!refundApplicable) return 'POLICY_NOT_REFUNDABLE';
  }
  if (sources.length === 0) {
    return payment?.status === 'PROCESSING' || payment?.status === 'DISPUTED'
      ? 'PAYMENT_UNCERTAIN'
      : 'PAYMENT_NOT_CAPTURED';
  }
  return available.isZero() ? 'NOTHING_LEFT' : null;
};

const PAYMENT_STATE = (payment: RefundPosition['payment']): string => {
  if (!payment) return 'NONE';
  if (payment.status === 'PROCESSING' || payment.status === 'DISPUTED') return 'UNCERTAIN';
  if (payment.status === 'AUTHORIZED') return 'AUTHORIZED';
  if (VOIDABLE_PAYMENT_STATUSES.includes(payment.status)) return 'NOT_PAID';
  if (['FAILED', 'CANCELLED', 'EXPIRED'].includes(payment.status)) return 'FAILED';
  return 'CAPTURED';
};

export interface RefundEligibility {
  permitted: boolean;
  reason: IneligibleReason | null;
  maximumRefundableAmount: string;
  partialRefundPermitted: boolean;
  cancellationFee: string;
  requiresApproval: boolean;
  methods: string[];
  paymentState: string;
  currency: string;
}

const needsApproval = (amount: Prisma.Decimal): boolean =>
  amount.greaterThan(config.cancellationRefund.autoApprovalMaxAmount);

/** §9.1. Says what is possible; it never starts a refund. */
const evaluate = async (rideId: string, asCustomer = true): Promise<RefundEligibility | null> => {
  const found = await prisma.$transaction((tx) => position(tx, rideId));
  return found && describe(found, asCustomer);
};

const describe = (found: RefundPosition, asCustomer: boolean): RefundEligibility => {
  const reason = ineligibleReason(found, asCustomer);
  return {
    permitted: reason === null,
    reason,
    maximumRefundableAmount: toFixedMoney(reason === null ? found.available : ZERO),
    partialRefundPermitted: found.sources.every((source) => source.partialSupported),
    // What the Customer pays. A Driver's fee is not part of the refund.
    cancellationFee: toFixedMoney(
      found.fee?.feePayer === 'CUSTOMER' ? found.fee.adjustedAmount : ZERO,
    ),
    requiresApproval: needsApproval(found.available),
    methods: found.sources.map((source) =>
      source.kind === 'WALLET' ? 'WALLET' : 'PAYMENT_GATEWAY',
    ),
    paymentState: PAYMENT_STATE(found.payment),
    currency: found.payment?.currency ?? found.ride.currency,
  };
};

export const RefundEligibilityService = {
  position,
  ineligibleReason,
  needsApproval,
  describe,
  evaluate,
};
