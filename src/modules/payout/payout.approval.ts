import type { AdminAuditAction, DriverPayout } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { toFixedMoney } from '../../utils/money';
import { AdminAuditService } from '../admin/admin-audit.service';
import { approvalError } from '../approvals/approval.errors';
import { ApprovalGate } from '../approvals/approval.gate';
import { registerApprovalExecutor } from '../approvals/approval.registry';
import type { ApprovalExecutor, SubmittedApproval } from '../approvals/approval.types';
import { MakerCheckerService } from '../approvals/maker-checker.service';
import { requestedBy, type FinanceAdmin } from '../earning/earning.approval';
import { notifyDriver } from '../earning/earning.notification';
import { TRANSFER_RETURNED } from './payout.constant';
import { PayoutErrors } from './payout.errors';
import { PayoutProcessingService, reservationIsStale } from './payout.processing.service';
import { approve, notifyApproved, notifyRejected, reject } from './payout.service';
import { fail, reversePaid, succeed } from './payout.settlement';
import { lockPayout } from './payout.state';
import type { PayoutOverrideBody } from './payout.validation';

/** Administrator decisions on payouts. Approving and overriding always take a second person. */

const APPROVE_CODE = 'admin:payout:approve';
const OVERRIDE_CODE = 'admin:payout:override';

const driverUserId = async (tx: TransactionClient, driverId: string): Promise<string | null> =>
  (await tx.driverProfile.findUnique({ where: { id: driverId }, select: { userId: true } }))
    ?.userId ?? null;

const auditPayout = async (
  tx: TransactionClient,
  actor: FinanceAdmin,
  entry: {
    eventType: string;
    action: AdminAuditAction;
    permissionCode: string;
    reason: string;
    before: DriverPayout;
    after: DriverPayout;
    outcome?: string;
    approvalId?: string;
  },
): Promise<void> => {
  await AdminAuditService.record(tx, {
    actor: { type: actor.role, userId: actor.userId, sessionId: actor.sessionId ?? null },
    module: 'payout',
    eventType: entry.eventType,
    action: entry.action,
    resourceType: 'DRIVER_PAYOUT',
    resourceId: entry.after.id,
    targetUserId: await driverUserId(tx, entry.after.driverId),
    permissionCode: entry.permissionCode,
    stepUp: actor.stepUp ?? null,
    reason: entry.reason,
    changedFields: ['payoutStatus'],
    before: { payoutStatus: entry.before.payoutStatus },
    after: {
      payoutStatus: entry.after.payoutStatus,
      payoutReference: entry.after.payoutReference,
      amount: toFixedMoney(entry.after.requestedAmount),
      ...(entry.outcome && { outcome: entry.outcome }),
    },
    makerCheckerRequestId: entry.approvalId ?? null,
    requestId: actor.requestId ?? null,
  });
};

const assertApprovable = async (tx: TransactionClient, payout: DriverPayout): Promise<void> => {
  if (payout.payoutStatus !== 'PENDING_REVIEW') {
    throw PayoutErrors.invalidTransition(payout.payoutStatus, 'APPROVED');
  }
  if (payout.operatorReviewRequired && !payout.operatorReviewedAt)
    throw PayoutErrors.operatorReviewPending();
  const driver = await tx.driverProfile.findUniqueOrThrow({
    where: { id: payout.driverId },
    select: { accountStatus: true },
  });
  if (driver.accountStatus !== 'ACTIVE') throw PayoutErrors.driverNotEligible(driver.accountStatus);
  // The money behind it changed: reject it, and the Driver requests what is really due.
  if (await reservationIsStale(tx, payout.id)) throw PayoutErrors.conflict();
};

const requestApproval = async (
  actor: FinanceAdmin,
  payoutId: string,
  reason: string,
): Promise<SubmittedApproval> =>
  prisma.$transaction(async (tx) => {
    const payout = await lockPayout(tx, payoutId);
    await assertApprovable(tx, payout);
    return MakerCheckerService.submit(tx, {
      actionType: 'PAYOUT_APPROVAL',
      subjectType: 'DriverPayout',
      subjectId: payout.id,
      subjectUserId: await driverUserId(tx, payout.driverId),
      subjectVersion: String(payout.version),
      payload: {
        payoutId: payout.id,
        payoutReference: payout.payoutReference,
        amount: toFixedMoney(payout.requestedAmount),
        currency: payout.currency,
      },
      gate: ApprovalGate.evaluate({ actionType: 'PAYOUT_APPROVAL' }),
      reason,
      requestedBy: requestedBy(actor),
      requestId: actor.requestId ?? null,
    });
  });

export const payoutApprovalExecutor: ApprovalExecutor = {
  actionType: 'PAYOUT_APPROVAL',
  checkerRule: APPROVE_CODE,
  makerPermissionCode: APPROVE_CODE,
  stepUpScopes: ['PAYOUT_SETTLEMENT_APPROVAL'],

  async checkStillValid(tx, request) {
    const payout = await lockPayout(tx, request.subjectId);
    if (String(payout.version) !== request.subjectVersion)
      throw approvalError('ADMIN_APPROVAL_STALE');
    await assertApprovable(tx, payout).catch(() => {
      throw approvalError('ADMIN_APPROVAL_STALE');
    });
  },

  async onApproved(tx, request, decider) {
    const payout = await lockPayout(tx, request.subjectId);
    const approved = await approve(tx, payout, decider, request.requestReason);
    await auditPayout(tx, decider, {
      eventType: 'payout.approved',
      action: 'APPROVE',
      permissionCode: APPROVE_CODE,
      reason: request.requestReason,
      before: payout,
      after: approved,
      approvalId: request.id,
    });
    return {
      executionRef: { payoutId: approved.id },
      afterCommit: () => Promise.resolve(notifyApproved(approved)),
    };
  },
};
registerApprovalExecutor(payoutApprovalExecutor);

const rejectPayout = async (
  actor: FinanceAdmin,
  payoutId: string,
  reason: string,
): Promise<DriverPayout> => {
  const rejected = await prisma.$transaction(async (tx) => {
    const payout = await lockPayout(tx, payoutId);
    const result = await reject(tx, payout, actor, reason);
    await auditPayout(tx, actor, {
      eventType: 'payout.rejected',
      action: 'REJECT',
      permissionCode: 'admin:payout:reject',
      reason,
      before: payout,
      after: result,
    });
    return result;
  });
  notifyRejected(rejected);
  return rejected;
};

const retry = (actor: FinanceAdmin, payoutId: string, reason: string): Promise<DriverPayout> =>
  PayoutProcessingService.retry(payoutId, actor, reason, (tx, before, after) =>
    auditPayout(tx, actor, {
      eventType: 'payout.retried',
      action: 'EXECUTE',
      permissionCode: 'admin:payout:retry',
      reason,
      before,
      after,
    }),
  );

/** An uncertain transfer is settled either way; a completed one can only be recorded as returned. */
const assertOverridable = (payout: DriverPayout, outcome: string): void => {
  const allowed =
    payout.payoutStatus === 'REQUIRES_REVIEW' ||
    (payout.payoutStatus === 'SUCCEEDED' && outcome === 'FAILED');
  if (!allowed) throw PayoutErrors.overrideInvalid(payout.payoutStatus, outcome);
};

const requestOverride = async (
  actor: FinanceAdmin,
  payoutId: string,
  dto: PayoutOverrideBody,
): Promise<SubmittedApproval> =>
  prisma.$transaction(async (tx) => {
    const payout = await lockPayout(tx, payoutId);
    assertOverridable(payout, dto.outcome);
    return MakerCheckerService.submit(tx, {
      actionType: 'PAYOUT_OVERRIDE',
      subjectType: 'DriverPayout',
      subjectId: payout.id,
      subjectUserId: await driverUserId(tx, payout.driverId),
      subjectVersion: payout.payoutStatus,
      payload: {
        payoutId: payout.id,
        payoutReference: payout.payoutReference,
        outcome: dto.outcome,
        evidenceReference: dto.evidenceReference,
        amount: toFixedMoney(payout.requestedAmount),
        currency: payout.currency,
      },
      gate: ApprovalGate.evaluate({ actionType: 'PAYOUT_OVERRIDE' }),
      reason: dto.reason,
      requestedBy: requestedBy(actor),
      requestId: actor.requestId ?? null,
    });
  });

const outcomeOf = (payload: unknown): 'SUCCEEDED' | 'FAILED' =>
  (payload as { outcome: 'SUCCEEDED' | 'FAILED' }).outcome;

export const payoutOverrideExecutor: ApprovalExecutor = {
  actionType: 'PAYOUT_OVERRIDE',
  checkerRule: OVERRIDE_CODE,
  makerPermissionCode: OVERRIDE_CODE,
  stepUpScopes: ['PAYOUT_SETTLEMENT_APPROVAL'],

  async checkStillValid(tx, request) {
    const payout = await lockPayout(tx, request.subjectId);
    if (payout.payoutStatus !== request.subjectVersion) throw approvalError('ADMIN_APPROVAL_STALE');
  },

  async onApproved(tx, request, decider) {
    const payout = await lockPayout(tx, request.subjectId);
    const outcome = outcomeOf(request.payload);
    assertOverridable(payout, outcome);
    const reason = request.requestReason;
    const after =
      payout.payoutStatus === 'SUCCEEDED'
        ? await reversePaid(tx, payout, decider, reason)
        : outcome === 'SUCCEEDED'
          ? await succeed(tx, payout, decider, reason)
          : await fail(tx, payout, decider, {
              code: 'CONFIRMED_FAILED',
              reason: 'The transfer did not complete.',
            });
    await auditPayout(tx, decider, {
      eventType: 'payout.overridden',
      action: 'OVERRIDE',
      permissionCode: OVERRIDE_CODE,
      reason,
      before: payout,
      after,
      outcome,
      approvalId: request.id,
    });
    const returned = after.failureCode === TRANSFER_RETURNED;
    return {
      executionRef: { payoutId: after.id, outcome },
      afterCommit: () =>
        Promise.resolve(
          notifyDriver(
            after.driverId,
            outcome === 'SUCCEEDED' ? 'Payout completed' : 'Payout failed',
            outcome === 'SUCCEEDED'
              ? `Your payout ${after.payoutReference} was completed.`
              : `Your payout ${after.payoutReference} ${returned ? 'was returned by the bank' : 'failed'}. The amount is available again.`,
            { payoutId: after.id, status: after.payoutStatus },
          ),
        ),
    };
  },
};
registerApprovalExecutor(payoutOverrideExecutor);

export const PayoutAdminService = { requestApproval, reject: rejectPayout, retry, requestOverride };
