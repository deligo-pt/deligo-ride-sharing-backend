import type { CancellationFee, Refund, RideCancellation } from '@prisma/client';
import { Prisma } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { minDecimal, toFixedMoney } from '../../utils/money';
import type { AdminAuditAction } from '@prisma/client';
import { AdminAuditService } from '../admin/admin-audit.service';
import type { SubmittedApproval } from '../approvals/approval.types';
import type { FinanceAdmin } from '../earning/earning.approval';
import { cancelRide } from '../ride/ride.cancellation.service';
import { PERMISSION } from './cancellation-refund.constant';
import { CancellationRefundErrors } from './cancellation-refund.errors';
import { announceRefund, notifyUsers, ridePeople } from './cancellation-refund.notification';
import { lockRideRefunds, recordCancellationHistory } from './cancellation-refund.state';
import type { CancellationReviewBody, FeeAdjustmentBody } from './cancellation-refund.validation';
import { CancellationRecorder } from './cancellation.recorder';
import { RefundEligibilityService } from './eligibility.service';
import { CancellationReasonService } from './reason.service';
import { RefundApprovalService } from './refund.approval';

/** What administrators do with a cancellation after it was asked for or recorded. */

type CancellationWithFee = RideCancellation & { fee: CancellationFee | null };

const lockCancellation = async (
  tx: TransactionClient,
  cancellationId: string,
): Promise<CancellationWithFee> => {
  await tx.$queryRaw`SELECT 1 FROM "ride_cancellations" WHERE "id" = ${cancellationId} FOR UPDATE`;
  const cancellation = await tx.rideCancellation.findUnique({
    where: { id: cancellationId },
    include: { fee: true },
  });
  if (!cancellation) throw CancellationRefundErrors.cancellationNotFound();
  return cancellation;
};

const audit = (
  tx: TransactionClient,
  actor: FinanceAdmin,
  cancellation: Pick<RideCancellation, 'id' | 'initiatedByUserId'>,
  entry: {
    eventType: string;
    action: AdminAuditAction;
    permissionCode: string;
    reason: string;
    before?: Record<string, unknown>;
    after: Record<string, unknown>;
  },
): Promise<unknown> =>
  AdminAuditService.record(tx, {
    ...entry,
    actor: { type: actor.role, userId: actor.userId, sessionId: actor.sessionId ?? null },
    module: 'cancellation-refund',
    resourceType: 'RIDE_CANCELLATION',
    resourceId: cancellation.id,
    targetUserId: cancellation.initiatedByUserId,
    stepUp: actor.stepUp ?? null,
    changedFields: Object.keys(entry.after),
    requestId: actor.requestId ?? null,
  });

/** Decides a cancellation whose policy needs an administrator. Part 13 still has the last word. */
const review = async (
  actor: FinanceAdmin,
  cancellationId: string,
  { decision, reason }: CancellationReviewBody,
): Promise<RideCancellation> => {
  const pending = await prisma.$transaction(async (tx) => {
    const cancellation = await lockCancellation(tx, cancellationId);
    if (cancellation.status !== 'PENDING_APPROVAL') {
      throw CancellationRefundErrors.notAwaitingReview();
    }
    if (cancellation.initiatedByUserId === actor.userId) {
      throw CancellationRefundErrors.selfReview();
    }
    await audit(tx, actor, cancellation, {
      eventType: 'cancellation.reviewed',
      action: decision === 'APPROVE' ? 'APPROVE' : 'REJECT',
      permissionCode: PERMISSION.CANCELLATION_REVIEW,
      reason,
      before: { status: cancellation.status },
      after: { decision },
    });
    await recordCancellationHistory(tx, {
      rideId: cancellation.rideId,
      cancellationId,
      action: decision === 'APPROVE' ? 'CANCELLATION_AUTHORIZED' : 'CANCELLATION_REJECTED',
      previousStatus: 'PENDING_APPROVAL',
      newStatus: decision === 'APPROVE' ? 'PENDING_APPROVAL' : 'REJECTED',
      actor,
      reason,
    });
    if (decision === 'REJECT') {
      await tx.rideCancellation.update({
        where: { id: cancellationId },
        data: { status: 'REJECTED', authorizedByUserId: actor.userId },
      });
    }
    return cancellation;
  });

  if (decision === 'REJECT') {
    notifyUsers(
      [pending.initiatedByUserId],
      'Cancellation request rejected',
      'Your request to cancel the ride was not approved. The ride goes on.',
      { rideId: pending.rideId, cancellationId },
    );
  } else {
    await cancelRide({
      rideId: pending.rideId,
      actor: {
        id: pending.initiatedByUserId,
        role: pending.initiatedByRole as FinanceAdmin['role'],
      },
      actorType: pending.cancellationSource as 'CUSTOMER' | 'DRIVER' | 'ADMIN',
      reasonCode: pending.cancellationReason,
      reason: pending.cancellationDescription ?? undefined,
      note: pending.internalNote ?? undefined,
      approved: { cancellationId, authorizedBy: actor.userId },
    });
  }
  return prisma.rideCancellation.findUniqueOrThrow({ where: { id: cancellationId } });
};

/** §25: the first reason stays; the correction is kept next to it with its author. */
const correctReason = async (
  actor: FinanceAdmin,
  cancellationId: string,
  { reasonCode, reason }: { reasonCode: string; reason: string },
): Promise<RideCancellation> =>
  prisma.$transaction(async (tx) => {
    const cancellation = await lockCancellation(tx, cancellationId);
    if (cancellation.status !== 'COMPLETED' || cancellation.cancellationSource === 'SYSTEM') {
      throw CancellationRefundErrors.reasonInvalid();
    }
    await CancellationReasonService.assertAllowed(cancellation.cancellationSource, reasonCode);
    const previous = cancellation.correctedReason ?? cancellation.cancellationReason;
    const updated = await tx.rideCancellation.update({
      where: { id: cancellationId },
      data: { correctedReason: reasonCode },
    });
    await recordCancellationHistory(tx, {
      rideId: cancellation.rideId,
      cancellationId,
      action: 'REASON_CORRECTED',
      actor,
      reason,
      metadata: { previousReason: previous, correctedReason: reasonCode },
    });
    await audit(tx, actor, cancellation, {
      eventType: 'cancellation.reason_corrected',
      action: 'UPDATE',
      permissionCode: PERMISSION.CANCELLATION_REVIEW,
      reason,
      before: { cancellationReason: previous },
      after: { cancellationReason: reasonCode },
    });
    return updated;
  });

export interface FeeAdjustment {
  fee: CancellationFee;
  refunds: Refund[];
  approval: SubmittedApproval | null;
}

/**
 * Lowers what is due. Money that was already kept goes back through an approved refund. Asking for
 * the amount already in force changes nothing, so a repeated request is harmless.
 */
const adjustFeeInTx = async (
  tx: TransactionClient,
  actor: FinanceAdmin,
  cancellationId: string,
  target: Prisma.Decimal,
  reason: string,
  permissionCode: string,
): Promise<FeeAdjustment> => {
  const cancellation = await lockCancellation(tx, cancellationId);
  await lockRideRefunds(tx, cancellation.rideId);
  const fee = await tx.cancellationFee.findUnique({ where: { cancellationId } });
  if (!fee) throw CancellationRefundErrors.feeNotFound();
  if (target.greaterThan(fee.adjustedAmount)) throw CancellationRefundErrors.feeAdjustmentInvalid();
  if (target.equals(fee.adjustedAmount)) return { fee, refunds: [], approval: null };

  const collected = minDecimal(fee.collectedAmount, target);
  const status = target.isZero()
    ? 'WAIVED'
    : fee.collectionStatus === 'PARTIALLY_COLLECTED' && collected.equals(target)
      ? 'COLLECTED'
      : fee.collectionStatus;
  const updated = await tx.cancellationFee.update({
    where: { id: fee.id },
    data: { adjustedAmount: target, collectedAmount: collected, collectionStatus: status },
  });
  await tx.rideCancellation.update({
    where: { id: cancellationId },
    data: { feeStatus: status },
  });
  const metadata = {
    previousAmount: toFixedMoney(fee.adjustedAmount),
    adjustedAmount: toFixedMoney(target),
  };
  await recordCancellationHistory(tx, {
    rideId: cancellation.rideId,
    cancellationId,
    action: 'FEE_ADJUSTED',
    previousStatus: fee.collectionStatus,
    newStatus: status,
    actor,
    reason,
    metadata,
  });
  await audit(tx, actor, cancellation, {
    eventType: 'cancellation.fee_adjusted',
    action: 'UPDATE',
    permissionCode,
    reason,
    before: { feeAmount: metadata.previousAmount },
    after: { feeAmount: metadata.adjustedAmount, feeStatus: status },
  });

  const overpaid = fee.collectedAmount.minus(collected);
  const position = await RefundEligibilityService.position(tx, cancellation.rideId);
  const amount = minDecimal(overpaid, position?.available ?? overpaid);
  if (amount.lessThanOrEqualTo(0)) return { fee: updated, refunds: [], approval: null };
  const { refunds, approval } = await RefundApprovalService.requestByAdmin(
    tx,
    actor,
    {
      rideId: cancellation.rideId,
      amount,
      reason: 'CANCELLATION_FEE_REVERSAL',
      requestReference: `fee-adjustment:${fee.id}:${toFixedMoney(target)}`,
    },
    reason,
  );
  return { fee: updated, refunds, approval };
};

const announceFeeAdjusted = async (rideId: string): Promise<void> => {
  const { customer } = await ridePeople(rideId);
  notifyUsers(
    [customer],
    'Cancellation fee adjusted',
    'The cancellation fee of your ride was reduced.',
    { rideId },
  );
};

const adjustFee = async (
  actor: FinanceAdmin,
  cancellationId: string,
  { adjustedAmount, reason }: FeeAdjustmentBody,
): Promise<FeeAdjustment> => {
  const result = await prisma.$transaction((tx) =>
    adjustFeeInTx(
      tx,
      actor,
      cancellationId,
      new Prisma.Decimal(adjustedAmount),
      reason,
      PERMISSION.FEE_ADJUST,
    ),
  );
  await announceFeeAdjusted(result.fee.rideId);
  result.refunds.forEach((refund) => announceRefund(refund.id));
  return result;
};

const current = CancellationRecorder.current;

export const CancellationService = {
  review,
  correctReason,
  adjustFee,
  adjustFeeInTx,
  announceFeeAdjusted,
  current,
};
