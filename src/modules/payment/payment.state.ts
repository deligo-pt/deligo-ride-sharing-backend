import type { Payment, PaymentOperationType, PaymentStatus, Prisma } from '@prisma/client';
import type { TransactionClient } from '../../config/db';
import {
  PAYMENT_EVENT_BY_STATUS,
  PAYMENT_STATUS_PROGRESS,
  PAYMENT_STATUS_TRANSITIONS,
} from './payment.constant';
import { PaymentErrors } from './payment.errors';
import { publishPaymentDomainEvent } from './payment.events';
import { jsonValue, sanitizePaymentPayload } from './payment.util';

export const canTransitionPayment = (from: PaymentStatus, to: PaymentStatus): boolean =>
  from === to || (PAYMENT_STATUS_TRANSITIONS[from]?.includes(to) ?? false);

export const isStalePaymentTransition = (from: PaymentStatus, to: PaymentStatus): boolean =>
  !canTransitionPayment(from, to) &&
  (PAYMENT_STATUS_PROGRESS[to] ?? 0) < (PAYMENT_STATUS_PROGRESS[from] ?? 0);

export const isEquivalentPaidStatus = (left: PaymentStatus, right: PaymentStatus): boolean =>
  (left === 'CAPTURED' || left === 'SUCCEEDED') && (right === 'CAPTURED' || right === 'SUCCEEDED');

export const assertPaymentTransition = (from: PaymentStatus, to: PaymentStatus): void => {
  if (from === to) return;
  if (!canTransitionPayment(from, to)) throw PaymentErrors.invalidTransition(from, to);
};

export const lockPaymentRow = async (tx: TransactionClient, paymentId: string): Promise<void> => {
  await tx.$queryRaw`SELECT 1 AS locked FROM "payments" WHERE "id" = ${paymentId} FOR UPDATE`;
};

export interface PaymentHistoryInput {
  paymentId: string;
  paymentAttemptId?: string | null;
  previousStatus: PaymentStatus | null;
  newStatus: PaymentStatus;
  operationType: PaymentOperationType;
  actorId?: string | null;
  providerReference?: string | null;
  amount?: Prisma.Decimal | string | null;
  currency?: string | null;
  reasonCode?: string | null;
  metadata?: Record<string, unknown> | null;
  correlationId?: string | null;
}

export const recordPaymentHistory = async (
  tx: TransactionClient,
  input: PaymentHistoryInput,
): Promise<void> => {
  await tx.paymentStatusHistory.create({
    data: {
      paymentId: input.paymentId,
      paymentAttemptId: input.paymentAttemptId ?? null,
      previousStatus: input.previousStatus,
      newStatus: input.newStatus,
      operationType: input.operationType,
      actorId: input.actorId ?? null,
      providerReference: input.providerReference ?? null,
      amount: input.amount ?? null,
      currency: input.currency ?? null,
      reasonCode: input.reasonCode ?? null,
      metadata:
        input.metadata !== undefined && input.metadata !== null
          ? jsonValue(sanitizePaymentPayload(input.metadata))
          : undefined,
      correlationId: input.correlationId ?? null,
    },
  });
};

export interface ApplyTransitionOptions {
  operationType: PaymentOperationType;
  actorId?: string | null;
  actorType?: string | null;
  providerReference?: string | null;
  reasonCode?: string | null;
  metadata?: Record<string, unknown> | null;
  correlationId?: string | null;
  paymentAttemptId?: string | null;
  update?: Prisma.PaymentUncheckedUpdateInput;
  eventName?: string | null;
  publishEvent?: boolean;
  eventExtra?: Record<string, unknown>;
  recordSameStatusHistory?: boolean;
  amount?: Prisma.Decimal | string | null;
  currency?: string | null;
}

export const applyPaymentTransition = async (
  tx: TransactionClient,
  payment: Payment,
  newStatus: PaymentStatus,
  options: ApplyTransitionOptions,
): Promise<Payment> => {
  const statusChanged = payment.status !== newStatus;
  if (statusChanged) assertPaymentTransition(payment.status, newStatus);

  const data: Prisma.PaymentUncheckedUpdateInput = { ...(options.update ?? {}) };
  if (statusChanged) data.status = newStatus;

  let updated = payment;
  if (Object.keys(data).length > 0) {
    updated = await tx.payment.update({ where: { id: payment.id }, data });
  }

  if (statusChanged || options.recordSameStatusHistory) {
    await recordPaymentHistory(tx, {
      paymentId: payment.id,
      paymentAttemptId: options.paymentAttemptId ?? null,
      previousStatus: payment.status,
      newStatus,
      operationType: options.operationType,
      actorId: options.actorId ?? null,
      providerReference: options.providerReference ?? null,
      amount: options.amount ?? payment.amount,
      currency: options.currency ?? payment.currency,
      reasonCode: options.reasonCode ?? null,
      metadata: options.metadata ?? null,
      correlationId: options.correlationId ?? null,
    });
  }

  if (statusChanged && options.publishEvent !== false) {
    const eventName =
      options.eventName === undefined
        ? (PAYMENT_EVENT_BY_STATUS[newStatus] ?? null)
        : options.eventName;
    if (eventName) {
      await publishPaymentDomainEvent(tx, updated, eventName, {
        actorType: options.actorType ?? null,
        actorId: options.actorId ?? null,
        correlationId: options.correlationId ?? null,
        extra: {
          previousStatus: payment.status,
          ...(options.reasonCode ? { reasonCode: options.reasonCode } : {}),
          ...(options.eventExtra ?? {}),
        },
      });
    }
  }

  return updated;
};
