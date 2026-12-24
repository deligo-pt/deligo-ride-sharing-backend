import {
  Prisma,
  type Payment,
  type PaymentRefundStatus,
  type PaymentStatus,
} from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { config } from '../../config';
import {
  PAYMENT_EVENT_NAMES,
  PAYMENT_EVENT_STATUS_MAP,
  PAYMENT_REFUND_EVENT_STATUS_MAP,
  PAYMENT_REFUND_STATUS_TRANSITIONS,
} from './payment.constant';
import { PaymentErrors } from './payment.errors';
import { publishRefundDomainEvent } from './payment.events';
import {
  deriveRefundStatus,
  jsonValue,
  normalizeWebhookEventType,
  parseDateOrNull,
  safeMessage,
  sanitizePaymentPayload,
} from './payment.util';
import {
  applyPaymentTransition,
  canTransitionPayment,
  isEquivalentPaidStatus,
  isStalePaymentTransition,
  lockPaymentRow,
  recordPaymentHistory,
} from './payment.state';
import { paymentFullInclude, recordOpenDiscrepancy } from './reconciliation.service';
import { getWebhookGateway } from './gateway/payment.gateway.registry';
import {
  mapProviderStatus,
  type GatewayError,
  type GatewayWebhookEvent,
} from './gateway/payment.gateway';
import { PaymentMetrics, logPayment } from './payment.observability';
import type { PaymentWebhookAck } from './payment.interface';

export interface NormalizedWebhookEvent {
  providerEventId: string;
  eventType: string;
  paymentReference: string | null;
  providerTransactionId: string | null;
  providerSessionId: string | null;
  providerRefundId: string | null;
  refundReference: string | null;
  amount: string | null;
  currency: string | null;
  status: string | null;
  occurredAt: string | null;
  awaitingClient: boolean;
  failureCode: string | null;
  failureMessage: string | null;
}

const backoffMs = (attempt: number): number =>
  Math.min(config.payment.retryBaseMs * 2 ** Math.max(0, attempt - 1), config.payment.retryMaxMs);

const normalizeEvent = (event: GatewayWebhookEvent): NormalizedWebhookEvent => ({
  providerEventId: event.providerEventId,
  eventType: normalizeWebhookEventType(event.eventType),
  paymentReference: event.paymentReference ?? null,
  providerTransactionId: event.providerTransactionId ?? null,
  providerSessionId: event.providerSessionId ?? null,
  providerRefundId: event.providerRefundId ?? null,
  refundReference: event.refundReference ?? null,
  amount: event.amount !== null && event.amount !== undefined ? String(event.amount) : null,
  currency: event.currency ? event.currency.toUpperCase() : null,
  status: event.status ?? null,
  occurredAt: event.occurredAt ?? null,
  awaitingClient: event.awaitingClient === true,
  failureCode: event.failureCode ?? null,
  failureMessage: event.failureMessage ?? null,
});

const normalizeFromStored = (row: {
  providerEventId: string;
  eventType: string;
  sanitizedPayload: Prisma.JsonValue;
}): NormalizedWebhookEvent => {
  const payload = (row.sanitizedPayload ?? {}) as Record<string, unknown>;
  const str = (value: unknown): string | null =>
    typeof value === 'string' && value.length > 0 ? value : null;
  return {
    providerEventId: str(payload.providerEventId) ?? row.providerEventId,
    eventType: normalizeWebhookEventType(str(payload.eventType) ?? row.eventType),
    paymentReference: str(payload.paymentReference),
    providerTransactionId: str(payload.providerTransactionId),
    providerSessionId: str(payload.providerSessionId),
    providerRefundId: str(payload.providerRefundId),
    refundReference: str(payload.refundReference),
    amount:
      typeof payload.amount === 'string' || typeof payload.amount === 'number'
        ? String(payload.amount)
        : null,
    currency: str(payload.currency)?.toUpperCase() ?? null,
    status: str(payload.status),
    occurredAt: str(payload.occurredAt),
    awaitingClient: payload.awaitingClient === true,
    failureCode: str(payload.failureCode),
    failureMessage: str(payload.failureMessage),
  };
};

const ackOf = (
  eventId: string,
  duplicate: boolean,
  processingStatus: string,
  failureReason?: string | null,
): PaymentWebhookAck => ({
  received: true,
  eventId,
  duplicate,
  processingStatus,
  failureReason: failureReason ?? null,
});

const nextFailureSchedule = (
  attemptCount: number,
  retryable: boolean,
): { attempts: number; nextAttemptAt: Date | null; exhausted: boolean } => {
  const attempts = attemptCount + 1;
  const exhausted = attempts >= config.payment.maxRetries;
  return {
    attempts,
    exhausted,
    nextAttemptAt: retryable && !exhausted ? new Date(Date.now() + backoffMs(attempts)) : null,
  };
};

const markEventFailed = async (
  tx: TransactionClient,
  eventId: string,
  paymentId: string | null,
  failureReason: string,
  retryable: boolean,
  previousAttempts: number,
): Promise<PaymentWebhookAck> => {
  const schedule = nextFailureSchedule(previousAttempts, retryable);
  await tx.paymentWebhookEvent.update({
    where: { id: eventId },
    data: {
      ...(paymentId ? { paymentId } : {}),
      processingStatus: 'FAILED',
      failureReason,
      processedAt: new Date(),
      attempts: { increment: 1 },
      nextAttemptAt: schedule.nextAttemptAt,
    },
  });
  return ackOf(eventId, false, 'FAILED', failureReason);
};

const markEventProcessed = async (
  tx: TransactionClient,
  eventId: string,
  paymentId: string | null,
  status: 'PROCESSED' | 'SKIPPED',
): Promise<PaymentWebhookAck> => {
  await tx.paymentWebhookEvent.update({
    where: { id: eventId },
    data: {
      ...(paymentId ? { paymentId } : {}),
      processingStatus: status,
      failureReason: null,
      processedAt: new Date(),
      attempts: { increment: 1 },
      nextAttemptAt: null,
    },
  });
  return ackOf(eventId, false, status, null);
};

const canTransitionRefund = (from: PaymentRefundStatus, to: PaymentRefundStatus): boolean =>
  from === to || (PAYMENT_REFUND_STATUS_TRANSITIONS[from]?.includes(to) ?? false);

const REFUND_STATUS_RANK: Record<PaymentRefundStatus, number> = {
  PENDING: 0,
  PROCESSING: 1,
  SUCCEEDED: 2,
  FAILED: 2,
  CANCELLED: 2,
};

/**
 * A webhook may only change a payment that belongs to the provider it was verified for. Without
 * this, an event signed for one gateway could drive a payment settled through another.
 */
const providerMatches = (eventProvider: string, paymentProvider: string): boolean =>
  eventProvider.trim().toUpperCase() === paymentProvider.trim().toUpperCase();

const resolvePaymentForEvent = async (
  tx: TransactionClient,
  event: NormalizedWebhookEvent,
): Promise<{ id: string } | null> => {
  if (event.paymentReference) {
    return tx.payment.findUnique({
      where: { paymentReference: event.paymentReference },
      select: { id: true },
    });
  }
  if (event.providerTransactionId) {
    const byTransaction = await tx.payment.findFirst({
      where: {
        OR: [
          { transactionRef: event.providerTransactionId },
          { attempts: { some: { providerTransactionId: event.providerTransactionId } } },
          { transactions: { some: { providerReference: event.providerTransactionId } } },
        ],
      },
      select: { id: true },
    });
    if (byTransaction) return byTransaction;
  }
  if (event.providerSessionId) {
    return tx.payment.findFirst({
      where: {
        OR: [
          { providerSessionId: event.providerSessionId },
          { attempts: { some: { providerSessionId: event.providerSessionId } } },
        ],
      },
      select: { id: true },
    });
  }
  if (event.providerRefundId) {
    const refund = await tx.paymentRefund.findFirst({
      where: { providerRefundId: event.providerRefundId },
      select: { paymentId: true },
    });
    if (refund) return { id: refund.paymentId };
  }
  return null;
};

const resolveRefundForEvent = async (
  tx: TransactionClient,
  event: NormalizedWebhookEvent,
): Promise<{ id: string; paymentId: string } | null> => {
  if (event.providerRefundId) {
    const byProvider = await tx.paymentRefund.findFirst({
      where: { providerRefundId: event.providerRefundId },
      select: { id: true, paymentId: true },
    });
    if (byProvider) return byProvider;
  }
  if (event.refundReference) {
    const byReference = await tx.paymentRefund.findFirst({
      where: {
        OR: [{ id: event.refundReference }, { refundId: event.refundReference }],
      },
      select: { id: true, paymentId: true },
    });
    if (byReference) return byReference;
  }
  let paymentId: string | null = null;
  if (event.paymentReference) {
    const payment = await tx.payment.findUnique({
      where: { paymentReference: event.paymentReference },
      select: { id: true },
    });
    paymentId = payment?.id ?? null;
  }
  if (!paymentId && event.providerTransactionId) {
    const payment = await tx.payment.findFirst({
      where: {
        OR: [
          { transactionRef: event.providerTransactionId },
          { attempts: { some: { providerTransactionId: event.providerTransactionId } } },
          { transactions: { some: { providerReference: event.providerTransactionId } } },
        ],
      },
      select: { id: true },
    });
    paymentId = payment?.id ?? null;
  }
  if (!paymentId) return null;
  let amount: Prisma.Decimal | undefined;
  if (event.amount) {
    try {
      amount = new Prisma.Decimal(event.amount);
    } catch {
      return null;
    }
  }
  const fallback = await tx.paymentRefund.findFirst({
    where: {
      paymentId,
      providerRefundId: null,
      status: { in: ['PENDING', 'PROCESSING'] },
      ...(amount ? { amount } : {}),
      ...(event.currency ? { currency: event.currency.toUpperCase() } : {}),
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true, paymentId: true },
  });
  return fallback;
};

/**
 * A card was declined on an intent the app still holds (PaymentSheet lets the Customer try
 * another one). The Payment stays open: closing it would invite a second, parallel charge.
 */
const recordDeclinedCard = async (
  tx: TransactionClient,
  eventId: string,
  payment: Payment,
  event: NormalizedWebhookEvent,
): Promise<PaymentWebhookAck> => {
  // FAILED or later was decided elsewhere; INITIATED is a server-side confirmation in flight.
  if (payment.status !== 'REQUIRES_ACTION' && payment.status !== 'PROCESSING') {
    return markEventProcessed(tx, eventId, payment.id, 'SKIPPED');
  }
  const failure = {
    failureCode: event.failureCode ?? 'PAYMENT_FAILED',
    failureMessage: safeMessage(event.failureMessage ?? 'The payment method was rejected.'),
  };
  if (payment.status === 'PROCESSING') {
    if (payment.authorizedAt) return markEventProcessed(tx, eventId, payment.id, 'SKIPPED');
    await applyPaymentTransition(tx, payment, 'REQUIRES_ACTION', {
      operationType: 'VERIFY_WEBHOOK',
      actorType: 'PROVIDER',
      reasonCode: failure.failureCode,
      metadata: { webhookEventId: eventId, providerEventId: event.providerEventId },
      update: failure,
    });
  } else {
    await tx.payment.update({ where: { id: payment.id }, data: failure });
  }
  return markEventProcessed(tx, eventId, payment.id, 'PROCESSED');
};

const processPaymentEvent = async (
  eventRow: {
    id: string;
    provider: string;
    attempts: number;
    paymentId: string | null;
  },
  event: NormalizedWebhookEvent,
): Promise<PaymentWebhookAck> => {
  return prisma.$transaction(async (tx) => {
    // We closed this intent ourselves to replace it: the Payment lives on under the new one.
    if (event.eventType === 'payment.superseded') {
      return markEventProcessed(tx, eventRow.id, eventRow.paymentId, 'SKIPPED');
    }
    const mappedStatus = PAYMENT_EVENT_STATUS_MAP[event.eventType];
    let targetStatus: PaymentStatus | undefined = mappedStatus;
    if (!targetStatus && event.status) {
      const normalizedStatus = event.status
        .trim()
        .toUpperCase()
        .replace(/[\s-]+/g, '_');
      const known = [
        'PENDING',
        'INITIATED',
        'REQUIRES_ACTION',
        'AUTHORIZED',
        'PROCESSING',
        'CAPTURED',
        'SUCCEEDED',
        'FAILED',
        'CANCELLED',
        'EXPIRED',
        'REFUND_PENDING',
        'PARTIALLY_REFUNDED',
        'REFUNDED',
        'DISPUTED',
        'COMPLETED',
      ];
      if (known.includes(normalizedStatus)) {
        targetStatus = mapProviderStatus(normalizedStatus);
      }
    }
    if (!targetStatus) {
      return markEventFailed(
        tx,
        eventRow.id,
        eventRow.paymentId,
        'UNSUPPORTED_EVENT_TYPE',
        false,
        eventRow.attempts,
      );
    }

    const resolved = await resolvePaymentForEvent(tx, event);
    if (!resolved) {
      return markEventFailed(
        tx,
        eventRow.id,
        eventRow.paymentId,
        'PAYMENT_NOT_FOUND',
        true,
        eventRow.attempts,
      );
    }
    await lockPaymentRow(tx, resolved.id);
    const payment = await tx.payment.findUniqueOrThrow({
      where: { id: resolved.id },
      include: paymentFullInclude,
    });

    if (event.paymentReference && event.paymentReference !== payment.paymentReference) {
      return markEventFailed(
        tx,
        eventRow.id,
        payment.id,
        'PAYMENT_REFERENCE_MISMATCH',
        false,
        eventRow.attempts,
      );
    }
    if (!providerMatches(eventRow.provider, payment.provider)) {
      return markEventFailed(
        tx,
        eventRow.id,
        payment.id,
        'PROVIDER_MISMATCH',
        false,
        eventRow.attempts,
      );
    }

    let providerAmount: Prisma.Decimal | null = null;
    if (event.amount) {
      try {
        providerAmount = new Prisma.Decimal(event.amount);
      } catch {
        return markEventFailed(
          tx,
          eventRow.id,
          payment.id,
          'INVALID_AMOUNT',
          false,
          eventRow.attempts,
        );
      }
      if (!providerAmount.isFinite() || providerAmount.lessThanOrEqualTo(0)) {
        return markEventFailed(
          tx,
          eventRow.id,
          payment.id,
          'INVALID_AMOUNT',
          false,
          eventRow.attempts,
        );
      }
    }
    if (providerAmount && !providerAmount.equals(payment.amount)) {
      await recordOpenDiscrepancy(tx, {
        paymentId: payment.id,
        provider: payment.provider,
        providerReference: event.providerTransactionId ?? payment.transactionRef,
        internalStatus: payment.status,
        providerStatus: event.status ?? targetStatus,
        internalAmount: payment.amount,
        providerAmount,
        currency: payment.currency,
        discrepancyType: 'AMOUNT_MISMATCH',
        resolutionNote: `Webhook ${event.providerEventId} reported amount ${providerAmount.toFixed(2)}.`,
      });
      return markEventFailed(
        tx,
        eventRow.id,
        payment.id,
        'AMOUNT_MISMATCH',
        false,
        eventRow.attempts,
      );
    }
    if (event.currency && event.currency.toUpperCase() !== payment.currency.toUpperCase()) {
      await recordOpenDiscrepancy(tx, {
        paymentId: payment.id,
        provider: payment.provider,
        providerReference: event.providerTransactionId ?? payment.transactionRef,
        internalStatus: payment.status,
        providerStatus: event.status ?? targetStatus,
        internalAmount: payment.amount,
        providerAmount: providerAmount ?? null,
        currency: payment.currency,
        discrepancyType: 'CURRENCY_MISMATCH',
        resolutionNote: `Webhook ${event.providerEventId} reported currency ${event.currency}.`,
      });
      return markEventFailed(
        tx,
        eventRow.id,
        payment.id,
        'CURRENCY_MISMATCH',
        false,
        eventRow.attempts,
      );
    }
    if (
      event.providerTransactionId &&
      payment.transactionRef &&
      event.providerTransactionId !== payment.transactionRef
    ) {
      await recordOpenDiscrepancy(tx, {
        paymentId: payment.id,
        provider: payment.provider,
        providerReference: event.providerTransactionId,
        internalStatus: payment.status,
        providerStatus: event.status ?? targetStatus,
        internalAmount: payment.amount,
        providerAmount: providerAmount ?? null,
        currency: payment.currency,
        discrepancyType: 'REFERENCE_MISMATCH',
        resolutionNote: `Webhook ${event.providerEventId} transaction reference does not match the stored reference.`,
      });
      return markEventFailed(
        tx,
        eventRow.id,
        payment.id,
        'REFERENCE_MISMATCH',
        false,
        eventRow.attempts,
      );
    }

    const now = new Date();
    if (event.awaitingClient) {
      return recordDeclinedCard(tx, eventRow.id, payment, event);
    }
    // Only an explicit retry reopens a closed payment; a late "action needed" must not.
    if (
      targetStatus === 'REQUIRES_ACTION' &&
      (payment.status === 'FAILED' || payment.status === 'EXPIRED')
    ) {
      return markEventProcessed(tx, eventRow.id, payment.id, 'SKIPPED');
    }
    if (targetStatus === payment.status || isEquivalentPaidStatus(payment.status, targetStatus)) {
      const update: Prisma.PaymentUncheckedUpdateInput = {};
      if (!payment.transactionRef && event.providerTransactionId) {
        update.transactionRef = event.providerTransactionId;
      }
      if (!payment.providerSessionId && event.providerSessionId) {
        update.providerSessionId = event.providerSessionId;
      }
      if (Object.keys(update).length > 0) {
        await tx.payment.update({ where: { id: payment.id }, data: update });
      }
      return markEventProcessed(tx, eventRow.id, payment.id, 'PROCESSED');
    }

    if (canTransitionPayment(payment.status, targetStatus)) {
      // Money has only moved when the provider says how much, in which currency. Both were already
      // compared to the payment above when present; a paid transition must not rely on them being
      // absent.
      if (
        (targetStatus === 'CAPTURED' || targetStatus === 'SUCCEEDED') &&
        !(providerAmount && event.currency)
      ) {
        return markEventFailed(
          tx,
          eventRow.id,
          payment.id,
          'AMOUNT_OR_CURRENCY_MISSING',
          false,
          eventRow.attempts,
        );
      }
      const update: Prisma.PaymentUncheckedUpdateInput = {};
      if (!payment.transactionRef && event.providerTransactionId) {
        update.transactionRef = event.providerTransactionId;
      }
      if (!payment.providerSessionId && event.providerSessionId) {
        update.providerSessionId = event.providerSessionId;
      }
      if (targetStatus === 'AUTHORIZED') {
        update.authorizedAt = payment.authorizedAt ?? now;
        update.authorizationExpiresAt =
          payment.authorizationExpiresAt ??
          new Date(now.getTime() + config.payment.authorizationTtlMinutes * 60_000);
        update.failureCode = null;
        update.failureMessage = null;
      }
      if (targetStatus === 'CAPTURED' || targetStatus === 'SUCCEEDED') {
        update.paidAt = payment.paidAt ?? now;
        if (targetStatus === 'CAPTURED') update.capturedAt = payment.capturedAt ?? now;
        update.failureCode = null;
        update.failureMessage = null;
      }
      if (targetStatus === 'FAILED' || targetStatus === 'EXPIRED') {
        update.failureCode = targetStatus === 'FAILED' ? 'PROVIDER_FAILED' : 'PROVIDER_EXPIRED';
        update.failureMessage =
          targetStatus === 'FAILED'
            ? 'Payment provider reported failure.'
            : 'Payment session or authorization expired at provider.';
      }
      if (targetStatus === 'DISPUTED') {
        update.failureCode = 'PROVIDER_DISPUTE';
        update.failureMessage = 'Payment provider reported a dispute.';
      }
      const isTerminal = [
        'AUTHORIZED',
        'CAPTURED',
        'SUCCEEDED',
        'FAILED',
        'CANCELLED',
        'EXPIRED',
      ].includes(targetStatus);
      await applyPaymentTransition(tx, payment, targetStatus, {
        operationType: 'VERIFY_WEBHOOK',
        actorType: 'PROVIDER',
        providerReference: event.providerTransactionId ?? payment.transactionRef,
        reasonCode: `WEBHOOK_${event.eventType}`,
        metadata: {
          webhookEventId: eventRow.id,
          providerEventId: event.providerEventId,
          eventType: event.eventType,
          providerStatus: event.status ?? targetStatus,
          occurredAt: event.occurredAt,
        },
        update,
        eventName: targetStatus === 'EXPIRED' ? PAYMENT_EVENT_NAMES.FAILED : undefined,
        eventExtra:
          targetStatus === 'EXPIRED'
            ? { status: 'EXPIRED', reasonCode: 'PROVIDER_EXPIRED' }
            : { providerEventId: event.providerEventId, eventType: event.eventType },
      });
      const latestAttempt = await tx.paymentAttempt.findFirst({
        where: { paymentId: payment.id },
        orderBy: { attemptNumber: 'desc' },
      });
      if (
        latestAttempt &&
        latestAttempt.status !== targetStatus &&
        ['PENDING', 'INITIATED', 'REQUIRES_ACTION', 'PROCESSING', 'AUTHORIZED'].includes(
          latestAttempt.status,
        )
      ) {
        await tx.paymentAttempt.update({
          where: { id: latestAttempt.id },
          data: {
            status: targetStatus,
            completedAt: isTerminal ? now : latestAttempt.completedAt,
            providerTransactionId:
              latestAttempt.providerTransactionId ?? event.providerTransactionId ?? null,
            providerSessionId: latestAttempt.providerSessionId ?? event.providerSessionId ?? null,
          },
        });
      }
      return markEventProcessed(tx, eventRow.id, payment.id, 'PROCESSED');
    }

    if (isStalePaymentTransition(payment.status, targetStatus)) {
      return markEventProcessed(tx, eventRow.id, payment.id, 'SKIPPED');
    }

    await recordOpenDiscrepancy(tx, {
      paymentId: payment.id,
      provider: payment.provider,
      providerReference: event.providerTransactionId ?? payment.transactionRef,
      internalStatus: payment.status,
      providerStatus: event.status ?? targetStatus,
      internalAmount: payment.amount,
      providerAmount: providerAmount ?? null,
      currency: payment.currency,
      discrepancyType: 'INVALID_STATUS_TRANSITION',
      resolutionNote: `Webhook ${event.providerEventId} requested ${payment.status} -> ${targetStatus}.`,
    });
    return markEventFailed(
      tx,
      eventRow.id,
      payment.id,
      'INVALID_STATUS_TRANSITION',
      false,
      eventRow.attempts,
    );
  });
};

const processRefundEvent = async (
  eventRow: {
    id: string;
    provider: string;
    attempts: number;
    paymentId: string | null;
  },
  event: NormalizedWebhookEvent,
): Promise<PaymentWebhookAck> => {
  return prisma.$transaction(async (tx) => {
    const mappedRefundStatus = PAYMENT_REFUND_EVENT_STATUS_MAP[event.eventType];
    let targetStatus: PaymentRefundStatus | undefined = mappedRefundStatus;
    if (!targetStatus && event.status) {
      const normalized = event.status.trim().toUpperCase();
      if (['PENDING', 'PROCESSING', 'SUCCEEDED', 'FAILED', 'CANCELLED'].includes(normalized)) {
        targetStatus = normalized as PaymentRefundStatus;
      }
    }
    if (!targetStatus) {
      return markEventFailed(
        tx,
        eventRow.id,
        eventRow.paymentId,
        'UNSUPPORTED_EVENT_TYPE',
        false,
        eventRow.attempts,
      );
    }

    const resolved = await resolveRefundForEvent(tx, event);
    if (!resolved) {
      return markEventFailed(
        tx,
        eventRow.id,
        eventRow.paymentId,
        'REFUND_NOT_FOUND',
        false,
        eventRow.attempts,
      );
    }
    await lockPaymentRow(tx, resolved.paymentId);
    const payment = await tx.payment.findUniqueOrThrow({
      where: { id: resolved.paymentId },
      include: paymentFullInclude,
    });
    const refund = await tx.paymentRefund.findUniqueOrThrow({ where: { id: resolved.id } });

    if (event.paymentReference && event.paymentReference !== payment.paymentReference) {
      return markEventFailed(
        tx,
        eventRow.id,
        payment.id,
        'PAYMENT_REFERENCE_MISMATCH',
        false,
        eventRow.attempts,
      );
    }
    if (!providerMatches(eventRow.provider, payment.provider)) {
      return markEventFailed(
        tx,
        eventRow.id,
        payment.id,
        'PROVIDER_MISMATCH',
        false,
        eventRow.attempts,
      );
    }

    let providerAmount: Prisma.Decimal | null = null;
    if (event.amount) {
      try {
        providerAmount = new Prisma.Decimal(event.amount);
      } catch {
        return markEventFailed(
          tx,
          eventRow.id,
          payment.id,
          'INVALID_AMOUNT',
          false,
          eventRow.attempts,
        );
      }
      if (!providerAmount.equals(refund.amount)) {
        await recordOpenDiscrepancy(tx, {
          paymentId: payment.id,
          provider: payment.provider,
          providerReference: refund.providerRefundId ?? event.providerRefundId,
          internalStatus: payment.status,
          providerStatus: event.status ?? targetStatus,
          internalAmount: payment.amount,
          providerAmount,
          currency: payment.currency,
          discrepancyType: 'REFUND_AMOUNT_MISMATCH',
          resolutionNote: `Refund webhook ${event.providerEventId} reported amount ${providerAmount.toFixed(2)}.`,
        });
        return markEventFailed(
          tx,
          eventRow.id,
          payment.id,
          'REFUND_AMOUNT_MISMATCH',
          false,
          eventRow.attempts,
        );
      }
    }
    if (event.currency && event.currency.toUpperCase() !== refund.currency.toUpperCase()) {
      await recordOpenDiscrepancy(tx, {
        paymentId: payment.id,
        provider: payment.provider,
        providerReference: refund.providerRefundId ?? event.providerRefundId,
        internalStatus: payment.status,
        providerStatus: event.status ?? targetStatus,
        internalAmount: payment.amount,
        providerAmount: providerAmount ?? null,
        currency: payment.currency,
        discrepancyType: 'REFUND_CURRENCY_MISMATCH',
        resolutionNote: `Refund webhook ${event.providerEventId} reported currency ${event.currency}.`,
      });
      return markEventFailed(
        tx,
        eventRow.id,
        payment.id,
        'REFUND_CURRENCY_MISMATCH',
        false,
        eventRow.attempts,
      );
    }

    const now = new Date();
    if (refund.status === targetStatus) {
      if (!refund.providerRefundId && event.providerRefundId) {
        await tx.paymentRefund.update({
          where: { id: refund.id },
          data: { providerRefundId: event.providerRefundId, updatedAt: now },
        });
      }
      return markEventProcessed(tx, eventRow.id, payment.id, 'PROCESSED');
    }

    if (canTransitionRefund(refund.status, targetStatus)) {
      const terminal = ['SUCCEEDED', 'FAILED', 'CANCELLED'].includes(targetStatus);
      const updatedRefund = await tx.paymentRefund.update({
        where: { id: refund.id },
        data: {
          status: targetStatus,
          providerRefundId: refund.providerRefundId ?? event.providerRefundId ?? null,
          completedAt: terminal ? now : refund.completedAt,
          failureCode:
            targetStatus === 'FAILED'
              ? 'PROVIDER_FAILED'
              : targetStatus === 'SUCCEEDED'
                ? null
                : refund.failureCode,
          failureMessage:
            targetStatus === 'FAILED'
              ? 'Provider reported refund failure'
              : targetStatus === 'SUCCEEDED'
                ? null
                : refund.failureMessage,
          updatedAt: now,
        },
      });
      const refundsAll = await tx.paymentRefund.findMany({
        where: { paymentId: payment.id },
        select: { amount: true, status: true },
      });
      const derived = deriveRefundStatus(payment, refundsAll);
      if (derived !== payment.status && canTransitionPayment(payment.status, derived)) {
        await applyPaymentTransition(tx, payment, derived, {
          operationType: 'REFUND',
          actorType: 'PROVIDER',
          providerReference: updatedRefund.providerRefundId,
          reasonCode: `REFUND_${targetStatus}`,
          metadata: {
            refundId: updatedRefund.id,
            providerRefundId: updatedRefund.providerRefundId,
            webhookEventId: eventRow.id,
          },
          publishEvent: false,
        });
      } else {
        await recordPaymentHistory(tx, {
          paymentId: payment.id,
          previousStatus: payment.status,
          newStatus: payment.status,
          operationType: 'REFUND',
          providerReference: updatedRefund.providerRefundId,
          reasonCode: `REFUND_${targetStatus}`,
          amount: updatedRefund.amount,
          currency: updatedRefund.currency,
          metadata: {
            refundId: updatedRefund.id,
            providerRefundId: updatedRefund.providerRefundId,
            webhookEventId: eventRow.id,
          },
        });
      }
      if (targetStatus === 'SUCCEEDED' || targetStatus === 'FAILED') {
        await publishRefundDomainEvent(
          tx,
          payment,
          updatedRefund,
          targetStatus === 'SUCCEEDED'
            ? PAYMENT_EVENT_NAMES.REFUND_SUCCEEDED
            : PAYMENT_EVENT_NAMES.REFUND_FAILED,
          {
            actorType: 'PROVIDER',
            extra: { providerEventId: event.providerEventId, webhookEventId: eventRow.id },
          },
        );
      }
      return markEventProcessed(tx, eventRow.id, payment.id, 'PROCESSED');
    }

    if (REFUND_STATUS_RANK[targetStatus] < REFUND_STATUS_RANK[refund.status]) {
      return markEventProcessed(tx, eventRow.id, payment.id, 'SKIPPED');
    }

    await recordOpenDiscrepancy(tx, {
      paymentId: payment.id,
      provider: payment.provider,
      providerReference: refund.providerRefundId ?? event.providerRefundId,
      internalStatus: payment.status,
      providerStatus: event.status ?? targetStatus,
      internalAmount: payment.amount,
      providerAmount: providerAmount ?? null,
      currency: payment.currency,
      discrepancyType: 'REFUND_STATUS_MISMATCH',
      resolutionNote: `Refund webhook ${event.providerEventId} requested ${refund.status} -> ${targetStatus}.`,
    });
    return markEventFailed(
      tx,
      eventRow.id,
      payment.id,
      'INVALID_REFUND_TRANSITION',
      false,
      eventRow.attempts,
    );
  });
};

const isRefundWebhookEvent = (eventType: string): boolean =>
  Boolean(PAYMENT_REFUND_EVENT_STATUS_MAP[eventType]) || eventType.startsWith('refund.');

export const processWebhookEventById = async (eventId: string): Promise<PaymentWebhookAck> => {
  const eventRow = await prisma.paymentWebhookEvent.findUnique({ where: { id: eventId } });
  if (!eventRow) throw PaymentErrors.webhookInvalidPayload('Webhook event not found.');
  if (eventRow.processingStatus === 'PROCESSED' || eventRow.processingStatus === 'SKIPPED') {
    return ackOf(eventRow.id, true, eventRow.processingStatus, eventRow.failureReason);
  }
  if (!eventRow.signatureVerified) {
    await prisma.paymentWebhookEvent.update({
      where: { id: eventRow.id },
      data: {
        processingStatus: 'FAILED',
        failureReason: 'SIGNATURE_NOT_VERIFIED',
        processedAt: new Date(),
        nextAttemptAt: null,
      },
    });
    return ackOf(eventRow.id, false, 'FAILED', 'SIGNATURE_NOT_VERIFIED');
  }

  const event = normalizeFromStored(eventRow);
  try {
    const ack = isRefundWebhookEvent(event.eventType)
      ? await processRefundEvent(eventRow, event)
      : await processPaymentEvent(eventRow, event);
    if (ack.processingStatus === 'PROCESSED') PaymentMetrics.increment('webhooksProcessed');
    if (ack.processingStatus === 'FAILED') PaymentMetrics.increment('webhooksFailed');
    return ack;
  } catch (err) {
    const schedule = nextFailureSchedule(eventRow.attempts, true);
    const reason = `PROCESSING_ERROR:${safeMessage(err)}`.slice(0, 500);
    await prisma.paymentWebhookEvent
      .update({
        where: { id: eventRow.id },
        data: {
          processingStatus: 'FAILED',
          failureReason: reason,
          processedAt: new Date(),
          attempts: { increment: 1 },
          nextAttemptAt: schedule.nextAttemptAt,
        },
      })
      .catch(() => undefined);
    logPayment('error', {
      operation: 'webhook:process',
      paymentId: eventRow.paymentId ?? undefined,
      code: 'WEBHOOK_PROCESSING_ERROR',
      metadata: { eventId: eventRow.id, reason: reason.slice(0, 120) },
    });
    PaymentMetrics.increment('webhooksFailed');
    return ackOf(eventRow.id, false, 'FAILED', reason);
  }
};

export const verifyWebhook = async (
  provider: string,
  rawBody: Buffer,
  headers: Record<string, string | string[] | undefined>,
): Promise<NormalizedWebhookEvent> => {
  const gateway = getWebhookGateway(provider);
  if (!gateway.capabilities.webhookVerification) {
    throw PaymentErrors.webhookUnsupported();
  }
  if (!rawBody || rawBody.length === 0) {
    throw PaymentErrors.webhookInvalidPayload('Webhook request body is empty.');
  }
  const verification = await gateway.verifyWebhook({
    provider: provider.toLowerCase(),
    rawBody,
    headers,
  });
  if (!verification.ok) {
    const error: GatewayError = verification.error;
    if (error.code === 'CAPABILITY_UNSUPPORTED') throw PaymentErrors.webhookUnsupported();
    if (error.code === 'INVALID_SIGNATURE') throw PaymentErrors.webhookInvalidSignature();
    if (error.code === 'INVALID_PAYLOAD') throw PaymentErrors.webhookInvalidPayload(error.message);
    throw PaymentErrors.webhookInvalidPayload('Webhook verification failed.');
  }
  const event = normalizeEvent(verification.event);
  if (!event.providerEventId || !event.eventType) {
    throw PaymentErrors.webhookInvalidPayload('Webhook event is missing required fields.');
  }
  return event;
};

export const processWebhook = async (
  provider: string,
  rawBody: Buffer,
  headers: Record<string, string | string[] | undefined>,
): Promise<PaymentWebhookAck> => {
  const event = await verifyWebhook(provider, rawBody, headers);

  const sanitizedPayload = jsonValue(
    sanitizePaymentPayload({
      providerEventId: event.providerEventId,
      eventType: event.eventType,
      paymentReference: event.paymentReference,
      providerTransactionId: event.providerTransactionId,
      providerSessionId: event.providerSessionId,
      providerRefundId: event.providerRefundId,
      refundReference: event.refundReference,
      amount: event.amount,
      currency: event.currency,
      status: event.status,
      awaitingClient: event.awaitingClient ?? false,
      failureCode: event.failureCode ?? null,
      failureMessage: event.failureMessage ?? null,
      occurredAt: event.occurredAt ?? parseDateOrNull(event.occurredAt)?.toISOString() ?? null,
    }),
  ) as Prisma.InputJsonObject;

  let paymentId: string | null = null;
  if (event.paymentReference) {
    const payment = await prisma.payment.findUnique({
      where: { paymentReference: event.paymentReference },
      select: { id: true },
    });
    paymentId = payment?.id ?? null;
  }

  try {
    const created = await prisma.paymentWebhookEvent.create({
      data: {
        provider: provider.toUpperCase(),
        providerEventId: event.providerEventId,
        paymentId,
        eventType: event.eventType,
        sanitizedPayload,
        signatureVerified: true,
        processingStatus: 'RECEIVED',
      },
      select: { id: true },
    });
    return processWebhookEventById(created.id);
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      const existing = await prisma.paymentWebhookEvent.findUnique({
        where: {
          provider_providerEventId: {
            provider: provider.toUpperCase(),
            providerEventId: event.providerEventId,
          },
        },
      });
      if (existing) {
        return ackOf(existing.id, true, existing.processingStatus, existing.failureReason);
      }
    }
    throw err;
  }
};

export const processWebhookEvent = processWebhookEventById;

export const PaymentWebhookService = {
  verifyWebhook,
  processWebhook,
  processWebhookEvent,
  processWebhookEventById,
};
