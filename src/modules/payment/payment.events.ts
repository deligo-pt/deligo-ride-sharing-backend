import type { Payment, PaymentRefund, Prisma } from '@prisma/client';
import { enqueueOutboxEvent } from '../../utils/outbox';
import type { TransactionClient } from '../../config/db';
import { amountToNumber, jsonValue, sanitizePaymentPayload } from './payment.util';

type PaymentEventSource = Pick<
  Payment,
  | 'id'
  | 'paymentReference'
  | 'rideId'
  | 'purpose'
  | 'walletTransactionReference'
  | 'customerId'
  | 'provider'
  | 'amount'
  | 'currency'
  | 'status'
  | 'paymentType'
  | 'method'
>;

export interface PaymentEventExtra {
  actorType?: string | null;
  actorId?: string | null;
  correlationId?: string | null;
  extra?: Record<string, unknown>;
}

export const publishPaymentDomainEvent = async (
  tx: TransactionClient,
  payment: PaymentEventSource,
  eventName: string,
  context: PaymentEventExtra = {},
): Promise<void> => {
  const payload = jsonValue(
    sanitizePaymentPayload({
      paymentId: payment.id,
      paymentReference: payment.paymentReference,
      rideId: payment.rideId,
      purpose: payment.purpose,
      walletTransactionReference: payment.walletTransactionReference,
      customerId: payment.customerId,
      provider: payment.provider,
      amount: amountToNumber(payment.amount),
      currency: payment.currency,
      status: payment.status,
      paymentType: payment.paymentType,
      method: payment.method,
      ...(context.extra ?? {}),
    }),
  ) as Prisma.InputJsonObject;

  await enqueueOutboxEvent(tx, {
    eventName,
    aggregateType: 'PAYMENT',
    aggregateId: payment.id,
    actorType: context.actorType ?? undefined,
    actorId: context.actorId ?? undefined,
    correlationId: context.correlationId ?? undefined,
    payload,
  });
};

export const publishRefundDomainEvent = async (
  tx: TransactionClient,
  payment: PaymentEventSource,
  refund: Pick<
    PaymentRefund,
    'id' | 'refundId' | 'providerRefundId' | 'amount' | 'currency' | 'status' | 'reasonCode'
  >,
  eventName: string,
  context: PaymentEventExtra = {},
): Promise<void> => {
  const payload = jsonValue(
    sanitizePaymentPayload({
      paymentId: payment.id,
      paymentReference: payment.paymentReference,
      rideId: payment.rideId,
      customerId: payment.customerId,
      provider: payment.provider,
      amount: amountToNumber(payment.amount),
      currency: payment.currency,
      status: payment.status,
      refundId: refund.id,
      part21RefundId: refund.refundId,
      providerRefundId: refund.providerRefundId,
      refundAmount: amountToNumber(refund.amount),
      refundCurrency: refund.currency,
      refundStatus: refund.status,
      reasonCode: refund.reasonCode,
      ...(context.extra ?? {}),
    }),
  ) as Prisma.InputJsonObject;

  await enqueueOutboxEvent(tx, {
    eventName,
    aggregateType: 'PAYMENT',
    aggregateId: payment.id,
    actorType: context.actorType ?? undefined,
    actorId: context.actorId ?? undefined,
    correlationId: context.correlationId ?? undefined,
    payload,
  });
};

export const publishPaymentEvents = async (
  tx: TransactionClient,
  payment: PaymentEventSource,
  events: ReadonlyArray<{ eventName: string; extra?: Record<string, unknown> }>,
  context: PaymentEventExtra = {},
): Promise<void> => {
  for (const event of events) {
    await publishPaymentDomainEvent(tx, payment, event.eventName, {
      ...context,
      extra: { ...(context.extra ?? {}), ...(event.extra ?? {}) },
    });
  }
};
