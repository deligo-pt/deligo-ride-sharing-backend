import { Prisma, type PaymentRefund, type Refund, type RefundMethod } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { config } from '../../config';
import { AppError } from '../../utils/errors';
import { isSameMoney, minDecimal, multiply, roundMoney, toFixedMoney } from '../../utils/money';
import { SYSTEM_ACTOR, financeReference, type FinanceActor } from '../earning/earning.state';
import { sanitizePaymentPayload } from '../payment/payment.util';
import {
  PaymentRefundService,
  dispatchStoredRefund,
  prepareRefund,
  reserveRefundInTx,
} from '../payment/refund.service';
import { WalletRefundService } from '../wallet/wallet.refund.service';
import {
  REFUND_EVENTS,
  REFUND_REFERENCE_PREFIX,
  type RefundReason,
} from './cancellation-refund.constant';
import { CancellationRefundErrors } from './cancellation-refund.errors';
import { announceRefund } from './cancellation-refund.notification';
import {
  changeRefund,
  lockRideRefunds,
  publishRefundEvent,
  recordRefundHistory,
} from './cancellation-refund.state';
import {
  RefundEligibilityService,
  type RefundPosition,
  type RefundSource,
} from './eligibility.service';

/**
 * §9 to §11. Creates refunds and hands them to Part 17 or Part 18. A refund changes only because the
 * owning module reported a result; an unclear result keeps the money reserved and is never repeated.
 */

export interface CreateRefundInput {
  rideId: string;
  /** Null refunds everything that is left. */
  amount: Prisma.Decimal | null;
  reason: RefundReason;
  description?: string | null;
  requestReference: string;
  actor: FinanceActor;
  /** Whether the total waits for an administrator before anything is executed. */
  approvalRequired: (total: Prisma.Decimal) => boolean;
  asCustomer?: boolean;
  /** Unset follows the original payment. Card money goes to the wallet only when enabled (§10.4). */
  method?: RefundMethod;
}

/** Splits an amount over the sources in proportion to what each still holds. */
const allocate = (
  { sources, available }: RefundPosition,
  amount: Prisma.Decimal,
): Array<{ source: RefundSource; amount: Prisma.Decimal }> => {
  let left = amount;
  const open = sources.filter((source) => source.available.greaterThan(0));
  return open
    .map((source, index) => {
      const share =
        index === open.length - 1
          ? left
          : minDecimal(left, roundMoney(multiply(amount, source.available).div(available)));
      left = left.minus(share);
      return { source, amount: share };
    })
    .filter((part) => part.amount.greaterThan(0));
};

/** Refuses a method the original payment does not allow. True when card money goes to the wallet. */
const convertsToWallet = (
  { ride, sources }: RefundPosition,
  method: RefundMethod | undefined,
): boolean => {
  const byCard = sources.some((source) => source.kind === 'GATEWAY');
  const byWallet = sources.some((source) => source.kind === 'WALLET');
  if (!method || (method === 'WALLET' ? !byCard : !byWallet)) return false;
  const allowed =
    method === 'WALLET' &&
    !byWallet &&
    ride.status !== 'COMPLETED' &&
    config.cancellationRefund.refundToWalletEnabled;
  if (!allowed) throw CancellationRefundErrors.refundMethodUnsupported();
  return true;
};

const requestedAmountOf = (refund: Refund): string | null =>
  (refund.refundCalculationSnapshot as { requestedAmount?: string | null }).requestedAmount ?? null;

/** Expects nothing: takes the Ride's lock itself. The same reference always returns the same refunds. */
const createInTx = async (tx: TransactionClient, input: CreateRefundInput): Promise<Refund[]> => {
  await lockRideRefunds(tx, input.rideId);
  const requested = input.amount ? toFixedMoney(input.amount) : null;
  const earlier = await tx.refund.findMany({
    where: { requestReference: input.requestReference },
    orderBy: { createdAt: 'asc' },
  });
  if (earlier.length > 0) {
    const same = earlier.every(
      (refund) => refund.rideId === input.rideId && requestedAmountOf(refund) === requested,
    );
    if (!same) throw CancellationRefundErrors.idempotencyConflict();
    return earlier;
  }

  // Part 17 changes the payment row under the same row lock.
  await tx.$queryRaw`SELECT 1 FROM "payments" WHERE "rideId" = ${input.rideId} FOR UPDATE`;
  const position = await RefundEligibilityService.position(tx, input.rideId);
  if (!position) throw CancellationRefundErrors.rideNotFound();
  const reason = RefundEligibilityService.ineligibleReason(position, input.asCustomer === true);
  if (reason) throw CancellationRefundErrors.refundNotEligible(reason);
  const amount = input.amount ?? position.available;
  if (amount.greaterThan(position.available)) {
    throw CancellationRefundErrors.refundExceedsAvailable(toFixedMoney(position.available));
  }
  const toWallet = convertsToWallet(position, input.method);
  const approvalRequired = input.approvalRequired(amount);
  const parts = allocate(position, amount);
  const unsupported = parts.some(
    (part) =>
      part.source.kind === 'GATEWAY' &&
      !toWallet &&
      !part.source.partialSupported &&
      !isSameMoney(part.amount, part.source.captured),
  );
  if (unsupported) throw CancellationRefundErrors.partialUnsupported();

  const cancellation = await tx.rideCancellation.findFirst({
    where: { rideId: input.rideId, status: 'COMPLETED' },
    select: { id: true, cancellationPolicyId: true, policyVersion: true },
  });
  const now = new Date();
  const refunds: Refund[] = [];
  for (const { source, amount: part } of parts) {
    const method: RefundMethod =
      source.kind === 'WALLET' || toWallet ? 'WALLET' : 'PAYMENT_GATEWAY';
    const refund = await tx.refund.create({
      data: {
        refundReference: financeReference(REFUND_REFERENCE_PREFIX),
        requestReference: input.requestReference,
        rideId: input.rideId,
        paymentId: source.paymentId,
        customerId: position.ride.customerId,
        cancellationId: cancellation?.id ?? null,
        refundAmount: part,
        approvedAmount: approvalRequired ? null : part,
        currency: source.currency,
        refundMethod: method,
        refundReason: input.reason,
        description: input.description ?? null,
        approvalStatus: approvalRequired ? 'AWAITING_APPROVAL' : 'NOT_REQUIRED',
        originalPaymentReference: source.reference,
        originalWalletTransactionId: source.walletTransactionId,
        initiatedBy: input.actor.userId,
        initiatedByRole: input.actor.role,
        idempotencyKey: `refund:${source.id}:${input.requestReference}`,
        eligibilitySnapshot: {
          ...RefundEligibilityService.describe(position, input.asCustomer === true),
          rideStatus: position.ride.status,
          policyId: cancellation?.cancellationPolicyId ?? null,
          policyVersion: cancellation?.policyVersion ?? null,
        },
        refundCalculationSnapshot: {
          requestedAmount: requested,
          totalAmount: toFixedMoney(amount),
          source: source.kind,
          captured: toFixedMoney(source.captured),
          refundedBefore: toFixedMoney(source.refunded),
          reservedBefore: toFixedMoney(source.reserved),
          retainedCancellationFee: toFixedMoney(source.retainedFee),
          available: toFixedMoney(source.available),
          amount: toFixedMoney(part),
        },
        requestedAt: now,
      },
    });
    await recordRefundHistory(tx, refund, {
      action: 'REQUESTED',
      actor: input.actor,
      reason: input.reason,
      metadata: { amount: toFixedMoney(part), approvalRequired },
    });
    await publishRefundEvent(tx, REFUND_EVENTS.REQUESTED, refund, input.actor);
    refunds.push(refund);
  }
  return refunds;
};

const create = async (input: CreateRefundInput): Promise<Refund[]> =>
  prisma.$transaction((tx) => createInTx(tx, input));

// ------------------------------------------------------------------------------------ execution

const lockRefund = async (tx: TransactionClient, refundId: string): Promise<Refund> => {
  await tx.$queryRaw`SELECT 1 FROM "refunds" WHERE "id" = ${refundId} FOR UPDATE`;
  return tx.refund.findUniqueOrThrow({ where: { id: refundId } });
};

const executable = (refund: Refund): boolean =>
  refund.refundStatus === 'PENDING' &&
  (refund.approvalStatus === 'APPROVED' || refund.approvalStatus === 'NOT_REQUIRED');

const attemptKey = (refundId: string): string => `refund-attempt:${refundId}:1`;
const walletKey = (refundId: string): string => `refund:${refundId}`;

const failure = (err: unknown): { failureCode: string; failureReason: string } => ({
  failureCode: err instanceof AppError ? err.code : 'UNKNOWN',
  failureReason: err instanceof Error ? err.message.slice(0, 300) : 'Unknown error',
});

/** A refusal is definite: the owning module threw a client error before it moved any money. */
const isRefusal = (err: unknown): err is AppError =>
  err instanceof AppError && err.statusCode < 500;

/** PENDING → PROCESSING, with the attempt recorded before anything leaves the platform. */
const submit = async (tx: TransactionClient, refund: Refund, provider: string): Promise<Refund> => {
  await tx.refundAttempt.create({
    data: {
      refundId: refund.id,
      attemptNumber: 1,
      provider,
      idempotencyKey: attemptKey(refund.id),
      requestStatus: 'SUBMITTED',
      requestedAt: new Date(),
    },
  });
  return changeRefund(tx, refund, {
    to: 'PROCESSING',
    action: 'SUBMITTED',
    actor: SYSTEM_ACTOR,
    metadata: { provider },
  });
};

const settle = async (
  refundId: string,
  outcome: {
    to: 'SUCCEEDED' | 'FAILED' | 'REQUIRES_REVIEW' | 'CANCELLED';
    responseStatus: string;
    providerReference?: string | null;
    failureCode?: string | null;
    failureReason?: string | null;
    response?: Record<string, unknown>;
    data?: Prisma.RefundUncheckedUpdateInput;
    reconciled?: boolean;
  },
): Promise<Refund> =>
  prisma.$transaction(async (tx) => {
    let refund = await lockRefund(tx, refundId);
    if (!['PROCESSING', 'REQUIRES_REVIEW'].includes(refund.refundStatus)) return refund;
    if (refund.refundStatus === outcome.to) return refund;
    const now = new Date();
    await tx.refundAttempt.updateMany({
      where: { idempotencyKey: attemptKey(refundId) },
      data: {
        responseStatus: outcome.responseStatus,
        providerReference: outcome.providerReference ?? undefined,
        failureCode: outcome.failureCode ?? null,
        failureReason: outcome.failureReason ?? null,
        sanitizedProviderResponse: outcome.response as Prisma.InputJsonObject | undefined,
        respondedAt: now,
        ...(outcome.reconciled && { reconciledAt: now }),
      },
    });
    // A provider-side cancellation is confirmed only after a review step (§11.2).
    if (outcome.to === 'CANCELLED' && refund.refundStatus === 'PROCESSING') {
      refund = await changeRefund(tx, refund, {
        to: 'REQUIRES_REVIEW',
        action: 'CANCELLATION_REPORTED',
        actor: SYSTEM_ACTOR,
      });
    }
    return changeRefund(tx, refund, {
      to: outcome.to,
      action: outcome.to,
      actor: SYSTEM_ACTOR,
      reason: outcome.failureCode ?? null,
      metadata: {
        responseStatus: outcome.responseStatus,
        providerReference: outcome.providerReference ?? null,
        reconciled: outcome.reconciled ?? false,
      },
      data: {
        ...outcome.data,
        failureCode: outcome.failureCode ?? null,
        failureReason: outcome.failureReason ?? null,
        ...(outcome.to !== 'REQUIRES_REVIEW' && { processedAt: now }),
      },
    });
  });

/** §11.4: the only mapping from a Part 17 refund to a Part 21 refund. */
const applyGatewayResult = async (
  refund: Refund,
  result: PaymentRefund,
  reconciled: boolean,
): Promise<Refund> => {
  const common = {
    responseStatus: result.status,
    providerReference: result.providerRefundId,
    failureCode: result.failureCode,
    failureReason: result.failureMessage,
    response: sanitizePaymentPayload({
      paymentRefundId: result.id,
      status: result.status,
      failureCode: result.failureCode,
    }) as Record<string, unknown>,
    data: { gatewayRefundReference: result.providerRefundId },
    reconciled,
  };
  switch (result.status) {
    case 'SUCCEEDED':
    case 'FAILED':
    case 'CANCELLED':
      return settle(refund.id, { ...common, to: result.status });
    case 'PROCESSING':
      // Part 17 keeps an unclear provider answer in PROCESSING together with its code.
      return result.failureCode
        ? settle(refund.id, { ...common, to: 'REQUIRES_REVIEW' })
        : prisma.refund.findUniqueOrThrow({ where: { id: refund.id } });
    default:
      return prisma.refund.findUniqueOrThrow({ where: { id: refund.id } });
  }
};

const executeGateway = async (seen: Refund): Promise<Refund> => {
  const instruction = {
    paymentId: seen.paymentId!,
    amount: toFixedMoney(seen.approvedAmount ?? seen.refundAmount),
    currency: seen.currency,
    reasonCode: seen.refundReason,
    refundId: seen.id,
    initiatedBy: seen.initiatedBy,
    actor: { userId: seen.initiatedBy, role: seen.initiatedByRole, correlationId: seen.id },
    correlationId: seen.id,
  };
  let paymentRefundId: string | null;
  try {
    paymentRefundId = await prisma.$transaction(async (tx) => {
      await lockRideRefunds(tx, seen.rideId);
      const refund = await lockRefund(tx, seen.id);
      if (!executable(refund)) return null;
      const prepared = await prepareRefund(instruction, tx);
      const reserved = await reserveRefundInTx(tx, prepared, instruction);
      await submit(tx, refund, prepared.payment.provider);
      return reserved.refund.id;
    });
  } catch (err) {
    if (!isRefusal(err)) throw err;
    return refuse(seen.id, err);
  }
  if (paymentRefundId) {
    await dispatchStoredRefund(paymentRefundId, {
      actor: instruction.actor,
      correlationId: seen.id,
    });
  }
  return synchronise(seen.id, false);
};

/** Part 17 or 18 refused before moving money, so the reservation is released (§23.3). */
const refuse = async (refundId: string, err: AppError): Promise<Refund> => {
  const refused = await prisma.$transaction(async (tx) => {
    const refund = await lockRefund(tx, refundId);
    return executable(refund) ? submit(tx, refund, refund.refundMethod) : null;
  });
  // Another worker handed it over in between: its result counts.
  if (!refused) return reload(refundId);
  return settle(refundId, { to: 'FAILED', responseStatus: 'REFUSED', ...failure(err) });
};

/** The credit is posted under one key, so asking Part 18 again can never pay twice. */
const creditWallet = async (refund: Refund, reconciled: boolean): Promise<Refund> => {
  let transactionId: string;
  try {
    const credit = await WalletRefundService.credit({
      customerId: refund.customerId,
      rideId: refund.rideId,
      originalTransactionId: refund.originalWalletTransactionId,
      amount: toFixedMoney(refund.approvedAmount ?? refund.refundAmount),
      currency: refund.currency,
      refundReference: refund.id,
      idempotencyKey: walletKey(refund.id),
      reasonCode: refund.refundReason,
    });
    transactionId = credit.transactionId;
  } catch (err) {
    return isRefusal(err)
      ? settle(refund.id, { to: 'FAILED', responseStatus: 'REFUSED', ...failure(err) })
      : settle(refund.id, { to: 'REQUIRES_REVIEW', responseStatus: 'UNCERTAIN', ...failure(err) });
  }
  if (refund.paymentId && refund.originalWalletTransactionId) {
    await PaymentRefundService.recordWalletRefund({
      paymentId: refund.paymentId,
      refundId: refund.id,
      walletTransactionId: transactionId,
      amount: refund.approvedAmount ?? refund.refundAmount,
      reasonCode: refund.refundReason,
    });
  }
  return settle(refund.id, {
    to: 'SUCCEEDED',
    responseStatus: 'POSTED',
    providerReference: transactionId,
    data: { walletTransactionId: transactionId },
    reconciled,
  });
};

const executeWallet = async (seen: Refund): Promise<Refund> => {
  const submitted = await prisma.$transaction(async (tx) => {
    const refund = await lockRefund(tx, seen.id);
    return executable(refund) ? submit(tx, refund, 'WALLET') : null;
  });
  return submitted ? creditWallet(submitted, false) : reload(seen.id);
};

const reload = (refundId: string): Promise<Refund> =>
  prisma.refund.findUniqueOrThrow({ where: { id: refundId } });

/** Executes an approved refund once. Repeating it only returns the current state. */
const execute = async (refundId: string): Promise<Refund> => {
  const refund = await reload(refundId);
  if (!executable(refund)) return refund;
  const result =
    refund.refundMethod === 'WALLET' ? await executeWallet(refund) : await executeGateway(refund);
  announceRefund(result.id);
  return result;
};

/** Reads the owning module's record. Used by the events and by the reconciliation job. */
const synchronise = async (refundId: string, reconciled = true): Promise<Refund> => {
  const refund = await reload(refundId);
  if (!['PROCESSING', 'REQUIRES_REVIEW'].includes(refund.refundStatus)) return refund;
  // Asking for the same credit again returns the posted one, or posts it when it never happened.
  if (refund.refundMethod === 'WALLET') return creditWallet(refund, reconciled);
  const result = await prisma.paymentRefund.findUnique({ where: { refundId } });
  return result ? applyGatewayResult(refund, result, reconciled) : refund;
};

/** No answer for too long: a person looks at it, and the money stays reserved (§11.3). */
const markUncertain = (refundId: string): Promise<Refund> =>
  settle(refundId, {
    to: 'REQUIRES_REVIEW',
    responseStatus: 'UNCERTAIN',
    failureCode: 'RESULT_OVERDUE',
    failureReason: 'The provider result is overdue.',
  });

export const RefundService = {
  create,
  createInTx,
  execute,
  synchronise,
  markUncertain,
  lockRefund,
  executable,
};
