import crypto from 'node:crypto';
import { Prisma, type Payment, type PaymentRefund, type PaymentRefundStatus } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { config } from '../../config';
import { roundMoney, toMoneyNumber } from '../../utils/money';
import { AdminAuditService } from '../admin/admin-audit.service';
import {
  PAID_STATUSES,
  PAYMENT_AUDIT_EVENTS,
  PAYMENT_EVENT_NAMES,
  REFUNDABLE_PAYMENT_STATUSES,
} from './payment.constant';
import { PaymentErrors } from './payment.errors';
import { publishRefundDomainEvent } from './payment.events';
import {
  amountToString,
  deriveRefundStatus,
  parsePositiveAmount,
  part21RefundIdempotencyKey,
  refundIdempotencyKey,
  refundStatusesReservingBalance,
  safeMessage,
  sanitizePaymentPayload,
  sumRefundAmounts,
} from './payment.util';
import {
  applyPaymentTransition,
  canTransitionPayment,
  lockPaymentRow,
  recordPaymentHistory,
} from './payment.state';
import { getPaymentGateway } from './gateway/payment.gateway.registry';
import type { GatewayRefundResult, GatewayResult } from './gateway/payment.gateway';
import { PaymentMetrics, logPayment } from './payment.observability';
import type { PaymentActor, PaymentRefundView } from './payment.interface';
import type { RefundDto } from './payment.validation';

const toRefundView = (refund: PaymentRefund, replayed?: boolean): PaymentRefundView => ({
  id: refund.id,
  paymentId: refund.paymentId,
  provider: refund.provider,
  providerRefundId: refund.providerRefundId,
  refundId: refund.refundId,
  amount: toMoneyNumber(refund.amount),
  currency: refund.currency,
  status: refund.status,
  reasonCode: refund.reasonCode,
  initiatedBy: refund.initiatedBy,
  failureCode: refund.failureCode,
  failureMessage: refund.failureMessage,
  createdAt: refund.createdAt.toISOString(),
  updatedAt: refund.updatedAt.toISOString(),
  completedAt: refund.completedAt ? refund.completedAt.toISOString() : null,
  ...(replayed !== undefined ? { replayed } : {}),
});

const isRefundStatus = (value: string): value is PaymentRefundStatus =>
  ['PENDING', 'PROCESSING', 'SUCCEEDED', 'FAILED', 'CANCELLED'].includes(value);

export interface RefundInstruction {
  paymentId: string;
  amount?: string;
  currency?: string;
  reasonCode?: string | null;
  refundId?: string | null;
  idempotencyKey?: string | null;
  initiatedBy?: string | null;
  actor?: PaymentActor;
  adminAudit?: { reason: string } | null;
  correlationId?: string | null;
}

export interface RefundOutcome {
  refund: PaymentRefundView;
  replayed: boolean;
}

const sameRefundRequest = (
  existing: PaymentRefund,
  instruction: RefundInstruction,
  parsedAmount: Prisma.Decimal | null,
): boolean => {
  if (existing.paymentId !== instruction.paymentId) return false;
  if (instruction.refundId && existing.refundId !== instruction.refundId) return false;
  if (
    instruction.currency &&
    existing.currency.toUpperCase() !== instruction.currency.toUpperCase()
  ) {
    return false;
  }
  if (parsedAmount && !roundMoney(existing.amount).equals(parsedAmount)) return false;
  if (instruction.reasonCode && existing.reasonCode !== instruction.reasonCode) return false;
  return true;
};

const findExistingRefund = async (
  paymentId: string,
  idempotencyKey: string | null,
  refundId: string | null,
): Promise<PaymentRefund | null> => {
  if (!idempotencyKey && !refundId) return null;
  const OR: Prisma.PaymentRefundWhereInput[] = [];
  if (idempotencyKey) OR.push({ idempotencyKey });
  if (refundId) OR.push({ refundId });
  const existing = await prisma.paymentRefund.findFirst({
    where: { paymentId, OR },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  if (existing) return existing;
  if (refundId) {
    const byRefundId = await prisma.paymentRefund.findUnique({ where: { refundId } });
    if (byRefundId) return byRefundId;
  }
  if (idempotencyKey) {
    const byKey = await prisma.paymentRefund.findUnique({ where: { idempotencyKey } });
    if (byKey) return byKey;
  }
  return null;
};

const deriveAfterRefund = async (
  tx: TransactionClient,
  payment: Payment,
  reasonCode: string,
  metadata: Record<string, unknown>,
  actor?: PaymentActor,
): Promise<void> => {
  const refunds = await tx.paymentRefund.findMany({
    where: { paymentId: payment.id },
    select: { amount: true, status: true },
  });
  const derived = deriveRefundStatus(payment, refunds);
  if (derived !== payment.status) {
    if (canTransitionPayment(payment.status, derived)) {
      await applyPaymentTransition(tx, payment, derived, {
        operationType: 'REFUND',
        actorId: actor?.userId ?? null,
        actorType: actor?.role ?? null,
        correlationId: actor?.correlationId ?? null,
        reasonCode,
        metadata,
        publishEvent: false,
      });
    } else {
      await recordPaymentHistory(tx, {
        paymentId: payment.id,
        previousStatus: payment.status,
        newStatus: payment.status,
        operationType: 'REFUND',
        actorId: actor?.userId ?? null,
        reasonCode: `${reasonCode}_STATUS_UNCHANGED`,
        amount: payment.amount,
        currency: payment.currency,
        metadata,
        correlationId: actor?.correlationId ?? null,
      });
    }
  } else {
    await recordPaymentHistory(tx, {
      paymentId: payment.id,
      previousStatus: payment.status,
      newStatus: payment.status,
      operationType: 'REFUND',
      actorId: actor?.userId ?? null,
      reasonCode,
      amount: payment.amount,
      currency: payment.currency,
      metadata,
      correlationId: actor?.correlationId ?? null,
    });
  }
};

export const refundPayment = async (instruction: RefundInstruction): Promise<RefundOutcome> => {
  const payment = await prisma.payment.findUnique({
    where: { id: instruction.paymentId },
    include: { refunds: true, paymentMethod: true },
  });
  if (!payment) throw PaymentErrors.paymentNotFound();

  const gateway = getPaymentGateway(payment.provider);
  if (!gateway.capabilities.refundPayment) {
    throw PaymentErrors.refundCapabilityUnsupported('refunds');
  }

  let parsedAmount: Prisma.Decimal | null = null;
  if (instruction.amount !== undefined) {
    parsedAmount = parsePositiveAmount(instruction.amount, { max: config.payment.maxAmount });
    if (!parsedAmount) throw PaymentErrors.refundAmountInvalid();
  }

  let idempotencyKey: string | null = null;
  if (instruction.refundId) {
    idempotencyKey = part21RefundIdempotencyKey(instruction.refundId);
  } else if (instruction.idempotencyKey) {
    idempotencyKey = refundIdempotencyKey(payment.id, instruction.idempotencyKey);
  }
  if (instruction.idempotencyKey && instruction.refundId) {
    idempotencyKey = refundIdempotencyKey(payment.id, instruction.idempotencyKey);
  }
  const refundId = instruction.refundId ?? null;

  const earlier = await findExistingRefund(payment.id, idempotencyKey, refundId);
  if (earlier) {
    if (earlier.paymentId === payment.id && sameRefundRequest(earlier, instruction, parsedAmount)) {
      return { refund: toRefundView(earlier, true), replayed: true };
    }
    throw PaymentErrors.refundIdempotencyConflict();
  }

  if (
    parsedAmount &&
    parsedAmount.lessThan(roundMoney(payment.amount)) &&
    !gateway.capabilities.partialRefund
  ) {
    throw PaymentErrors.refundCapabilityUnsupported('partial refunds');
  }

  const created = await prisma.$transaction(async (tx) => {
    await lockPaymentRow(tx, payment.id);
    const locked = await tx.payment.findUniqueOrThrow({
      where: { id: payment.id },
      include: { refunds: true },
    });
    const replay = await findExistingRefundAfterLock(tx, locked.id, idempotencyKey, refundId);
    if (replay) {
      if (locked.id === replay.paymentId && sameRefundRequest(replay, instruction, parsedAmount)) {
        return { replay: true as const, refund: replay };
      }
      throw PaymentErrors.refundIdempotencyConflict();
    }

    if (!REFUNDABLE_PAYMENT_STATUSES.includes(locked.status)) {
      if (locked.status === 'REFUNDED') {
        throw PaymentErrors.refundNotAllowed('This payment has already been fully refunded.');
      }
      throw PaymentErrors.refundNotAllowed();
    }
    if (
      instruction.currency &&
      instruction.currency.toUpperCase() !== locked.currency.toUpperCase()
    ) {
      throw PaymentErrors.currencyMismatch();
    }

    const reserved = sumRefundAmounts(locked.refunds, refundStatusesReservingBalance);
    const remaining = roundMoney(locked.amount).minus(reserved);
    if (remaining.lessThanOrEqualTo(0)) throw PaymentErrors.refundExceedsRefundable();
    const amount = parsedAmount ?? remaining;
    if (amount.lessThanOrEqualTo(0)) throw PaymentErrors.refundAmountInvalid();
    if (amount.greaterThan(remaining)) throw PaymentErrors.refundExceedsRefundable();
    if (amount.greaterThan(new Prisma.Decimal(config.payment.maxAmount))) {
      throw PaymentErrors.refundAmountInvalid();
    }
    if (amount.lessThan(roundMoney(locked.amount)) && !gateway.capabilities.partialRefund) {
      throw PaymentErrors.refundCapabilityUnsupported('partial refunds');
    }

    const effectiveKey =
      idempotencyKey ?? refundIdempotencyKey(locked.id, `auto:${crypto.randomUUID()}`);
    const refund = await tx.paymentRefund.create({
      data: {
        paymentId: locked.id,
        provider: locked.provider,
        amount,
        currency: locked.currency,
        status: 'PENDING',
        reasonCode: instruction.reasonCode ?? null,
        initiatedBy: instruction.initiatedBy ?? instruction.actor?.userId ?? null,
        refundId,
        idempotencyKey: effectiveKey,
      },
    });

    const derived = deriveRefundStatus(locked, [...locked.refunds, refund]);
    const updatedPayment =
      derived !== locked.status && canTransitionPayment(locked.status, derived)
        ? await applyPaymentTransition(tx, locked, derived, {
            operationType: 'REFUND',
            actorId: instruction.actor?.userId ?? null,
            actorType: instruction.actor?.role ?? null,
            correlationId: instruction.correlationId ?? instruction.actor?.correlationId ?? null,
            reasonCode: 'REFUND_REQUESTED',
            metadata: {
              refundId: refund.id,
              part21RefundId: refund.refundId,
              amount: amountToString(refund.amount),
              providerRefundId: refund.providerRefundId,
            },
            publishEvent: false,
          })
        : null;

    const paymentForEvent = updatedPayment ?? locked;
    if (!updatedPayment) {
      await recordPaymentHistory(tx, {
        paymentId: locked.id,
        previousStatus: locked.status,
        newStatus: locked.status,
        operationType: 'REFUND',
        actorId: instruction.actor?.userId ?? null,
        reasonCode: 'REFUND_REQUESTED',
        amount: refund.amount,
        currency: refund.currency,
        metadata: { refundId: refund.id, part21RefundId: refund.refundId },
        correlationId: instruction.correlationId ?? instruction.actor?.correlationId ?? null,
      });
    }
    await publishRefundDomainEvent(
      tx,
      paymentForEvent,
      refund,
      PAYMENT_EVENT_NAMES.REFUND_REQUESTED,
      {
        actorId: instruction.actor?.userId ?? null,
        actorType: instruction.actor?.role ?? null,
        correlationId: instruction.correlationId ?? instruction.actor?.correlationId ?? null,
        extra: { reasonCode: refund.reasonCode },
      },
    );

    if (instruction.adminAudit && instruction.actor?.userId) {
      const actor = instruction.actor;
      await AdminAuditService.record(tx, {
        actor: {
          type: actor.role === 'SUPER_ADMIN' ? 'SUPER_ADMIN' : 'ADMIN',
          userId: actor.userId ?? null,
          sessionId: actor.sessionId ?? null,
        },
        module: 'payment',
        eventType: PAYMENT_AUDIT_EVENTS.REFUND_INITIATED,
        action: 'EXECUTE',
        resourceType: 'PAYMENT_REFUND',
        resourceId: refund.id,
        permissionCode: 'admin:refund:initiate',
        stepUp: actor.stepUp ?? null,
        reason: instruction.adminAudit.reason,
        changedFields: ['status', 'amount'],
        before: {
          paymentId: locked.id,
          paymentReference: locked.paymentReference,
          paymentStatus: locked.status,
          amount: amountToString(locked.amount),
        },
        after: {
          paymentId: locked.id,
          paymentReference: locked.paymentReference,
          refundId: refund.id,
          part21RefundId: refund.refundId,
          amount: amountToString(refund.amount),
          currency: refund.currency,
          status: refund.status,
          reasonCode: refund.reasonCode,
        },
        requestId: actor.requestId ?? null,
        correlationId: actor.correlationId ?? undefined,
      });
    }

    return { replay: false as const, refund };
  });

  if (created.replay) {
    return { refund: toRefundView(created.refund, true), replayed: true };
  }

  const refund = created.refund;
  PaymentMetrics.increment('refundsRequested');
  const startedAt = Date.now();
  let gatewayResult: GatewayResult<GatewayRefundResult>;
  try {
    gatewayResult = await gateway.refundPayment({
      paymentReference: payment.paymentReference,
      providerTransactionId: payment.transactionRef,
      providerMethodId: payment.paymentMethod?.providerMethodId ?? null,
      providerRefundId: refund.providerRefundId,
      amount: amountToString(refund.amount),
      currency: refund.currency,
      idempotencyKey: refund.idempotencyKey ?? `refund:${refund.id}`,
      reasonCode: refund.reasonCode,
      correlationId: instruction.correlationId ?? instruction.actor?.correlationId ?? null,
    });
  } catch (err) {
    gatewayResult = {
      ok: false as const,
      error: {
        code: 'TIMEOUT',
        message: safeMessage(err),
        retryable: false,
        operation: 'refundPayment',
      },
    };
  }
  PaymentMetrics.observeLatency(Date.now() - startedAt);
  PaymentMetrics.increment('gatewayRequests');

  const finalized = await prisma.$transaction(async (tx) => {
    await lockPaymentRow(tx, payment.id);
    const freshPayment = await tx.payment.findUniqueOrThrow({
      where: { id: payment.id },
      include: { refunds: true },
    });
    const freshRefund = await tx.paymentRefund.findUniqueOrThrow({ where: { id: refund.id } });
    if (['SUCCEEDED', 'FAILED', 'CANCELLED'].includes(freshRefund.status)) {
      return freshRefund;
    }

    const ambiguous =
      !gatewayResult.ok &&
      (gatewayResult.error.code === 'TIMEOUT' ||
        gatewayResult.error.code === 'PROCESSING_UNCERTAIN');
    if (ambiguous) {
      const processing = await tx.paymentRefund.update({
        where: { id: freshRefund.id },
        data: {
          status: 'PROCESSING',
          failureCode: gatewayResult.ok ? null : gatewayResult.error.code,
          failureMessage: gatewayResult.ok ? null : safeMessage(gatewayResult.error.message),
          updatedAt: new Date(),
        },
      });
      await recordPaymentHistory(tx, {
        paymentId: freshPayment.id,
        previousStatus: freshPayment.status,
        newStatus: freshPayment.status,
        operationType: 'REFUND',
        actorId: instruction.actor?.userId ?? null,
        reasonCode: 'REFUND_UNCERTAIN',
        amount: freshRefund.amount,
        currency: freshRefund.currency,
        metadata: {
          refundId: freshRefund.id,
          providerRefundId: processing.providerRefundId,
          uncertainty: 'PROVIDER_RESULT_UNKNOWN',
        },
        correlationId: instruction.correlationId ?? instruction.actor?.correlationId ?? null,
      });
      return processing;
    }

    if (!gatewayResult.ok) {
      const now = new Date();
      const failed = await tx.paymentRefund.update({
        where: { id: freshRefund.id },
        data: {
          status: 'FAILED',
          failureCode: gatewayResult.error.code,
          failureMessage: safeMessage(gatewayResult.error.message),
          completedAt: now,
          updatedAt: now,
        },
      });
      await deriveAfterRefund(
        tx,
        freshPayment,
        'REFUND_FAILED',
        { refundId: failed.id, providerRefundId: failed.providerRefundId },
        instruction.actor,
      );
      const latestPayment = await tx.payment.findUniqueOrThrow({ where: { id: payment.id } });
      await publishRefundDomainEvent(tx, latestPayment, failed, PAYMENT_EVENT_NAMES.REFUND_FAILED, {
        actorId: instruction.actor?.userId ?? null,
        actorType: instruction.actor?.role ?? null,
        correlationId: instruction.correlationId ?? instruction.actor?.correlationId ?? null,
        extra: { failureCode: failed.failureCode },
      });
      PaymentMetrics.increment('refundsFailed');
      return failed;
    }

    const data = gatewayResult.data;
    const now = new Date();
    if (!isRefundStatus(data.status)) {
      const processing = await tx.paymentRefund.update({
        where: { id: freshRefund.id },
        data: {
          status: 'PROCESSING',
          providerRefundId: data.providerRefundId ?? freshRefund.providerRefundId,
          failureCode: 'INVALID_RESPONSE',
          failureMessage: 'Provider returned an invalid refund status.',
          updatedAt: now,
        },
      });
      await recordPaymentHistory(tx, {
        paymentId: freshPayment.id,
        previousStatus: freshPayment.status,
        newStatus: freshPayment.status,
        operationType: 'REFUND',
        actorId: instruction.actor?.userId ?? null,
        reasonCode: 'REFUND_UNCERTAIN',
        amount: freshRefund.amount,
        currency: freshRefund.currency,
        metadata: {
          refundId: freshRefund.id,
          providerRefundId: processing.providerRefundId,
          invalidStatus: true,
        },
        correlationId: instruction.correlationId ?? instruction.actor?.correlationId ?? null,
      });
      return processing;
    }

    if (data.status === 'SUCCEEDED') {
      const succeeded = await tx.paymentRefund.update({
        where: { id: freshRefund.id },
        data: {
          status: 'SUCCEEDED',
          providerRefundId: data.providerRefundId ?? freshRefund.providerRefundId,
          failureCode: null,
          failureMessage: null,
          completedAt: now,
          updatedAt: now,
        },
      });
      await deriveAfterRefund(
        tx,
        freshPayment,
        'REFUND_SUCCEEDED',
        { refundId: succeeded.id, providerRefundId: succeeded.providerRefundId },
        instruction.actor,
      );
      const latestPayment = await tx.payment.findUniqueOrThrow({ where: { id: payment.id } });
      await publishRefundDomainEvent(
        tx,
        latestPayment,
        succeeded,
        PAYMENT_EVENT_NAMES.REFUND_SUCCEEDED,
        {
          actorId: instruction.actor?.userId ?? null,
          actorType: instruction.actor?.role ?? null,
          correlationId: instruction.correlationId ?? instruction.actor?.correlationId ?? null,
          extra: { refundId: succeeded.refundId },
        },
      );
      PaymentMetrics.increment('refundsSucceeded');
      return succeeded;
    }

    if (data.status === 'FAILED' || data.status === 'CANCELLED') {
      const failed = await tx.paymentRefund.update({
        where: { id: freshRefund.id },
        data: {
          status: data.status,
          providerRefundId: data.providerRefundId ?? freshRefund.providerRefundId,
          failureCode: data.failureCode ?? (data.status === 'FAILED' ? 'REFUND_FAILED' : null),
          failureMessage: data.status === 'FAILED' ? 'Provider reported refund failure' : null,
          completedAt: now,
          updatedAt: now,
        },
      });
      await deriveAfterRefund(
        tx,
        freshPayment,
        data.status === 'FAILED' ? 'REFUND_FAILED' : 'REFUND_CANCELLED',
        { refundId: failed.id, providerRefundId: failed.providerRefundId },
        instruction.actor,
      );
      if (data.status === 'FAILED') {
        const latestPayment = await tx.payment.findUniqueOrThrow({ where: { id: payment.id } });
        await publishRefundDomainEvent(
          tx,
          latestPayment,
          failed,
          PAYMENT_EVENT_NAMES.REFUND_FAILED,
          {
            actorId: instruction.actor?.userId ?? null,
            actorType: instruction.actor?.role ?? null,
            correlationId: instruction.correlationId ?? instruction.actor?.correlationId ?? null,
            extra: { failureCode: failed.failureCode },
          },
        );
        PaymentMetrics.increment('refundsFailed');
      }
      return failed;
    }

    const pending = await tx.paymentRefund.update({
      where: { id: freshRefund.id },
      data: {
        status: data.status === 'PENDING' ? 'PENDING' : 'PROCESSING',
        providerRefundId: data.providerRefundId ?? freshRefund.providerRefundId,
        failureCode: null,
        failureMessage: null,
        updatedAt: now,
      },
    });
    return pending;
  });

  logPayment('info', {
    operation: 'refund',
    paymentId: payment.id,
    rideId: payment.rideId,
    actorId: instruction.actor?.userId ?? null,
    metadata: { refundId: finalized.id, status: finalized.status },
  });
  return { refund: toRefundView(finalized, false), replayed: false };
};

const findExistingRefundAfterLock = async (
  tx: TransactionClient,
  paymentId: string,
  idempotencyKey: string | null,
  refundId: string | null,
): Promise<PaymentRefund | null> => {
  if (!idempotencyKey && !refundId) return null;
  const OR: Prisma.PaymentRefundWhereInput[] = [];
  if (idempotencyKey) OR.push({ idempotencyKey });
  if (refundId) OR.push({ refundId });
  return tx.paymentRefund.findFirst({
    where: { paymentId, OR },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
};

export const initiateAdminRefund = async (
  actor: {
    userId: string;
    role: string;
    sessionId?: string | null;
    requestId?: string | null;
    correlationId?: string | null;
    stepUp?: { scope: string; verifiedAt: Date } | null;
  },
  paymentId: string,
  dto: RefundDto,
  headerIdempotencyKey?: string,
): Promise<RefundOutcome> => {
  const idempotencyKey = dto.idempotencyKey ?? headerIdempotencyKey?.trim() ?? null;
  return refundPayment({
    paymentId,
    amount: dto.amount,
    currency: dto.currency,
    reasonCode: dto.reasonCode ?? null,
    refundId: dto.refundId ?? null,
    idempotencyKey,
    initiatedBy: actor.userId,
    actor: {
      userId: actor.userId,
      role: actor.role,
      sessionId: actor.sessionId ?? null,
      requestId: actor.requestId ?? null,
      correlationId: actor.correlationId ?? null,
      stepUp: actor.stepUp ?? null,
    },
    adminAudit: { reason: dto.reason },
  });
};

export const PaymentRefundService = {
  refundPayment,
  initiateAdminRefund,
  presentRefund: (refund: PaymentRefund, replayed?: boolean): PaymentRefundView =>
    toRefundView(refund, replayed),
  refundableStatuses: REFUNDABLE_PAYMENT_STATUSES,
  paidStatuses: PAID_STATUSES,
  sanitizeRefundMetadata: sanitizePaymentPayload,
};
