import { createHash } from 'node:crypto';
import type {
  CancellationFee,
  Prisma,
  Refund,
  RefundStatus,
  RideCancellation,
} from '@prisma/client';
import type { TransactionClient } from '../../config/db';
import { enqueueOutboxEvent } from '../../utils/outbox';
import { toFixedMoney } from '../../utils/money';
import type { FinanceActor } from '../earning/earning.state';
import {
  CANCELLATION_EVENTS,
  REFUND_EVENTS,
  REFUND_TRANSITIONS,
} from './cancellation-refund.constant';
import { CancellationRefundErrors } from './cancellation-refund.errors';

/** Serialises everything that decides about one Ride's refunds and fee (§23.3). */
export const lockRideRefunds = async (tx: TransactionClient, rideId: string): Promise<void> => {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`ride-refunds:${rideId}`}))`;
};

/** A short, stable reference for one caller's Idempotency-Key. */
export const requestReferenceOf = (origin: string, ...parts: string[]): string =>
  `${origin}:${createHash('sha256').update(parts.join('\n')).digest('hex').slice(0, 32)}`;

export const recordCancellationHistory = async (
  tx: TransactionClient,
  entry: {
    rideId: string;
    cancellationId?: string | null;
    action: string;
    previousStatus?: string | null;
    newStatus?: string | null;
    actor: FinanceActor;
    reason?: string | null;
    metadata?: Prisma.InputJsonObject;
    idempotencyKey?: string;
  },
): Promise<boolean> => {
  const { actor, ...rest } = entry;
  const { count } = await tx.cancellationHistory.createMany({
    data: [{ ...rest, actorId: actor.userId, actorRole: actor.role }],
    skipDuplicates: entry.idempotencyKey !== undefined,
  });
  return count > 0;
};

export const publishCancellationRecorded = (
  tx: TransactionClient,
  ride: { id: string; rideReference: string; customerId: string; driverProfileId: string | null },
  cancellation: RideCancellation,
  fee: CancellationFee | null,
  correlationId?: string | null,
): Promise<void> =>
  enqueueOutboxEvent(tx, {
    eventName: CANCELLATION_EVENTS.RECORDED,
    aggregateType: 'RIDE_CANCELLATION',
    aggregateId: cancellation.id,
    actorType: cancellation.initiatedByRole,
    actorId: cancellation.initiatedByUserId,
    correlationId: correlationId ?? undefined,
    payload: {
      cancellationId: cancellation.id,
      rideId: ride.id,
      rideReference: ride.rideReference,
      customerId: ride.customerId,
      driverId: ride.driverProfileId,
      cancellationSource: cancellation.cancellationSource,
      cancellationReason: cancellation.cancellationReason,
      rideStatusAtCancellation: cancellation.rideStatusAtCancellation,
      policyId: cancellation.cancellationPolicyId,
      policyVersion: cancellation.policyVersion,
      feeId: fee?.id ?? null,
      feeAmount: toFixedMoney(cancellation.cancellationFee),
      feeCurrency: cancellation.feeCurrency,
      feeStatus: cancellation.feeStatus,
      refundApplicable: cancellation.refundApplicable,
    },
  });

const STATUS_EVENT: Partial<Record<RefundStatus, string>> = {
  SUCCEEDED: REFUND_EVENTS.SUCCEEDED,
  FAILED: REFUND_EVENTS.FAILED,
  REQUIRES_REVIEW: REFUND_EVENTS.REQUIRES_REVIEW,
  CANCELLED: REFUND_EVENTS.CANCELLED,
};

export const publishRefundEvent = (
  tx: TransactionClient,
  eventName: string,
  refund: Refund,
  actor: FinanceActor,
): Promise<void> =>
  enqueueOutboxEvent(tx, {
    eventName,
    aggregateType: 'REFUND',
    aggregateId: refund.id,
    actorType: actor.role,
    actorId: actor.userId,
    payload: {
      refundId: refund.id,
      refundReference: refund.refundReference,
      rideId: refund.rideId,
      customerId: refund.customerId,
      paymentId: refund.paymentId,
      cancellationId: refund.cancellationId,
      amount: toFixedMoney(refund.refundAmount),
      currency: refund.currency,
      refundMethod: refund.refundMethod,
      reasonCode: refund.refundReason,
      status: refund.refundStatus,
      approvalStatus: refund.approvalStatus,
    },
  });

export const recordRefundHistory = async (
  tx: TransactionClient,
  refund: Refund,
  entry: {
    action: string;
    previousStatus?: RefundStatus | null;
    actor: FinanceActor;
    reason?: string | null;
    metadata?: Prisma.InputJsonObject;
  },
): Promise<void> => {
  await tx.refundHistory.create({
    data: {
      refundId: refund.id,
      action: entry.action,
      previousStatus: entry.previousStatus ?? null,
      newStatus: refund.refundStatus,
      actorId: entry.actor.userId,
      actorRole: entry.actor.role,
      reason: entry.reason ?? null,
      metadata: entry.metadata,
    },
  });
};

interface RefundChange {
  to?: RefundStatus;
  action: string;
  actor: FinanceActor;
  reason?: string | null;
  metadata?: Prisma.InputJsonObject;
  data?: Prisma.RefundUncheckedUpdateInput;
}

/** The only writer of a refund's life cycle: checks the transition and the version, records history. */
export const changeRefund = async (
  tx: TransactionClient,
  refund: Refund,
  change: RefundChange,
): Promise<Refund> => {
  const to = change.to ?? refund.refundStatus;
  if (to !== refund.refundStatus && !REFUND_TRANSITIONS[refund.refundStatus].includes(to)) {
    throw CancellationRefundErrors.refundTransition(refund.refundStatus, to);
  }
  const { count } = await tx.refund.updateMany({
    where: { id: refund.id, version: refund.version },
    data: { ...change.data, refundStatus: to, version: { increment: 1 } },
  });
  if (count === 0) throw CancellationRefundErrors.conflict();
  const updated = await tx.refund.findUniqueOrThrow({ where: { id: refund.id } });
  await recordRefundHistory(tx, updated, {
    action: change.action,
    previousStatus: refund.refundStatus,
    actor: change.actor,
    reason: change.reason,
    metadata: change.metadata,
  });
  const eventName = STATUS_EVENT[to];
  if (eventName && to !== refund.refundStatus) {
    await publishRefundEvent(tx, eventName, updated, change.actor);
  }
  return updated;
};
