import type { Prisma, RefundDispute, RefundDisputeType } from '@prisma/client';
import { Prisma as PrismaValues } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { config } from '../../config';
import { holdsAdminPermission } from '../../middlewares/adminPermission';
import { AccessDeniedError } from '../../utils/errors';
import { ZERO, toFixedMoney } from '../../utils/money';
import { AdminAuditService } from '../admin/admin-audit.service';
import type { ApprovalActorContext } from '../approvals/approval.types';
import { MakerCheckerService } from '../approvals/maker-checker.service';
import { EarningAdminService, type FinanceAdmin } from '../earning/earning.approval';
import { OperatorFinanceAdminService } from '../operator-finance/operator-finance.approval';
import { PERMISSION } from './cancellation-refund.constant';
import { CancellationRefundErrors } from './cancellation-refund.errors';
import { announceRefund, notifyAdmins, notifyUsers } from './cancellation-refund.notification';
import type { DisputeBody, DisputeResolveBody } from './cancellation-refund.validation';
import { CancellationService } from './cancellation.service';
import { RefundApprovalService } from './refund.approval';

/**
 * §22. A dispute never changes the record it is about. A decision that moves money asks the module
 * that owns it, always with the key of the dispute, so resolving twice cannot pay twice.
 */

export type Disputant = 'CUSTOMER' | 'DRIVER' | 'OPERATOR';

const ALLOWED: Record<
  Disputant,
  { refund: RefundDisputeType[]; cancellation: RefundDisputeType[] }
> = {
  CUSTOMER: {
    refund: ['REFUND_AMOUNT', 'REFUND_NOT_RECEIVED', 'DUPLICATE_CHARGE_OR_REFUND'],
    cancellation: ['CANCELLATION_FEE', 'NO_SHOW_DECISION', 'DUPLICATE_CHARGE_OR_REFUND'],
  },
  DRIVER: {
    refund: [],
    cancellation: ['CANCELLATION_ATTRIBUTION', 'NO_SHOW_DECISION', 'EARNING_ADJUSTMENT'],
  },
  OPERATOR: { refund: [], cancellation: ['REVENUE_ADJUSTMENT'] },
};

const isUniqueViolation = (err: unknown): boolean => (err as { code?: string }).code === 'P2002';

const submit = async (
  submitter: { userId: string; role: string; as: Disputant },
  subject: { rideId: string; refundId?: string },
  body: DisputeBody,
): Promise<RefundDispute> => {
  const allowed = ALLOWED[submitter.as][subject.refundId ? 'refund' : 'cancellation'];
  if (!allowed.includes(body.disputeReason)) throw CancellationRefundErrors.disputeTypeInvalid();
  const cancellation = await CancellationService.current(subject.rideId);
  if (!subject.refundId && cancellation?.status !== 'COMPLETED') {
    throw CancellationRefundErrors.cancellationNotFound();
  }
  if (body.disputeReason === 'NO_SHOW_DECISION') {
    if (!config.cancellationRefund.noShowDisputesEnabled) {
      throw CancellationRefundErrors.noShowDisabled();
    }
    if ((await prisma.rideNoShow.count({ where: { rideId: subject.rideId } })) === 0) {
      throw CancellationRefundErrors.noShowNotFound();
    }
  }
  let dispute: RefundDispute;
  try {
    dispute = await prisma.refundDispute.create({
      data: {
        rideId: subject.rideId,
        cancellationId: cancellation?.status === 'COMPLETED' ? cancellation.id : null,
        refundId: subject.refundId ?? null,
        submittedBy: submitter.userId,
        submittedByRole: submitter.role,
        disputeReason: body.disputeReason,
        description: body.description,
        evidence: body.evidence as Prisma.InputJsonObject | undefined,
      },
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw CancellationRefundErrors.disputeOpen();
    throw err;
  }
  notifyAdmins(PERMISSION.DISPUTE_RESOLVE, 'Dispute submitted', 'A dispute waits for a decision.', {
    disputeId: dispute.id,
    rideId: dispute.rideId,
    disputeReason: dispute.disputeReason,
  });
  if (dispute.disputeReason === 'NO_SHOW_DECISION') {
    notifyUsers([submitter.userId], 'No-show disputed', 'Your dispute is being reviewed.', {
      disputeId: dispute.id,
      rideId: dispute.rideId,
    });
  }
  return dispute;
};

const requireAmount = (amount: string | undefined): Prisma.Decimal => {
  if (!amount) throw CancellationRefundErrors.disputeDecisionInvalid('An amount is required.');
  return new PrismaValues.Decimal(amount);
};

/** The permissions a decision needs on top of resolving disputes. */
const EXTRA_PERMISSION: Partial<Record<DisputeResolveBody['decision'], string>> = {
  FEE_REVERSAL: PERMISSION.FEE_ADJUST,
  ADDITIONAL_REFUND: PERMISSION.REFUND_INITIATE,
  REFUND_REJECTION: PERMISSION.REFUND_REJECT,
  DRIVER_EARNING_ADJUSTMENT: PERMISSION.FINANCIAL_ADJUSTMENT,
  OPERATOR_REVENUE_ADJUSTMENT: PERMISSION.FINANCIAL_ADJUSTMENT,
};

/** Asks the owning module. Everything it starts still needs that module's own approval. */
const carryOut = async (
  actor: FinanceAdmin,
  dispute: RefundDispute,
  { decision, amount, reason }: DisputeResolveBody,
  approval: ApprovalActorContext,
): Promise<Prisma.InputJsonObject> => {
  const key = `dispute:${dispute.id}`;
  switch (decision) {
    case 'FEE_REVERSAL': {
      if (!dispute.cancellationId) throw CancellationRefundErrors.feeNotFound();
      const { fee, refunds } = await prisma.$transaction((tx) =>
        CancellationService.adjustFeeInTx(
          tx,
          actor,
          dispute.cancellationId!,
          amount ? new PrismaValues.Decimal(amount) : ZERO,
          reason,
          PERMISSION.FEE_ADJUST,
        ),
      );
      await CancellationService.announceFeeAdjusted(dispute.rideId);
      refunds.forEach((refund) => announceRefund(refund.id));
      return {
        feeId: fee.id,
        adjustedAmount: toFixedMoney(fee.adjustedAmount),
        refundIds: refunds.map((refund) => refund.id),
      };
    }
    case 'ADDITIONAL_REFUND': {
      const { refunds } = await prisma.$transaction((tx) =>
        RefundApprovalService.requestByAdmin(
          tx,
          actor,
          {
            rideId: dispute.rideId,
            amount: requireAmount(amount),
            reason: 'DISPUTE_RESOLUTION',
            requestReference: key,
          },
          reason,
        ),
      );
      refunds.forEach((refund) => announceRefund(refund.id));
      return { refundIds: refunds.map((refund) => refund.id) };
    }
    case 'REFUND_REJECTION': {
      if (!dispute.refundId) {
        throw CancellationRefundErrors.disputeDecisionInvalid(
          'This dispute is not about a refund.',
        );
      }
      const refund = await prisma.refund.findUniqueOrThrow({ where: { id: dispute.refundId } });
      const open =
        refund.refundStatus === 'PENDING' && refund.approvalStatus === 'AWAITING_APPROVAL';
      if (open && refund.approvalRequestId) {
        await MakerCheckerService.reject(approval, refund.approvalRequestId, { note: reason });
      } else if (open) {
        await RefundApprovalService.rejectDirectly(actor, refund.id, reason);
      }
      return { refundId: refund.id, rejected: open };
    }
    case 'DRIVER_EARNING_ADJUSTMENT': {
      const earning = await prisma.driverEarning.findUnique({ where: { rideId: dispute.rideId } });
      if (!earning) {
        throw CancellationRefundErrors.disputeDecisionInvalid('This ride has no driver earning.');
      }
      const request = await EarningAdminService.requestAdjustment(
        actor,
        earning.id,
        {
          adjustmentType: 'CORRECTION_CREDIT',
          amount: toFixedMoney(requireAmount(amount)),
          reason,
          sourceReference: key,
        },
        key,
      );
      return { approvalId: request.approvalId, adjustmentId: request.adjustmentId };
    }
    case 'OPERATOR_REVENUE_ADJUSTMENT': {
      const ride = await prisma.ride.findUniqueOrThrow({
        where: { id: dispute.rideId },
        select: { operatorId: true, operatorRevenue: { select: { id: true } } },
      });
      if (!ride.operatorId) {
        throw CancellationRefundErrors.disputeDecisionInvalid('This ride has no operator.');
      }
      const request = await OperatorFinanceAdminService.requestAdjustment(
        actor,
        ride.operatorId,
        {
          adjustmentType: ride.operatorRevenue ? 'CORRECTION_CREDIT' : 'COMMERCIAL_CREDIT',
          operatorRevenueId: ride.operatorRevenue?.id,
          amount: toFixedMoney(requireAmount(amount)),
          currency: 'EUR',
          reason,
          reference: key,
        },
        key,
      );
      return { approvalId: request.approvalId, adjustmentId: request.adjustmentId };
    }
    default:
      return {};
  }
};

const resolve = async (
  actor: FinanceAdmin,
  disputeId: string,
  body: DisputeResolveBody,
  approval: ApprovalActorContext,
): Promise<RefundDispute> => {
  const needed = EXTRA_PERMISSION[body.decision];
  if (needed && !(await holdsAdminPermission(actor.userId, actor.role, needed))) {
    throw new AccessDeniedError(
      'RBAC_PERMISSION_DENIED',
      'You do not have the permission this decision needs.',
    );
  }
  // The lock keeps a second reviewer out while the owning module is asked in its own transaction.
  const decide = async (tx: TransactionClient): Promise<RefundDispute> => {
    await tx.$queryRaw`SELECT 1 FROM "refund_disputes" WHERE "id" = ${disputeId} FOR UPDATE`;
    const dispute = await tx.refundDispute.findUnique({ where: { id: disputeId } });
    if (!dispute) throw CancellationRefundErrors.disputeNotFound();
    if (dispute.status !== 'OPEN') throw CancellationRefundErrors.disputeResolved();
    const reference = await carryOut(actor, dispute, body, approval);
    const updated = await tx.refundDispute.update({
      where: { id: disputeId },
      data: {
        status: 'RESOLVED',
        reviewedBy: actor.userId,
        reviewDecision: body.decision,
        reviewReason: body.reason,
        resolutionReference: reference,
        resolvedAt: new Date(),
      },
    });
    await AdminAuditService.record(tx, {
      actor: { type: actor.role, userId: actor.userId, sessionId: actor.sessionId ?? null },
      module: 'cancellation-refund',
      eventType: 'refund_dispute.resolved',
      action: 'STATUS_CHANGE',
      resourceType: 'REFUND_DISPUTE',
      resourceId: disputeId,
      targetUserId: dispute.submittedBy,
      permissionCode: PERMISSION.DISPUTE_RESOLVE,
      stepUp: actor.stepUp ?? null,
      reason: body.reason,
      changedFields: ['status', 'reviewDecision'],
      before: { status: 'OPEN' },
      after: { status: 'RESOLVED', reviewDecision: body.decision },
      requestId: actor.requestId ?? null,
      severity: 'HIGH',
    });
    return updated;
  };
  const resolved = await prisma.$transaction(decide, { timeout: 30_000 });
  notifyUsers([resolved.submittedBy], 'Dispute resolved', 'Your dispute was decided.', {
    disputeId,
    rideId: resolved.rideId,
    decision: resolved.reviewDecision,
  });
  return resolved;
};

/** §26: open for longer than the configured deadline. Told once. */
const escalateOverdue = async (now = new Date()): Promise<number> => {
  const { disputeDeadlineDays, batchSize } = config.cancellationRefund;
  if (disputeDeadlineDays === 0) return 0;
  const overdue = await prisma.refundDispute.findMany({
    where: {
      status: 'OPEN',
      escalatedAt: null,
      createdAt: { lt: new Date(now.getTime() - disputeDeadlineDays * 86_400_000) },
    },
    take: batchSize,
    orderBy: { createdAt: 'asc' },
    select: { id: true, rideId: true },
  });
  let escalated = 0;
  for (const { id, rideId } of overdue) {
    const { count } = await prisma.refundDispute.updateMany({
      where: { id, status: 'OPEN', escalatedAt: null },
      data: { escalatedAt: now },
    });
    if (count === 0) continue;
    escalated += 1;
    notifyAdmins(PERMISSION.DISPUTE_RESOLVE, 'Dispute overdue', 'A dispute passed its deadline.', {
      disputeId: id,
      rideId,
    });
  }
  return escalated;
};

export const DisputeService = { submit, resolve, escalateOverdue };
