import {
  Prisma,
  type PaymentReconciliationStatus,
  type PaymentRefund,
  type PaymentStatus,
} from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { config } from '../../config';
import { roundMoney } from '../../utils/money';
import { PaymentErrors } from './payment.errors';
import { PAYMENT_EVENT_NAMES, PAYMENT_REFUND_STATUS_TRANSITIONS } from './payment.constant';
import { publishRefundDomainEvent } from './payment.events';
import {
  applyPaymentTransition,
  canTransitionPayment,
  isEquivalentPaidStatus,
  lockPaymentRow,
  recordPaymentHistory,
} from './payment.state';
import {
  deriveRefundStatus,
  isPaymentStatus,
  resolveAuthoritativeRideFare,
  safeMessage,
} from './payment.util';
import type { GatewayError, GatewayPaymentSnapshot } from './gateway/payment.gateway';
import { getPaymentGateway } from './gateway/payment.gateway.registry';

export const paymentFullInclude = {
  refunds: { orderBy: { createdAt: 'asc' as const } },
  attempts: { orderBy: { attemptNumber: 'asc' as const } },
  transactions: { orderBy: { createdAt: 'asc' as const } },
} satisfies Prisma.PaymentInclude;

export type PaymentWithRelations = Prisma.PaymentGetPayload<{
  include: typeof paymentFullInclude;
}>;

const TERMINAL_REFUND_STATUSES: readonly string[] = ['SUCCEEDED', 'FAILED', 'CANCELLED'];

const PAID_LIKE_STATUSES: readonly PaymentStatus[] = [
  'CAPTURED',
  'SUCCEEDED',
  'REFUND_PENDING',
  'PARTIALLY_REFUNDED',
  'REFUNDED',
  'DISPUTED',
];

const canTransitionRefund = (from: string, to: string): boolean =>
  from === to ||
  (PAYMENT_REFUND_STATUS_TRANSITIONS[
    from as keyof typeof PAYMENT_REFUND_STATUS_TRANSITIONS
  ]?.includes(to as never) ??
    false);

const isRefundStatus = (value: string): boolean =>
  ['PENDING', 'PROCESSING', 'SUCCEEDED', 'FAILED', 'CANCELLED'].includes(value);

export interface DiscrepancyRecordInput {
  paymentId: string;
  provider: string;
  providerReference?: string | null;
  internalStatus: PaymentStatus;
  providerStatus?: string | null;
  internalAmount: Prisma.Decimal | string;
  providerAmount?: Prisma.Decimal | string | null;
  currency: string;
  discrepancyType: string;
  resolutionNote?: string | null;
  status?: PaymentReconciliationStatus;
}

export const recordOpenDiscrepancy = async (
  tx: TransactionClient,
  input: DiscrepancyRecordInput,
): Promise<{ id: string; created: boolean }> => {
  const existing = await tx.paymentReconciliationRecord.findFirst({
    where: {
      paymentId: input.paymentId,
      discrepancyType: input.discrepancyType,
      reconciliationStatus: { in: ['DISCREPANCY', 'ESCALATED'] },
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true },
  });
  const providerAmount =
    input.providerAmount === null || input.providerAmount === undefined
      ? null
      : roundMoney(input.providerAmount);
  const internalAmount = roundMoney(input.internalAmount);
  if (existing) {
    await tx.paymentReconciliationRecord.update({
      where: { id: existing.id },
      data: {
        providerReference: input.providerReference ?? null,
        internalStatus: input.internalStatus,
        providerStatus: input.providerStatus ?? null,
        internalAmount,
        providerAmount,
        currency: input.currency,
        reconciliationStatus: input.status ?? 'DISCREPANCY',
        resolutionNote: input.resolutionNote ?? null,
      },
    });
    return { id: existing.id, created: false };
  }
  const created = await tx.paymentReconciliationRecord.create({
    data: {
      paymentId: input.paymentId,
      provider: input.provider,
      providerReference: input.providerReference ?? null,
      internalStatus: input.internalStatus,
      providerStatus: input.providerStatus ?? null,
      internalAmount,
      providerAmount,
      currency: input.currency,
      discrepancyType: input.discrepancyType,
      reconciliationStatus: input.status ?? 'DISCREPANCY',
      resolutionNote: input.resolutionNote ?? null,
    },
    select: { id: true },
  });
  return { id: created.id, created: true };
};

export const resolveOpenDiscrepancies = async (
  tx: TransactionClient,
  paymentId: string,
  resolutionNote: string,
  resolvedBy: string,
  now: Date,
): Promise<number> => {
  const result = await tx.paymentReconciliationRecord.updateMany({
    where: { paymentId, reconciliationStatus: { in: ['DISCREPANCY', 'ESCALATED'] } },
    data: {
      reconciliationStatus: 'RESOLVED',
      resolvedAt: now,
      resolutionNote,
      resolvedBy,
    },
  });
  return result.count;
};

const recordMatchedIfNeeded = async (
  tx: TransactionClient,
  payment: {
    id: string;
    provider: string;
    status: PaymentStatus;
    amount: Prisma.Decimal;
    currency: string;
    transactionRef: string | null;
  },
  providerStatus: string,
  providerAmount: Prisma.Decimal | null,
  now: Date,
): Promise<boolean> => {
  const latest = await tx.paymentReconciliationRecord.findFirst({
    where: { paymentId: payment.id },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: {
      reconciliationStatus: true,
      internalStatus: true,
      providerStatus: true,
      internalAmount: true,
      providerAmount: true,
      currency: true,
    },
  });
  if (latest && latest.reconciliationStatus === 'MATCHED') {
    const sameProviderAmount =
      (latest.providerAmount === null && providerAmount === null) ||
      (latest.providerAmount !== null &&
        providerAmount !== null &&
        roundMoney(latest.providerAmount).equals(roundMoney(providerAmount)));
    if (
      latest.internalStatus === payment.status &&
      (latest.providerStatus ?? '') === (providerStatus ?? '') &&
      roundMoney(latest.internalAmount).equals(roundMoney(payment.amount)) &&
      sameProviderAmount &&
      latest.currency === payment.currency
    ) {
      return false;
    }
  }
  await tx.paymentReconciliationRecord.create({
    data: {
      paymentId: payment.id,
      provider: payment.provider,
      providerReference: payment.transactionRef ?? null,
      internalStatus: payment.status,
      providerStatus,
      internalAmount: payment.amount,
      providerAmount,
      currency: payment.currency,
      discrepancyType: null,
      reconciliationStatus: 'MATCHED',
      createdAt: now,
    },
  });
  return true;
};

interface SnapshotApplyOptions {
  trigger: string;
  actorId?: string | null;
  correlationId?: string | null;
  now: Date;
  recordMatched: boolean;
}

interface SnapshotApplyOutcome {
  previousStatus: PaymentStatus;
  nextStatus: PaymentStatus;
  statusChanged: boolean;
  syncedRefunds: number;
  discrepancies: string[];
  newDiscrepancies: number;
  resolvedDiscrepancies: number;
  transactionRefUpdated: boolean;
}

const transitionKeepingRelations = async (
  tx: TransactionClient,
  payment: PaymentWithRelations,
  status: PaymentStatus,
  options: Parameters<typeof applyPaymentTransition>[3],
): Promise<PaymentWithRelations> => {
  const updated = await applyPaymentTransition(tx, payment, status, options);
  return { ...payment, ...updated };
};

const applySnapshotToLockedPayment = async (
  tx: TransactionClient,
  payment: PaymentWithRelations,
  providerSnapshot: GatewayPaymentSnapshot,
  options: SnapshotApplyOptions,
): Promise<SnapshotApplyOutcome> => {
  // A rejected card leaves the intent waiting for another one. That matches a Payment already
  // closed as FAILED or EXPIRED; only an explicit retry reopens it.
  const snapshot =
    providerSnapshot.status === 'REQUIRES_ACTION' &&
    (payment.status === 'FAILED' || payment.status === 'EXPIRED')
      ? { ...providerSnapshot, status: payment.status }
      : providerSnapshot;
  const originalStatus = payment.status;
  let currentPayment: PaymentWithRelations = payment;
  let statusChanged = false;
  let syncedRefunds = 0;
  let newDiscrepancies = 0;
  let resolvedDiscrepancies = 0;
  let transactionRefUpdated = false;
  const discrepancies: string[] = [];
  const now = options.now;
  const providerStatus = snapshot.providerStatus ?? snapshot.status;
  const snapshotStatusValid = isPaymentStatus(snapshot.status);
  if (!snapshotStatusValid) discrepancies.push('INVALID_PROVIDER_STATUS');

  let providerAmount: Prisma.Decimal | null = null;
  const rawProviderAmount = PAID_LIKE_STATUSES.includes(snapshot.status)
    ? (snapshot.capturedAmount ?? snapshot.amount ?? null)
    : snapshot.status === 'AUTHORIZED'
      ? (snapshot.authorizedAmount ?? snapshot.amount ?? null)
      : (snapshot.amount ?? null);
  if (
    rawProviderAmount !== null &&
    rawProviderAmount !== undefined &&
    String(rawProviderAmount).trim() !== ''
  ) {
    try {
      providerAmount = roundMoney(String(rawProviderAmount));
    } catch {
      discrepancies.push('INVALID_PROVIDER_AMOUNT');
    }
  }

  let amountMatches = true;
  if (providerAmount && !providerAmount.equals(roundMoney(currentPayment.amount))) {
    let allowCaptureRecovery = false;
    if (currentPayment.rideId && (snapshot.status === 'CAPTURED' || snapshot.status === 'SUCCEEDED')) {
      try {
        const authoritative = await resolveAuthoritativeRideFare(tx, currentPayment.rideId);
        allowCaptureRecovery = authoritative.amount.equals(providerAmount);
      } catch {
        allowCaptureRecovery = false;
      }
    }
    if (!allowCaptureRecovery) {
      amountMatches = false;
      discrepancies.push('AMOUNT_MISMATCH');
    }
  }

  if (
    snapshot.currency &&
    snapshot.currency.toUpperCase() !== currentPayment.currency.toUpperCase()
  ) {
    discrepancies.push('CURRENCY_MISMATCH');
  }

  if (
    snapshot.providerTransactionId &&
    currentPayment.transactionRef &&
    snapshot.providerTransactionId !== currentPayment.transactionRef
  ) {
    discrepancies.push('REFERENCE_MISMATCH');
  }

  if (Array.isArray(snapshot.transactions)) {
    const successfulChargeRefs = new Set(
      snapshot.transactions
        .filter((entry) => entry.status === 'CAPTURED' || entry.status === 'SUCCEEDED')
        .map((entry) => entry.providerReference)
        .filter((ref): ref is string => typeof ref === 'string' && ref.length > 0),
    );
    if (successfulChargeRefs.size > 1) discrepancies.push('DUPLICATE_CHARGE');
  }

  if (snapshot.refunds !== undefined) {
    const matchedInternalIds = new Set<string>();
    const seenProviderRefundIds = new Set<string>();
    for (const providerRefund of snapshot.refunds) {
      let refundAmount: Prisma.Decimal;
      try {
        refundAmount = roundMoney(String(providerRefund.amount));
      } catch {
        discrepancies.push('REFUND_AMOUNT_MISMATCH');
        continue;
      }
      let internalRefund: PaymentRefund | null = null;
      if (providerRefund.providerRefundId) {
        internalRefund = await tx.paymentRefund.findUnique({
          where: {
            provider_providerRefundId: {
              provider: currentPayment.provider,
              providerRefundId: providerRefund.providerRefundId,
            },
          },
        });
        if (internalRefund && internalRefund.paymentId !== currentPayment.id) {
          internalRefund = null;
        }
      }
      if (!internalRefund) {
        internalRefund = await tx.paymentRefund.findFirst({
          where: {
            paymentId: currentPayment.id,
            providerRefundId: null,
            status: { in: ['PENDING', 'PROCESSING'] },
            amount: refundAmount,
            currency: (providerRefund.currency || currentPayment.currency).toUpperCase(),
          },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        });
      }
      if (!internalRefund) {
        discrepancies.push('UNKNOWN_PROVIDER_REFUND');
        continue;
      }
      matchedInternalIds.add(internalRefund.id);
      if (providerRefund.providerRefundId)
        seenProviderRefundIds.add(providerRefund.providerRefundId);

      if (!roundMoney(internalRefund.amount).equals(refundAmount)) {
        discrepancies.push('REFUND_AMOUNT_MISMATCH');
        continue;
      }
      if (
        providerRefund.currency &&
        providerRefund.currency.toUpperCase() !== internalRefund.currency.toUpperCase()
      ) {
        discrepancies.push('REFUND_CURRENCY_MISMATCH');
        continue;
      }
      if (!isRefundStatus(providerRefund.status)) {
        discrepancies.push('INVALID_PROVIDER_REFUND_STATUS');
        continue;
      }

      if (internalRefund.status !== providerRefund.status) {
        if (canTransitionRefund(internalRefund.status, providerRefund.status)) {
          const targetStatus = providerRefund.status;
          const terminal = TERMINAL_REFUND_STATUSES.includes(targetStatus);
          const updatedRefund = await tx.paymentRefund.update({
            where: { id: internalRefund.id },
            data: {
              status: targetStatus,
              providerRefundId:
                internalRefund.providerRefundId ?? providerRefund.providerRefundId ?? null,
              completedAt: terminal ? now : internalRefund.completedAt,
              failureCode:
                targetStatus === 'FAILED'
                  ? 'PROVIDER_FAILED'
                  : targetStatus === 'SUCCEEDED'
                    ? null
                    : internalRefund.failureCode,
              failureMessage:
                targetStatus === 'FAILED'
                  ? 'Provider reported refund failure'
                  : targetStatus === 'SUCCEEDED'
                    ? null
                    : internalRefund.failureMessage,
              updatedAt: now,
            },
          });
          syncedRefunds += 1;
          const refundsAll = await tx.paymentRefund.findMany({
            where: { paymentId: currentPayment.id },
            select: { amount: true, status: true },
          });
          const derived = deriveRefundStatus(currentPayment, refundsAll);
          if (derived !== currentPayment.status) {
            if (canTransitionPayment(currentPayment.status, derived)) {
              currentPayment = await transitionKeepingRelations(tx, currentPayment, derived, {
                operationType: 'REFUND',
                actorId: options.actorId ?? null,
                correlationId: options.correlationId ?? null,
                providerReference: updatedRefund.providerRefundId,
                amount: updatedRefund.amount,
                currency: updatedRefund.currency,
                reasonCode: `REFUND_${targetStatus}`,
                metadata: {
                  refundId: updatedRefund.id,
                  providerRefundId: updatedRefund.providerRefundId,
                  trigger: options.trigger,
                },
                publishEvent: false,
              });
            } else {
              discrepancies.push('REFUND_PAYMENT_STATUS_MISMATCH');
            }
          } else {
            await recordPaymentHistory(tx, {
              paymentId: currentPayment.id,
              previousStatus: currentPayment.status,
              newStatus: currentPayment.status,
              operationType: 'REFUND',
              actorId: options.actorId ?? null,
              providerReference: updatedRefund.providerRefundId,
              amount: updatedRefund.amount,
              currency: updatedRefund.currency,
              reasonCode: `REFUND_${targetStatus}`,
              metadata: {
                refundId: updatedRefund.id,
                providerRefundId: updatedRefund.providerRefundId,
                trigger: options.trigger,
              },
              correlationId: options.correlationId ?? null,
            });
          }
          if (targetStatus === 'SUCCEEDED' || targetStatus === 'FAILED') {
            await publishRefundDomainEvent(
              tx,
              currentPayment,
              updatedRefund,
              targetStatus === 'SUCCEEDED'
                ? PAYMENT_EVENT_NAMES.REFUND_SUCCEEDED
                : PAYMENT_EVENT_NAMES.REFUND_FAILED,
              {
                actorId: options.actorId ?? null,
                correlationId: options.correlationId ?? null,
                extra: { trigger: options.trigger },
              },
            );
          }
        } else {
          discrepancies.push('REFUND_STATUS_MISMATCH');
        }
      } else if (!internalRefund.providerRefundId && providerRefund.providerRefundId) {
        await tx.paymentRefund.update({
          where: { id: internalRefund.id },
          data: { providerRefundId: providerRefund.providerRefundId, updatedAt: now },
        });
      }
    }

    const activeRefunds = await tx.paymentRefund.findMany({
      where: { paymentId: currentPayment.id, status: { in: ['PENDING', 'PROCESSING'] } },
      select: { id: true, providerRefundId: true },
    });
    for (const activeRefund of activeRefunds) {
      if (matchedInternalIds.has(activeRefund.id)) continue;
      if (activeRefund.providerRefundId && seenProviderRefundIds.has(activeRefund.providerRefundId))
        continue;
      discrepancies.push('REFUND_MISSING_AT_PROVIDER');
    }
  }

  const paymentBlocking = discrepancies.some((type) =>
    [
      'INVALID_PROVIDER_STATUS',
      'INVALID_PROVIDER_AMOUNT',
      'AMOUNT_MISMATCH',
      'CURRENCY_MISMATCH',
      'REFERENCE_MISMATCH',
      'DUPLICATE_CHARGE',
    ].includes(type),
  );

  const update: Prisma.PaymentUncheckedUpdateInput = {};
  if (!currentPayment.transactionRef && snapshot.providerTransactionId) {
    update.transactionRef = snapshot.providerTransactionId;
    transactionRefUpdated = true;
  }
  if (snapshot.status === 'REQUIRES_ACTION' && snapshot.lastFailure) {
    update.failureCode = snapshot.lastFailure.code;
    update.failureMessage = safeMessage(snapshot.lastFailure.message);
  }
  if (!currentPayment.providerSessionId && snapshot.providerSessionId) {
    update.providerSessionId = snapshot.providerSessionId;
  }
  if (!currentPayment.providerIntentId && snapshot.providerIntentId) {
    update.providerIntentId = snapshot.providerIntentId;
  }
  if (
    providerAmount &&
    amountMatches &&
    (snapshot.status === 'CAPTURED' || snapshot.status === 'SUCCEEDED') &&
    !roundMoney(currentPayment.amount).equals(providerAmount)
  ) {
    update.amount = providerAmount;
  }

  if (snapshotStatusValid && !paymentBlocking) {
    const equivalentPaid = isEquivalentPaidStatus(currentPayment.status, snapshot.status);
    if (snapshot.status === currentPayment.status || equivalentPaid) {
      if (Object.keys(update).length > 0) {
        currentPayment = {
          ...currentPayment,
          ...(await tx.payment.update({ where: { id: currentPayment.id }, data: update })),
        };
      }
    } else if (canTransitionPayment(currentPayment.status, snapshot.status)) {
      if (snapshot.status === 'AUTHORIZED') {
        update.authorizedAt = currentPayment.authorizedAt ?? now;
        update.authorizationExpiresAt =
          currentPayment.authorizationExpiresAt ??
          new Date(now.getTime() + config.payment.authorizationTtlMinutes * 60_000);
        update.failureCode = null;
        update.failureMessage = null;
      }
      if (snapshot.status === 'CAPTURED' || snapshot.status === 'SUCCEEDED') {
        update.paidAt = currentPayment.paidAt ?? now;
        if (snapshot.status === 'CAPTURED') update.capturedAt = currentPayment.capturedAt ?? now;
        update.failureCode = null;
        update.failureMessage = null;
      }
      if (snapshot.status === 'CANCELLED') {
        update.failureCode = null;
        update.failureMessage = null;
      }
      const previousStatus = currentPayment.status;
      currentPayment = await transitionKeepingRelations(tx, currentPayment, snapshot.status, {
        operationType: 'RECONCILE',
        actorId: options.actorId ?? null,
        correlationId: options.correlationId ?? null,
        providerReference: snapshot.providerTransactionId ?? currentPayment.transactionRef,
        reasonCode: 'RECONCILIATION_SYNC',
        metadata: { trigger: options.trigger, providerStatus },
        update,
        eventName: snapshot.status === 'EXPIRED' ? PAYMENT_EVENT_NAMES.FAILED : undefined,
        eventExtra:
          snapshot.status === 'EXPIRED'
            ? { status: 'EXPIRED', previousStatus, reasonCode: 'PROVIDER_EXPIRED' }
            : undefined,
      });
      statusChanged = true;

      const latestAttempt = await tx.paymentAttempt.findFirst({
        where: { paymentId: currentPayment.id },
        orderBy: { attemptNumber: 'desc' },
      });
      if (
        latestAttempt &&
        latestAttempt.status !== snapshot.status &&
        ['PENDING', 'INITIATED', 'REQUIRES_ACTION', 'PROCESSING', 'AUTHORIZED'].includes(
          latestAttempt.status,
        )
      ) {
        const terminal = !['PENDING', 'INITIATED', 'REQUIRES_ACTION', 'PROCESSING'].includes(
          snapshot.status,
        );
        await tx.paymentAttempt.update({
          where: { id: latestAttempt.id },
          data: {
            status: snapshot.status,
            completedAt: terminal ? now : latestAttempt.completedAt,
            providerTransactionId:
              latestAttempt.providerTransactionId ?? snapshot.providerTransactionId ?? null,
            providerSessionId:
              latestAttempt.providerSessionId ?? snapshot.providerSessionId ?? null,
          },
        });
      }
    } else {
      discrepancies.push('STATUS_MISMATCH');
    }
  } else if (Object.keys(update).length > 0) {
    currentPayment = {
      ...currentPayment,
      ...(await tx.payment.update({ where: { id: currentPayment.id }, data: update })),
    };
  }

  const uniqueDiscrepancies = [...new Set(discrepancies)];
  if (uniqueDiscrepancies.length > 0) {
    for (const discrepancyType of uniqueDiscrepancies) {
      const recorded = await recordOpenDiscrepancy(tx, {
        paymentId: currentPayment.id,
        provider: currentPayment.provider,
        providerReference: snapshot.providerTransactionId ?? currentPayment.transactionRef,
        internalStatus: currentPayment.status,
        providerStatus,
        internalAmount: currentPayment.amount,
        providerAmount,
        currency: currentPayment.currency,
        discrepancyType,
        resolutionNote: `Detected during ${options.trigger.toLowerCase()} reconciliation.`,
      });
      if (recorded.created) newDiscrepancies += 1;
    }
    if (newDiscrepancies > 0 || statusChanged) {
      await recordPaymentHistory(tx, {
        paymentId: currentPayment.id,
        previousStatus: originalStatus,
        newStatus: currentPayment.status,
        operationType: 'RECONCILE',
        actorId: options.actorId ?? null,
        correlationId: options.correlationId ?? null,
        providerReference: snapshot.providerTransactionId ?? currentPayment.transactionRef,
        amount: currentPayment.amount,
        currency: currentPayment.currency,
        reasonCode: uniqueDiscrepancies[0],
        metadata: { trigger: options.trigger, providerStatus, discrepancies: uniqueDiscrepancies },
      });
    }
  } else {
    resolvedDiscrepancies = await resolveOpenDiscrepancies(
      tx,
      currentPayment.id,
      'Provider and internal records matched during reconciliation.',
      options.actorId ?? 'SYSTEM',
      now,
    );
    if (options.recordMatched) {
      await recordMatchedIfNeeded(tx, currentPayment, providerStatus, providerAmount, now);
    }
    if (resolvedDiscrepancies > 0 && !statusChanged) {
      await recordPaymentHistory(tx, {
        paymentId: currentPayment.id,
        previousStatus: originalStatus,
        newStatus: currentPayment.status,
        operationType: 'RECONCILE',
        actorId: options.actorId ?? null,
        correlationId: options.correlationId ?? null,
        providerReference: snapshot.providerTransactionId ?? currentPayment.transactionRef,
        amount: currentPayment.amount,
        currency: currentPayment.currency,
        reasonCode: 'DISCREPANCIES_RESOLVED',
        metadata: { trigger: options.trigger, resolved: resolvedDiscrepancies },
      });
    }
  }

  return {
    previousStatus: originalStatus,
    nextStatus: currentPayment.status,
    statusChanged,
    syncedRefunds,
    discrepancies: uniqueDiscrepancies,
    newDiscrepancies,
    resolvedDiscrepancies,
    transactionRefUpdated,
  };
};

export interface ReconcilePaymentOptions {
  operation?: 'retrieve' | 'reconcile';
  trigger?: string;
  actorId?: string | null;
  correlationId?: string | null;
  recordMatched?: boolean;
  now?: Date;
}

export interface ReconcilePaymentOutcome {
  paymentId: string;
  ok: boolean;
  capabilityUnsupported: boolean;
  gatewayError?: GatewayError;
  previousStatus: PaymentStatus;
  nextStatus: PaymentStatus;
  statusChanged: boolean;
  syncedRefunds: number;
  discrepancies: string[];
  newDiscrepancies: number;
  resolvedDiscrepancies: number;
  transactionRefUpdated: boolean;
}

const emptyOutcome = (
  paymentId: string,
  status: PaymentStatus,
  ok: boolean,
  capabilityUnsupported: boolean,
  gatewayError?: GatewayError,
): ReconcilePaymentOutcome => ({
  paymentId,
  ok,
  capabilityUnsupported,
  gatewayError,
  previousStatus: status,
  nextStatus: status,
  statusChanged: false,
  syncedRefunds: 0,
  discrepancies: [],
  newDiscrepancies: 0,
  resolvedDiscrepancies: 0,
  transactionRefUpdated: false,
});

export const reconcilePayment = async (
  paymentId: string,
  options: ReconcilePaymentOptions = {},
): Promise<ReconcilePaymentOutcome> => {
  const payment = await prisma.payment.findUnique({
    where: { id: paymentId },
    select: {
      id: true,
      provider: true,
      paymentReference: true,
      transactionRef: true,
      providerSessionId: true,
      status: true,
    },
  });
  if (!payment) throw PaymentErrors.paymentNotFound();

  const gateway = getPaymentGateway(payment.provider);
  const operation = options.operation ?? 'reconcile';
  const supported =
    operation === 'retrieve'
      ? gateway.capabilities.retrievePayment
      : gateway.capabilities.reconcilePayment;
  if (!supported) {
    return emptyOutcome(paymentId, payment.status, false, true);
  }

  const request = {
    paymentReference: payment.paymentReference,
    providerTransactionId: payment.transactionRef,
    providerSessionId: payment.providerSessionId,
  };
  const result =
    operation === 'retrieve'
      ? await gateway.retrievePayment(request)
      : await gateway.reconcilePayment(request);
  if (!result.ok) {
    return emptyOutcome(paymentId, payment.status, false, false, result.error);
  }

  const applied = await prisma.$transaction(async (tx) => {
    await lockPaymentRow(tx, paymentId);
    const locked = await tx.payment.findUniqueOrThrow({
      where: { id: paymentId },
      include: paymentFullInclude,
    });
    return applySnapshotToLockedPayment(tx, locked, result.data, {
      trigger: options.trigger ?? operation.toUpperCase(),
      actorId: options.actorId ?? null,
      correlationId: options.correlationId ?? null,
      now: options.now ?? new Date(),
      recordMatched: options.recordMatched ?? true,
    });
  });

  return {
    paymentId,
    ok: true,
    capabilityUnsupported: false,
    ...applied,
  };
};

export const PaymentReconciliationService = {
  reconcilePayment,
  recordOpenDiscrepancy,
  resolveOpenDiscrepancies,
  paymentFullInclude,
};
