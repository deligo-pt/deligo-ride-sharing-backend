import type { MakerCheckerRequest, Refund } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { config } from '../../config';
import { AppError } from '../../utils/errors';
import { toFixedMoney } from '../../utils/money';
import { AdminAuditService } from '../admin/admin-audit.service';
import { approvalError } from '../approvals/approval.errors';
import { ApprovalGate } from '../approvals/approval.gate';
import { registerApprovalExecutor } from '../approvals/approval.registry';
import type { ApprovalExecutor, SubmittedApproval } from '../approvals/approval.types';
import { MakerCheckerService } from '../approvals/maker-checker.service';
import { requestedBy, type FinanceAdmin } from '../earning/earning.approval';
import { SYSTEM_ACTOR, type FinanceActor } from '../earning/earning.state';
import { PERMISSION, REFUND_EVENTS } from './cancellation-refund.constant';
import { CancellationRefundErrors } from './cancellation-refund.errors';
import { announceRefund } from './cancellation-refund.notification';
import { changeRefund, publishRefundEvent } from './cancellation-refund.state';
import { RefundService, type CreateRefundInput } from './refund.service';

/**
 * §21. One Maker-Checker request covers every refund of a request, so a split payment is approved or
 * refused as a whole. The checker approves the exact amounts the maker saw.
 */

type Requester = Parameters<typeof MakerCheckerService.submit>[1]['requestedBy'];

const total = (refunds: Refund[]): string =>
  toFixedMoney(
    refunds
      .slice(1)
      .reduce((sum, refund) => sum.plus(refund.refundAmount), refunds[0].refundAmount),
  );

const customerUserId = async (tx: TransactionClient, customerId: string): Promise<string> =>
  (
    await tx.customerProfile.findUniqueOrThrow({
      where: { id: customerId },
      select: { userId: true },
    })
  ).userId;

const auditRefund = async (
  tx: TransactionClient,
  actor: FinanceAdmin,
  refund: Refund,
  entry: {
    eventType: 'refund.initiated' | 'refund.approved' | 'refund.rejected';
    action: 'CREATE' | 'APPROVE' | 'REJECT';
    permissionCode: string;
    reason: string;
    approvalId?: string | null;
  },
): Promise<void> => {
  const { approvalId, ...rest } = entry;
  await AdminAuditService.record(tx, {
    ...rest,
    actor: { type: actor.role, userId: actor.userId, sessionId: actor.sessionId ?? null },
    module: 'cancellation-refund',
    resourceType: 'REFUND',
    resourceId: refund.id,
    targetUserId: await customerUserId(tx, refund.customerId),
    stepUp: actor.stepUp ?? null,
    changedFields: ['refundStatus', 'approvalStatus'],
    after: {
      refundReference: refund.refundReference,
      refundStatus: refund.refundStatus,
      approvalStatus: refund.approvalStatus,
      amount: toFixedMoney(refund.refundAmount),
    },
    makerCheckerRequestId: approvalId ?? null,
    requestId: actor.requestId ?? null,
    severity: 'HIGH',
  });
};

/** Asks a second person. The refunds stay reserved while the request is open. */
const submit = async (
  tx: TransactionClient,
  refunds: Refund[],
  requester: Requester,
  reason: string,
  requestId?: string | null,
): Promise<SubmittedApproval> => {
  const [first] = refunds;
  const approval = await MakerCheckerService.submit(tx, {
    actionType: 'REFUND_APPROVAL',
    subjectType: 'Refund',
    subjectId: first.id,
    subjectUserId: await customerUserId(tx, first.customerId),
    payload: {
      rideId: first.rideId,
      reasonCode: first.refundReason,
      amount: total(refunds),
      currency: first.currency,
      refunds: refunds.map((refund) => ({
        refundId: refund.id,
        amount: toFixedMoney(refund.refundAmount),
        method: refund.refundMethod,
      })),
    },
    gate: ApprovalGate.evaluate({ actionType: 'REFUND_APPROVAL' }),
    reason,
    requestedBy: requester,
    requestId: requestId ?? null,
  });
  await tx.refund.updateMany({
    where: { id: { in: refunds.map((refund) => refund.id) } },
    data: { approvalRequestId: approval.approvalId },
  });
  return approval;
};

/** A refund an administrator starts. It always needs a second administrator. */
const requestByAdmin = async (
  tx: TransactionClient,
  actor: FinanceAdmin,
  input: Omit<CreateRefundInput, 'actor' | 'approvalRequired'>,
  reason: string,
): Promise<{ refunds: Refund[]; approval: SubmittedApproval | null }> => {
  const refunds = await RefundService.createInTx(tx, {
    ...input,
    actor,
    approvalRequired: () => true,
  });
  if (refunds[0].approvalRequestId) return { refunds, approval: null };
  const approval = await submit(tx, refunds, requestedBy(actor), reason, actor.requestId);
  for (const refund of refunds) {
    await auditRefund(tx, actor, refund, {
      eventType: 'refund.initiated',
      action: 'CREATE',
      permissionCode: PERMISSION.REFUND_INITIATE,
      reason,
      approvalId: approval.approvalId,
    });
  }
  return { refunds, approval };
};

/**
 * Sends a Customer's request to the approvers. When none is available the refund keeps waiting and
 * the maintenance job asks again.
 */
const submitForCustomer = async (requestReference: string): Promise<boolean> => {
  try {
    return await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT 1 FROM "refunds" WHERE "requestReference" = ${requestReference} FOR UPDATE`;
      const refunds = await tx.refund.findMany({
        where: { requestReference, approvalStatus: 'AWAITING_APPROVAL', refundStatus: 'PENDING' },
        orderBy: { createdAt: 'asc' },
      });
      if (refunds.length === 0 || refunds[0].approvalRequestId) return false;
      const requester = refunds[0].initiatedBy;
      if (!requester) return false;
      await submit(
        tx,
        refunds,
        { userId: requester, source: 'END_USER' },
        `Customer refund request: ${refunds[0].refundReason}`,
      );
      return true;
    });
  } catch (err) {
    if (err instanceof AppError) {
      console.warn('[cancellation-refund] refund request waits for an approver', err.code);
      return false;
    }
    throw err;
  }
};

const refundsOf = async (
  tx: TransactionClient,
  request: MakerCheckerRequest,
): Promise<Refund[]> => {
  await tx.$queryRaw`
    SELECT 1 FROM "refunds" WHERE "approvalRequestId" = ${request.id} FOR UPDATE`;
  return tx.refund.findMany({
    where: { approvalRequestId: request.id },
    orderBy: { createdAt: 'asc' },
  });
};

const needsSuperAdmin = (request: MakerCheckerRequest): boolean => {
  const minimum = config.cancellationRefund.superAdminMinAmount;
  return minimum > 0 && Number((request.payload as { amount: string }).amount) >= minimum;
};

const cancelRefunds = async (
  tx: TransactionClient,
  refunds: Refund[],
  actor: FinanceActor,
  outcome: { action: string; reason: string; rejected: boolean },
): Promise<Refund[]> => {
  const cancelled: Refund[] = [];
  for (const refund of refunds) {
    cancelled.push(
      await changeRefund(tx, refund, {
        to: 'CANCELLED',
        action: outcome.action,
        actor,
        reason: outcome.reason,
        data: {
          processedAt: new Date(),
          ...(outcome.rejected && {
            approvalStatus: 'REJECTED',
            approvedBy: actor.userId,
            approvedAt: new Date(),
            approvalReason: outcome.reason,
          }),
        },
      }),
    );
  }
  return cancelled;
};

export const cancellationRefundApprovalExecutor: ApprovalExecutor = {
  actionType: 'REFUND_APPROVAL',
  subjectType: 'Refund',
  checkerRule: PERMISSION.REFUND_APPROVE,
  makerPermissionCode: PERMISSION.REFUND_INITIATE,
  stepUpScopes: ['HIGH_VALUE_REFUND_APPROVAL'],

  async checkStillValid(tx, request) {
    const refunds = await refundsOf(tx, request);
    const waiting = refunds.every(
      (refund) =>
        refund.refundStatus === 'PENDING' && refund.approvalStatus === 'AWAITING_APPROVAL',
    );
    if (refunds.length === 0 || !waiting) throw approvalError('ADMIN_APPROVAL_STALE');
  },

  async onApproved(tx, request, decider) {
    if (needsSuperAdmin(request) && decider.role !== 'SUPER_ADMIN') {
      throw approvalError(
        'ADMIN_APPROVAL_NOT_ELIGIBLE',
        'Only a Super Admin may approve a refund of this amount.',
      );
    }
    const approved: Refund[] = [];
    for (const refund of await refundsOf(tx, request)) {
      const updated = await changeRefund(tx, refund, {
        action: 'APPROVED',
        actor: decider,
        reason: request.requestReason,
        metadata: { approvalRequestId: request.id },
        data: {
          approvalStatus: 'APPROVED',
          approvedAmount: refund.refundAmount,
          approvedBy: decider.userId,
          approvedAt: new Date(),
          approvalReason: request.requestReason,
        },
      });
      await publishRefundEvent(tx, REFUND_EVENTS.APPROVED, updated, decider);
      await auditRefund(tx, decider, updated, {
        eventType: 'refund.approved',
        action: 'APPROVE',
        permissionCode: PERMISSION.REFUND_APPROVE,
        reason: request.requestReason,
        approvalId: request.id,
      });
      approved.push(updated);
    }
    return {
      executionRef: { refundId: approved[0].id, rideId: approved[0].rideId },
      // The maintenance job executes whatever a stopped process leaves behind.
      afterCommit: async (): Promise<void> => {
        for (const refund of approved) await RefundService.execute(refund.id);
      },
    };
  },

  async onClosed(tx, request, reason, deciderUserId) {
    const refunds = await refundsOf(tx, request);
    const open = refunds.filter((refund) => refund.refundStatus === 'PENDING');
    // Nobody decided in time. A Customer's request is not lost: it is sent to the approvers again.
    if (request.requestSource === 'END_USER' && reason !== 'CHECKER_REJECTED') {
      await tx.refund.updateMany({
        where: { id: { in: open.map((refund) => refund.id) } },
        data: { approvalRequestId: null },
      });
      return;
    }
    const actor = deciderUserId ? { userId: deciderUserId, role: 'ADMIN' } : SYSTEM_ACTOR;
    const { decisionNote } = await tx.makerCheckerRequest.findUniqueOrThrow({
      where: { id: request.id },
      select: { decisionNote: true },
    });
    await cancelRefunds(tx, open, actor, {
      action: reason === 'CHECKER_REJECTED' ? 'REJECTED' : 'CANCELLED',
      reason: decisionNote ?? reason,
      rejected: reason === 'CHECKER_REJECTED',
    });
  },
};
registerApprovalExecutor(cancellationRefundApprovalExecutor);

/** Refuses a request that never reached the approvers. The normal path is the approval itself. */
const rejectDirectly = async (
  actor: FinanceAdmin,
  refundId: string,
  reason: string,
): Promise<Refund> => {
  const refunds = await prisma.$transaction(async (tx) => {
    const refund = await RefundService.lockRefund(tx, refundId);
    if (refund.approvalStatus !== 'AWAITING_APPROVAL' || refund.approvalRequestId) {
      throw CancellationRefundErrors.refundNotAwaitingApproval();
    }
    const group = await tx.refund.findMany({
      where: { requestReference: refund.requestReference, refundStatus: 'PENDING' },
      orderBy: { createdAt: 'asc' },
    });
    const rejected = await cancelRefunds(tx, group, actor, {
      action: 'REJECTED',
      reason,
      rejected: true,
    });
    for (const entry of rejected) {
      await auditRefund(tx, actor, entry, {
        eventType: 'refund.rejected',
        action: 'REJECT',
        permissionCode: PERMISSION.REFUND_REJECT,
        reason,
      });
    }
    return rejected;
  });
  refunds.forEach((refund) => announceRefund(refund.id));
  return refunds.find((refund) => refund.id === refundId)!;
};

/** The open approval request of a refund, or null when it never reached the approvers. */
const approvalOf = async (refundId: string): Promise<string | null> => {
  const refund = await prisma.refund.findUnique({ where: { id: refundId } });
  if (!refund) throw CancellationRefundErrors.refundNotFound();
  if (refund.refundStatus !== 'PENDING' || refund.approvalStatus !== 'AWAITING_APPROVAL') {
    throw CancellationRefundErrors.refundNotAwaitingApproval();
  }
  return refund.approvalRequestId;
};

export const RefundApprovalService = {
  requestByAdmin,
  submitForCustomer,
  rejectDirectly,
  approvalOf,
  auditRefund,
};
