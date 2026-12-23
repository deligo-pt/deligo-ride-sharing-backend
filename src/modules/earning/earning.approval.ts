import type { DriverEarning, DriverEarningAdjustment, MakerCheckerRequest } from '@prisma/client';
import { Prisma } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { toFixedMoney } from '../../utils/money';
import { AdminAuditService } from '../admin/admin-audit.service';
import { approvalError } from '../approvals/approval.errors';
import { ApprovalGate } from '../approvals/approval.gate';
import { registerApprovalExecutor } from '../approvals/approval.registry';
import type { ApprovalExecutor, SubmittedApproval } from '../approvals/approval.types';
import { MakerCheckerService } from '../approvals/maker-checker.service';
import {
  ADJUSTMENT_SIGN,
  EARNING_ADJUSTMENT_REFERENCE_PREFIX,
  EARNING_CURRENCY,
} from './earning.constant';
import { EarningErrors } from './earning.errors';
import { EarningService } from './earning.service';
import { financeReference, payableOf, type FinanceActor } from './earning.state';
import type { AdjustEarningBody } from './earning.validation';

/** The earning actions a second administrator must approve: lifting a hold and any manual adjustment. */

export interface FinanceAdmin {
  userId: string;
  role: 'ADMIN' | 'SUPER_ADMIN';
  sessionId?: string | null;
  requestId?: string | null;
  stepUp?: { scope: string; verifiedAt: Date } | null;
}

const RELEASE_CODE = 'admin:earning:release';
const ADJUST_CODE = 'admin:financial-adjustment:create';
const ADJUST_CHECKER_CODE = 'admin:financial-adjustment:approve';

const driverUserId = async (
  driverId: string,
  db: TransactionClient = prisma,
): Promise<string | null> =>
  (await db.driverProfile.findUnique({ where: { id: driverId }, select: { userId: true } }))
    ?.userId ?? null;

export const requestedBy = (actor: FinanceAdmin) =>
  ({
    userId: actor.userId,
    source: 'ADMIN',
    sessionId: actor.sessionId ?? null,
    stepUp: actor.stepUp ?? null,
  }) as const;

const auditEarning = (
  tx: TransactionClient,
  actor: FinanceAdmin,
  entry: {
    eventType: string;
    action: 'CREATE' | 'STATUS_CHANGE' | 'APPROVE';
    permissionCode: string;
    reason: string;
    earning: DriverEarning;
    before?: DriverEarning;
    adjustment?: DriverEarningAdjustment;
    approvalId?: string;
  },
): Promise<unknown> =>
  AdminAuditService.record(tx, {
    actor: { type: actor.role, userId: actor.userId, sessionId: actor.sessionId ?? null },
    module: 'earning',
    eventType: entry.eventType,
    action: entry.action,
    resourceType: 'DRIVER_EARNING',
    resourceId: entry.earning.id,
    permissionCode: entry.permissionCode,
    reason: entry.reason,
    stepUp: actor.stepUp ?? null,
    changedFields: ['earningStatus'],
    before: entry.before ? { earningStatus: entry.before.earningStatus } : undefined,
    after: {
      earningStatus: entry.earning.earningStatus,
      earningReference: entry.earning.earningReference,
      ...(entry.adjustment && {
        adjustmentReference: entry.adjustment.adjustmentReference,
        adjustmentType: entry.adjustment.adjustmentType,
        amount: toFixedMoney(entry.adjustment.amount),
      }),
    },
    makerCheckerRequestId: entry.approvalId ?? null,
    requestId: actor.requestId ?? null,
  });

const hold = async (
  actor: FinanceAdmin,
  earningId: string,
  reason: string,
): Promise<DriverEarning> =>
  EarningService.hold(earningId, actor, reason, async (tx, before, earning) => {
    await auditEarning(tx, actor, {
      eventType: 'earning.held',
      action: 'STATUS_CHANGE',
      permissionCode: 'admin:earning:hold',
      reason,
      earning,
      before,
    });
  });

const requestRelease = async (
  actor: FinanceAdmin,
  earningId: string,
  reason: string,
): Promise<SubmittedApproval> =>
  prisma.$transaction(async (tx) => {
    const earning = await EarningService.lockEarning(tx, earningId);
    if (earning.earningStatus !== 'ON_HOLD') throw EarningErrors.notOnHold();
    return MakerCheckerService.submit(tx, {
      actionType: 'FINANCIAL_HOLD_RELEASE',
      subjectType: 'DriverEarning',
      subjectId: earning.id,
      subjectUserId: await driverUserId(earning.driverId, tx),
      subjectVersion: String(earning.version),
      payload: { earningId: earning.id, earningReference: earning.earningReference },
      gate: ApprovalGate.evaluate({ actionType: 'FINANCIAL_HOLD_RELEASE' }),
      reason,
      requestedBy: requestedBy(actor),
      requestId: actor.requestId ?? null,
    });
  });

export const earningReleaseExecutor: ApprovalExecutor = {
  actionType: 'FINANCIAL_HOLD_RELEASE',
  checkerRule: RELEASE_CODE,
  makerPermissionCode: RELEASE_CODE,
  stepUpScopes: ['PAYOUT_SETTLEMENT_APPROVAL'],

  async checkStillValid(tx, request) {
    if (request.subjectType !== 'DriverEarning') throw approvalError('ADMIN_APPROVAL_STALE');
    const earning = await EarningService.lockEarning(tx, request.subjectId);
    if (earning.earningStatus !== 'ON_HOLD' || String(earning.version) !== request.subjectVersion) {
      throw approvalError('ADMIN_APPROVAL_STALE');
    }
  },

  async onApproved(tx, request, decider) {
    const earning = await EarningService.lockEarning(tx, request.subjectId);
    const released = await EarningService.releaseInTx(tx, earning, decider, request.requestReason);
    await auditEarning(tx, decider, {
      eventType: 'earning.released',
      action: 'APPROVE',
      permissionCode: RELEASE_CODE,
      reason: request.requestReason,
      earning: released,
      before: earning,
      approvalId: request.id,
    });
    return {
      executionRef: { earningId: released.id },
      afterCommit: () => Promise.resolve(EarningService.notifyReleased(released)),
    };
  },
};
registerApprovalExecutor(earningReleaseExecutor);

const signedAmount = (earning: DriverEarning, dto: AdjustEarningBody): Prisma.Decimal => {
  if (dto.adjustmentType === 'REVERSAL') {
    if (dto.amount)
      throw EarningErrors.adjustmentInvalid('A reversal always covers the whole earning.');
    const amount = payableOf(earning);
    if (amount.isZero()) throw EarningErrors.adjustmentInvalid('There is nothing left to reverse.');
    return amount.negated();
  }
  if (!dto.amount) throw EarningErrors.adjustmentInvalid('An amount is required.');
  return new Prisma.Decimal(dto.amount).times(ADJUSTMENT_SIGN[dto.adjustmentType]);
};

export interface AdjustmentRequest extends SubmittedApproval {
  adjustmentId: string;
  adjustmentReference: string;
}

const requestAdjustment = async (
  actor: FinanceAdmin,
  earningId: string,
  dto: AdjustEarningBody,
  idempotencyKey: string,
): Promise<AdjustmentRequest> => {
  const scopedKey = `earning-adjustment:${actor.userId}:${idempotencyKey}`;
  return prisma.$transaction(async (tx) => {
    const earning = await EarningService.lockEarning(tx, earningId);
    const earlier = await tx.driverEarningAdjustment.findUnique({
      where: { idempotencyKey: scopedKey },
    });
    if (earlier) {
      const sameRequest =
        earlier.earningId === earningId &&
        earlier.adjustmentType === dto.adjustmentType &&
        (!dto.amount || earlier.amount.abs().equals(dto.amount));
      if (!sameRequest || !earlier.makerCheckerRequestId) throw EarningErrors.idempotencyConflict();
      const approval = await tx.makerCheckerRequest.findUniqueOrThrow({
        where: { id: earlier.makerCheckerRequestId },
      });
      return {
        approvalId: approval.id,
        status: approval.status,
        expiresAt: approval.expiresAt,
        payloadHash: approval.payloadHash,
        replayed: true,
        adjustmentId: earlier.id,
        adjustmentReference: earlier.adjustmentReference,
      };
    }

    if (earning.earningStatus === 'REVERSED') {
      throw EarningErrors.adjustmentInvalid('A reversed earning cannot be adjusted.');
    }
    const amount = signedAmount(earning, dto);
    if (payableOf(earning).plus(amount).isNegative()) {
      throw EarningErrors.adjustmentInvalid('The adjustment is larger than the earning.');
    }
    const adjustment = await tx.driverEarningAdjustment.create({
      data: {
        adjustmentReference: financeReference(EARNING_ADJUSTMENT_REFERENCE_PREFIX),
        driverId: earning.driverId,
        earningId,
        adjustmentType: dto.adjustmentType,
        amount,
        currency: EARNING_CURRENCY,
        reason: dto.reason,
        description: dto.description ?? null,
        sourceType: 'ADMIN',
        sourceReference: dto.sourceReference ?? null,
        createdBy: actor.userId,
        idempotencyKey: scopedKey,
      },
    });
    const submitted = await MakerCheckerService.submit(tx, {
      actionType: 'EARNING_MANUAL_ADJUSTMENT',
      subjectType: 'DriverEarningAdjustment',
      subjectId: adjustment.id,
      subjectUserId: await driverUserId(earning.driverId, tx),
      payload: {
        adjustmentId: adjustment.id,
        earningId,
        adjustmentType: dto.adjustmentType,
        amount: toFixedMoney(amount),
        currency: EARNING_CURRENCY,
      },
      gate: ApprovalGate.evaluate({ actionType: 'EARNING_MANUAL_ADJUSTMENT' }),
      reason: dto.reason,
      requestedBy: requestedBy(actor),
      idempotencyKey: scopedKey,
      requestId: actor.requestId ?? null,
    });
    await tx.driverEarningAdjustment.update({
      where: { id: adjustment.id },
      data: { makerCheckerRequestId: submitted.approvalId },
    });
    await auditEarning(tx, actor, {
      eventType: 'earning.adjustment.requested',
      action: 'CREATE',
      permissionCode: ADJUST_CODE,
      reason: dto.reason,
      earning,
      adjustment,
      approvalId: submitted.approvalId,
    });
    return {
      ...submitted,
      adjustmentId: adjustment.id,
      adjustmentReference: adjustment.adjustmentReference,
    };
  });
};

const pendingAdjustment = async (
  tx: TransactionClient,
  request: MakerCheckerRequest,
): Promise<{ adjustment: DriverEarningAdjustment; earning: DriverEarning } | null> => {
  const adjustment = await tx.driverEarningAdjustment.findUnique({
    where: { id: request.subjectId },
  });
  if (!adjustment || adjustment.status !== 'PENDING_APPROVAL') return null;
  return { adjustment, earning: await EarningService.lockEarning(tx, adjustment.earningId) };
};

export const earningAdjustmentExecutor: ApprovalExecutor = {
  actionType: 'EARNING_MANUAL_ADJUSTMENT',
  checkerRule: ADJUST_CHECKER_CODE,
  makerPermissionCode: ADJUST_CODE,
  stepUpScopes: ['FINANCIAL_ADJUSTMENT'],

  async checkStillValid(tx, request) {
    const pending = await pendingAdjustment(tx, request);
    if (!pending) throw approvalError('ADMIN_APPROVAL_STALE');
    const { adjustment, earning } = pending;
    const after = payableOf(earning).plus(adjustment.amount);
    // A reversal must still cover exactly what is left; anything else must not overdraw it.
    const stale =
      earning.earningStatus === 'REVERSED' ||
      after.isNegative() ||
      (adjustment.adjustmentType === 'REVERSAL' && !after.isZero());
    if (stale) throw approvalError('ADMIN_APPROVAL_STALE');
  },

  async onApproved(tx, request, decider) {
    const pending = await pendingAdjustment(tx, request);
    if (!pending) throw approvalError('ADMIN_APPROVAL_STALE');
    const actor: FinanceActor = { userId: decider.userId, role: decider.role };
    const updated = await EarningService.applyAdjustment(
      tx,
      pending.earning,
      pending.adjustment,
      actor,
    );
    await auditEarning(tx, decider, {
      eventType: 'earning.adjustment.approved',
      action: 'APPROVE',
      permissionCode: ADJUST_CHECKER_CODE,
      reason: pending.adjustment.reason,
      earning: updated,
      before: pending.earning,
      adjustment: pending.adjustment,
      approvalId: request.id,
    });
    return {
      executionRef: { adjustmentId: pending.adjustment.id, earningId: updated.id },
      afterCommit: () => Promise.resolve(EarningService.notifyAdjusted(updated)),
    };
  },

  async onClosed(tx, request, reason) {
    await tx.driverEarningAdjustment.updateMany({
      where: { id: request.subjectId, status: 'PENDING_APPROVAL' },
      data: { status: reason === 'CHECKER_REJECTED' ? 'REJECTED' : 'CANCELLED' },
    });
  },
};
registerApprovalExecutor(earningAdjustmentExecutor);

export const EarningAdminService = { hold, requestRelease, requestAdjustment };
