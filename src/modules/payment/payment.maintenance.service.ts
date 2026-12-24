import prisma from '../../config/db';
import { config } from '../../config';
import { PAYMENT_EVENT_NAMES } from './payment.constant';
import { applyPaymentTransition, lockPaymentRow } from './payment.state';
import { closeClientIntent } from './client-intent';
import { recordOpenDiscrepancy, reconcilePayment } from './reconciliation.service';
import { processWebhookEventById } from './webhook.service';
import { dispatchStoredRefund } from './refund.service';
import { retryFailedAttempt } from './payment.service';
import { getPaymentGateway } from './gateway/payment.gateway.registry';
import { PaymentMetrics, logPayment } from './payment.observability';
import type { PaymentActor } from './payment.interface';

export interface PaymentMaintenanceResult {
  stuckPaymentsChecked: number;
  paymentsRecovered: number;
  stuckDiscrepanciesCreated: number;
  retriesAttempted: number;
  refundsDispatched: number;
  refundsChecked: number;
  refundsSynced: number;
  refundDiscrepanciesCreated: number;
  webhooksRecovered: number;
  webhooksFailed: number;
  reconciliationChecked: number;
  reconciliationSynced: number;
  discrepanciesResolved: number;
  discrepanciesCreated: number;
  sessionsExpired: number;
  workerErrors: number;
}

const emptyResult = (): PaymentMaintenanceResult => ({
  stuckPaymentsChecked: 0,
  paymentsRecovered: 0,
  stuckDiscrepanciesCreated: 0,
  retriesAttempted: 0,
  refundsDispatched: 0,
  refundsChecked: 0,
  refundsSynced: 0,
  refundDiscrepanciesCreated: 0,
  webhooksRecovered: 0,
  webhooksFailed: 0,
  reconciliationChecked: 0,
  reconciliationSynced: 0,
  discrepanciesResolved: 0,
  discrepanciesCreated: 0,
  sessionsExpired: 0,
  workerErrors: 0,
});

const systemActor = (): PaymentActor => ({
  userId: null,
  role: 'SYSTEM',
  correlationId: null,
});

const recordStuckDiscrepancy = async (
  paymentId: string,
  discrepancyType: string,
  resolutionNote: string,
  providerStatus?: string | null,
): Promise<boolean> => {
  return prisma.$transaction(async (tx) => {
    await lockPaymentRow(tx, paymentId);
    const payment = await tx.payment.findUnique({ where: { id: paymentId } });
    if (!payment) return false;
    const recorded = await recordOpenDiscrepancy(tx, {
      paymentId: payment.id,
      provider: payment.provider,
      providerReference: payment.transactionRef,
      internalStatus: payment.status,
      providerStatus: providerStatus ?? null,
      internalAmount: payment.amount,
      providerAmount: null,
      currency: payment.currency,
      discrepancyType,
      resolutionNote,
    });
    return recorded.created;
  });
};

const recoverStuckPayments = async (
  now: Date,
  limit: number,
  result: PaymentMaintenanceResult,
): Promise<void> => {
  const threshold = new Date(now.getTime() - config.payment.stuckThresholdMinutes * 60_000);
  const stuck = await prisma.payment.findMany({
    where: { status: { in: ['INITIATED', 'PROCESSING'] }, updatedAt: { lte: threshold } },
    orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
    take: limit,
    select: { id: true, status: true },
  });
  for (const payment of stuck) {
    result.stuckPaymentsChecked += 1;
    const outcome = await reconcilePayment(payment.id, {
      operation: 'reconcile',
      trigger: 'RECOVERY',
      recordMatched: false,
      now,
    });
    if (outcome.capabilityUnsupported) continue;
    if (outcome.statusChanged) result.paymentsRecovered += 1;
    result.discrepanciesCreated += outcome.newDiscrepancies;
    result.discrepanciesResolved += outcome.resolvedDiscrepancies;
    if (!outcome.ok || ['INITIATED', 'PROCESSING'].includes(outcome.nextStatus)) {
      const providerStatus = outcome.ok
        ? outcome.nextStatus
        : (outcome.gatewayError?.code ?? 'PROVIDER_UNAVAILABLE');
      const created = await recordStuckDiscrepancy(
        payment.id,
        'STUCK_PAYMENT',
        `Payment remained in ${outcome.nextStatus} beyond ${config.payment.stuckThresholdMinutes} minutes.`,
        providerStatus,
      );
      if (created) {
        result.stuckDiscrepanciesCreated += 1;
        result.discrepanciesCreated += 1;
      }
    }
  }
};

const retryEligibleAttempts = async (
  now: Date,
  limit: number,
  result: PaymentMaintenanceResult,
): Promise<void> => {
  if (config.payment.maxRetries <= 0) return;
  const attempts = await prisma.paymentAttempt.findMany({
    where: {
      status: 'FAILED',
      failureRetryable: true,
      retryCount: { lt: config.payment.maxRetries },
      nextRetryAt: { lte: now },
      payment: { status: { in: ['FAILED', 'EXPIRED', 'AUTHORIZED', 'PROCESSING'] } },
    },
    orderBy: [{ nextRetryAt: 'asc' }, { id: 'asc' }],
    take: limit,
    select: { id: true, paymentId: true },
  });
  for (const attempt of attempts) {
    const retried = await retryFailedAttempt(attempt.id, systemActor(), { now });
    if (retried) result.retriesAttempted += 1;
  }
};

/**
 * A refund is reserved (PENDING) in one transaction and sent to the provider right after it. If the
 * process stops in between, nothing else would ever send it. The stored idempotency key makes the
 * repeat safe even if the first call did reach the provider.
 */
const REFUND_DISPATCH_GRACE_MINUTES = 5;

const dispatchUnsentRefunds = async (
  now: Date,
  limit: number,
  result: PaymentMaintenanceResult,
): Promise<void> => {
  const threshold = new Date(now.getTime() - REFUND_DISPATCH_GRACE_MINUTES * 60_000);
  const unsent = await prisma.paymentRefund.findMany({
    where: { status: 'PENDING', providerRefundId: null, updatedAt: { lte: threshold } },
    orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
    take: limit,
    select: { id: true },
  });
  for (const refund of unsent) {
    const sent = await dispatchStoredRefund(refund.id, { actor: systemActor() });
    if (sent) result.refundsDispatched += 1;
  }
};

const recoverRefunds = async (
  now: Date,
  limit: number,
  result: PaymentMaintenanceResult,
): Promise<void> => {
  const threshold = new Date(now.getTime() - config.payment.refundStuckThresholdMinutes * 60_000);
  const refunds = await prisma.paymentRefund.findMany({
    where: {
      status: { in: ['PENDING', 'PROCESSING'] },
      updatedAt: { lte: threshold },
    },
    orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
    take: limit,
    select: { id: true, paymentId: true, status: true },
  });
  const checkedPayments = new Set<string>();
  for (const refund of refunds) {
    result.refundsChecked += 1;
    if (!checkedPayments.has(refund.paymentId)) {
      checkedPayments.add(refund.paymentId);
      const outcome = await reconcilePayment(refund.paymentId, {
        operation: 'reconcile',
        trigger: 'REFUND_RECOVERY',
        recordMatched: false,
        now,
      });
      if (outcome.capabilityUnsupported) continue;
      result.refundsSynced += outcome.syncedRefunds;
      result.discrepanciesCreated += outcome.newDiscrepancies;
      result.discrepanciesResolved += outcome.resolvedDiscrepancies;
      if (outcome.statusChanged) result.paymentsRecovered += 1;
    }
    const fresh = await prisma.paymentRefund.findUnique({
      where: { id: refund.id },
      select: { status: true },
    });
    if (fresh && ['PENDING', 'PROCESSING'].includes(fresh.status)) {
      const created = await recordStuckDiscrepancy(
        refund.paymentId,
        'STUCK_REFUND',
        `Refund ${refund.id} remained in ${fresh.status} beyond ${config.payment.refundStuckThresholdMinutes} minutes.`,
        fresh.status,
      );
      if (created) {
        result.refundDiscrepanciesCreated += 1;
        result.discrepanciesCreated += 1;
      }
    }
  }
};

const recoverFailedWebhooks = async (
  now: Date,
  limit: number,
  result: PaymentMaintenanceResult,
): Promise<void> => {
  const events = await prisma.paymentWebhookEvent.findMany({
    where: {
      processingStatus: 'FAILED',
      signatureVerified: true,
      attempts: { lt: config.payment.maxRetries },
      nextAttemptAt: { lte: now },
    },
    orderBy: [{ nextAttemptAt: 'asc' }, { id: 'asc' }],
    take: limit,
    select: { id: true, attempts: true },
  });
  for (const event of events) {
    const claimed = await prisma.paymentWebhookEvent.updateMany({
      where: {
        id: event.id,
        processingStatus: 'FAILED',
        attempts: event.attempts,
        nextAttemptAt: { lte: now },
      },
      data: { nextAttemptAt: new Date(now.getTime() + 30_000) },
    });
    if (claimed.count === 0) continue;
    const ack = await processWebhookEventById(event.id);
    if (ack.processingStatus === 'PROCESSED') result.webhooksRecovered += 1;
    else if (ack.processingStatus === 'FAILED') result.webhooksFailed += 1;
  }
};

const reconcileEligiblePayments = async (
  now: Date,
  limit: number,
  result: PaymentMaintenanceResult,
): Promise<void> => {
  const payments = await prisma.payment.findMany({
    where: { attempts: { some: {} } },
    orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
    take: limit,
    select: { id: true },
  });
  for (const payment of payments) {
    result.reconciliationChecked += 1;
    const outcome = await reconcilePayment(payment.id, {
      operation: 'reconcile',
      trigger: 'MAINTENANCE',
      recordMatched: true,
      now,
    });
    if (outcome.capabilityUnsupported) continue;
    if (outcome.statusChanged) {
      result.reconciliationSynced += 1;
      result.paymentsRecovered += 1;
    }
    result.refundsSynced += outcome.syncedRefunds;
    result.discrepanciesResolved += outcome.resolvedDiscrepancies;
    result.discrepanciesCreated += outcome.newDiscrepancies;
  }
};

const expirePaymentSession = async (
  paymentId: string,
  now: Date,
  reasonCode: string,
): Promise<boolean> => {
  if (!(await closeClientIntent(paymentId))) return false;
  return prisma.$transaction(async (tx) => {
    await lockPaymentRow(tx, paymentId);
    const payment = await tx.payment.findUnique({ where: { id: paymentId } });
    if (!payment || payment.status !== 'REQUIRES_ACTION') return false;
    const latestAttempt = await tx.paymentAttempt.findFirst({
      where: { paymentId },
      orderBy: { attemptNumber: 'desc' },
    });
    if (latestAttempt) {
      await tx.paymentAttempt.update({
        where: { id: latestAttempt.id },
        data: { status: 'EXPIRED', completedAt: now },
      });
    }
    await applyPaymentTransition(tx, payment, 'EXPIRED', {
      operationType: 'SESSION',
      actorType: 'SYSTEM',
      reasonCode,
      metadata: {
        attemptId: latestAttempt?.id ?? null,
        expiresAt: latestAttempt?.expiresAt?.toISOString() ?? null,
      },
      paymentAttemptId: latestAttempt?.id ?? null,
      eventName: PAYMENT_EVENT_NAMES.FAILED,
      eventExtra: { status: 'EXPIRED', reasonCode },
    });
    return true;
  });
};

const expirePaymentSessions = async (
  now: Date,
  limit: number,
  result: PaymentMaintenanceResult,
): Promise<void> => {
  const payments = await prisma.payment.findMany({
    where: {
      status: 'REQUIRES_ACTION',
      attempts: {
        some: { status: 'REQUIRES_ACTION', expiresAt: { lte: now } },
      },
    },
    orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
    take: limit,
    select: { id: true },
  });
  for (const payment of payments) {
    const gateway = getPaymentGateway(
      (
        await prisma.payment.findUnique({
          where: { id: payment.id },
          select: { provider: true },
        })
      )?.provider,
    );
    if (!gateway.capabilities.retrievePayment) continue;
    const outcome = await reconcilePayment(payment.id, {
      operation: 'retrieve',
      trigger: 'SESSION_EXPIRATION',
      recordMatched: false,
      now,
    });
    if (!outcome.ok) continue;
    if (outcome.nextStatus === 'EXPIRED' && outcome.statusChanged) {
      result.sessionsExpired += 1;
      result.paymentsRecovered += 1;
      continue;
    }
    if (outcome.nextStatus === 'REQUIRES_ACTION') {
      const expired = await expirePaymentSession(payment.id, now, 'SESSION_EXPIRED');
      if (expired) result.sessionsExpired += 1;
    } else if (outcome.statusChanged) {
      result.paymentsRecovered += 1;
    }
  }
};

export const runPaymentMaintenance = async (
  options: { now?: Date; limit?: number } = {},
): Promise<PaymentMaintenanceResult> => {
  const now = options.now ?? new Date();
  const limit = Math.max(1, options.limit ?? config.payment.reconciliationBatchSize);
  const result = emptyResult();

  const steps: Array<{ name: string; run: () => Promise<void> }> = [
    { name: 'stuck-payments', run: () => recoverStuckPayments(now, limit, result) },
    { name: 'retry-attempts', run: () => retryEligibleAttempts(now, limit, result) },
    { name: 'refund-dispatch', run: () => dispatchUnsentRefunds(now, limit, result) },
    { name: 'refund-recovery', run: () => recoverRefunds(now, limit, result) },
    { name: 'webhook-recovery', run: () => recoverFailedWebhooks(now, limit, result) },
    { name: 'reconciliation', run: () => reconcileEligiblePayments(now, limit, result) },
    { name: 'session-expiration', run: () => expirePaymentSessions(now, limit, result) },
  ];

  for (const step of steps) {
    try {
      await step.run();
    } catch (err) {
      result.workerErrors += 1;
      PaymentMetrics.increment('backgroundJobFailures');
      logPayment('error', {
        operation: `maintenance:${step.name}`,
        code: 'PAYMENT_MAINTENANCE_ERROR',
        metadata: { message: (err instanceof Error ? err.message : String(err)).slice(0, 200) },
      });
    }
  }
  return result;
};

export const PaymentMaintenanceService = {
  runPaymentMaintenance,
};
