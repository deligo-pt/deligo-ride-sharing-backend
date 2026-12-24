import type {
  AdminAuditAction,
  OperatorCommercialAgreement,
  OperatorFinancialHold,
  OperatorSettlement,
  OperatorSettlementAdjustment,
  OperatorSettlementConfiguration,
  OperatorSettlementDestination,
} from '@prisma/client';
import { Prisma } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { config } from '../../config';
import { toFixedMoney } from '../../utils/money';
import { AdminAuditService } from '../admin/admin-audit.service';
import { approvalError } from '../approvals/approval.errors';
import { ApprovalGate } from '../approvals/approval.gate';
import { registerApprovalExecutor } from '../approvals/approval.registry';
import type { ApprovalExecutor, SubmittedApproval } from '../approvals/approval.types';
import { MakerCheckerService } from '../approvals/maker-checker.service';
import { requestedBy, type FinanceAdmin } from '../earning/earning.approval';
import { financeReference } from '../earning/earning.state';
import { OperatorAdjustmentService } from './adjustment.service';
import { OperatorAgreementService } from './agreement.service';
import { OperatorConfigurationService } from './configuration.service';
import { OperatorDestinationService, type DestinationDecision } from './destination.service';
import { OperatorHoldService } from './hold.service';
import {
  ADJUSTMENT_SIGN,
  OPERATOR_FINANCE_CURRENCY,
  REFERENCE_PREFIX,
} from './operator-finance.constant';
import { OperatorFinanceErrors } from './operator-finance.errors';
import { announce } from './operator-finance.notification';
import { lockOperatorPayable, lockSettlement, payableOf } from './operator-finance.state';
import type {
  AdjustmentBody,
  AgreementBody,
  ConfigurationBody,
  HoldBody,
} from './operator-finance.validation';
import { OperatorSettlementProcessingService } from './settlement.processing.service';
import { OperatorSettlementService, configurationOf, requiredApproval } from './settlement.service';

/** What administrators do with Operator money. Every action is audited; the risky ones need two people. */

const CODE = {
  AGREEMENT_MANAGE: 'admin:operator-agreement:manage',
  AGREEMENT_APPROVE: 'admin:operator-agreement:approve',
  ADJUST_CREATE: 'admin:financial-adjustment:create',
  ADJUST_APPROVE: 'admin:financial-adjustment:approve',
  HOLD_CREATE: 'admin:operator-hold:create',
  HOLD_RELEASE: 'admin:operator-hold:release',
  SETTLEMENT_APPROVE: 'admin:settlement:approve',
  SETTLEMENT_REJECT: 'admin:settlement:reject',
  SETTLEMENT_RETRY: 'admin:settlement:retry',
  CONFIGURATION: 'admin:settlement-config:manage',
  DESTINATION: 'admin:settlement-destination:verify',
} as const;

const operatorUserId = async (tx: TransactionClient, operatorId: string): Promise<string | null> =>
  (await tx.tvdeOperator.findUnique({ where: { id: operatorId }, select: { userId: true } }))
    ?.userId ?? null;

const audit = async (
  tx: TransactionClient,
  actor: FinanceAdmin,
  entry: {
    eventType: string;
    action: AdminAuditAction;
    operatorId: string;
    resourceId: string;
    permissionCode: string;
    reason?: string;
    before?: Record<string, unknown>;
    after: Record<string, unknown>;
    approvalId?: string;
  },
): Promise<void> => {
  const { operatorId, approvalId, ...rest } = entry;
  await AdminAuditService.record(tx, {
    ...rest,
    actor: { type: actor.role, userId: actor.userId, sessionId: actor.sessionId ?? null },
    module: 'operator-finance',
    resourceType: 'OPERATOR_FINANCE',
    targetUserId: await operatorUserId(tx, operatorId),
    stepUp: actor.stepUp ?? null,
    changedFields: Object.keys(entry.after),
    makerCheckerRequestId: approvalId ?? null,
    requestId: actor.requestId ?? null,
  });
};

const stale = (): never => {
  throw approvalError('ADMIN_APPROVAL_STALE');
};

// ------------------------------------------------------------------------- agreements (§5, §14)

const agreementSummary = (agreement: OperatorCommercialAgreement): Record<string, unknown> => ({
  status: agreement.agreementStatus,
  version: agreement.version,
});

const auditAgreement = (
  tx: TransactionClient,
  actor: FinanceAdmin,
  event: string,
  agreement: OperatorCommercialAgreement,
  extra: { action?: AdminAuditAction; reason?: string; code?: string; approvalId?: string } = {},
): Promise<void> =>
  audit(tx, actor, {
    eventType: `operator_finance.agreement.${event}`,
    action: extra.action ?? 'STATUS_CHANGE',
    operatorId: agreement.operatorId,
    resourceId: agreement.id,
    permissionCode: extra.code ?? CODE.AGREEMENT_MANAGE,
    reason: extra.reason,
    after: agreementSummary(agreement),
    approvalId: extra.approvalId,
  });

const createAgreement = (
  actor: FinanceAdmin,
  operatorId: string,
  dto: AgreementBody,
): Promise<OperatorCommercialAgreement> =>
  prisma.$transaction(async (tx) => {
    const agreement = await OperatorAgreementService.create(tx, actor, operatorId, dto);
    await auditAgreement(tx, actor, 'created', agreement, {
      action: 'CREATE',
      reason: dto.reason,
    });
    return agreement;
  });

const createAgreementVersion = (
  actor: FinanceAdmin,
  agreementId: string,
  dto: AgreementBody,
): Promise<OperatorCommercialAgreement> =>
  prisma.$transaction(async (tx) => {
    const agreement = await OperatorAgreementService.createVersion(tx, actor, agreementId, dto);
    await auditAgreement(tx, actor, 'version_created', agreement, {
      action: 'CREATE',
      reason: dto.reason,
    });
    return agreement;
  });

/** Asks a second administrator to put it in force, or does so directly where that is configured. */
const submitAgreement = async (
  actor: FinanceAdmin,
  agreementId: string,
  reason: string,
): Promise<{ agreement: OperatorCommercialAgreement; approval: SubmittedApproval | null }> => {
  const result = await prisma.$transaction(async (tx) => {
    const draft = await OperatorAgreementService.lock(tx, agreementId);
    if (draft.agreementStatus !== 'DRAFT') {
      throw OperatorFinanceErrors.agreementTransition(draft.agreementStatus, 'PENDING_APPROVAL');
    }
    await OperatorAgreementService.assertActivatable(tx, draft);
    if (!config.operatorFinance.agreementApprovalRequired) {
      const agreement = await OperatorAgreementService.activate(tx, draft, actor, reason);
      await auditAgreement(tx, actor, 'activated', agreement, { reason });
      return { agreement, approval: null };
    }
    const agreement = await OperatorAgreementService.change(
      tx,
      draft,
      'PENDING_APPROVAL',
      actor,
      reason,
    );
    const approval = await MakerCheckerService.submit(tx, {
      actionType: 'OPERATOR_AGREEMENT_APPROVAL',
      subjectType: 'OperatorCommercialAgreement',
      subjectId: agreement.id,
      subjectUserId: await operatorUserId(tx, agreement.operatorId),
      subjectVersion: String(agreement.version),
      payload: {
        agreementId: agreement.id,
        operatorId: agreement.operatorId,
        agreementType: agreement.agreementType,
        version: agreement.version,
        platformCommissionType: agreement.platformCommissionType,
        platformCommissionValue: agreement.platformCommissionValue?.toString() ?? null,
        operatorShareType: agreement.operatorShareType,
        operatorShareValue: agreement.operatorShareValue?.toString() ?? null,
        fixedServiceFee: toFixedMoney(agreement.fixedServiceFee),
      },
      gate: ApprovalGate.evaluate({ actionType: 'OPERATOR_AGREEMENT_APPROVAL' }),
      reason,
      requestedBy: requestedBy(actor),
      requestId: actor.requestId ?? null,
    });
    await auditAgreement(tx, actor, 'submitted', agreement, {
      reason,
      approvalId: approval.approvalId,
    });
    return { agreement, approval };
  });
  if (!result.approval) OperatorAgreementService.notify(result.agreement);
  return result;
};

export const agreementApprovalExecutor: ApprovalExecutor = {
  actionType: 'OPERATOR_AGREEMENT_APPROVAL',
  checkerRule: CODE.AGREEMENT_APPROVE,
  makerPermissionCode: CODE.AGREEMENT_MANAGE,
  stepUpScopes: ['PAYOUT_SETTLEMENT_APPROVAL'],

  async checkStillValid(tx, request) {
    const agreement = await OperatorAgreementService.lock(tx, request.subjectId);
    if (agreement.agreementStatus !== 'PENDING_APPROVAL') stale();
    await OperatorAgreementService.assertActivatable(tx, agreement).catch(stale);
  },

  async onApproved(tx, request, decider) {
    const pending = await OperatorAgreementService.lock(tx, request.subjectId);
    const agreement = await OperatorAgreementService.activate(
      tx,
      pending,
      decider,
      request.requestReason,
    );
    await auditAgreement(tx, decider, 'approved', agreement, {
      action: 'APPROVE',
      code: CODE.AGREEMENT_APPROVE,
      reason: request.requestReason,
      approvalId: request.id,
    });
    return {
      executionRef: { agreementId: agreement.id },
      afterCommit: () => Promise.resolve(OperatorAgreementService.notify(agreement)),
    };
  },

  async onClosed(tx, request, reason, deciderUserId) {
    const agreement = await OperatorAgreementService.lock(tx, request.subjectId);
    if (agreement.agreementStatus !== 'PENDING_APPROVAL') return;
    const actor = { userId: deciderUserId, role: deciderUserId ? 'ADMIN' : 'SYSTEM' };
    await OperatorAgreementService.change(tx, agreement, 'DRAFT', actor, reason);
  },
};
registerApprovalExecutor(agreementApprovalExecutor);

const changeAgreement = async (
  actor: FinanceAdmin,
  agreementId: string,
  action: 'suspend' | 'resume' | 'terminate',
  reason: string,
): Promise<OperatorCommercialAgreement> => {
  const agreement = await prisma.$transaction(async (tx) => {
    const changed = await OperatorAgreementService[action](tx, agreementId, actor, reason);
    await auditAgreement(tx, actor, action, changed, { reason });
    return changed;
  });
  OperatorAgreementService.notify(agreement);
  return agreement;
};

// --------------------------------------------------------------- configuration and destinations

const configure = (
  actor: FinanceAdmin,
  operatorId: string,
  dto: ConfigurationBody,
): Promise<OperatorSettlementConfiguration> =>
  prisma.$transaction(async (tx) => {
    const { configuration, previous } = await OperatorConfigurationService.replace(
      tx,
      actor,
      operatorId,
      dto,
    );
    const summary = (row: OperatorSettlementConfiguration): Record<string, unknown> => ({
      settlementFrequency: row.settlementFrequency,
      automaticSettlement: row.automaticSettlement,
      approvalRequired: row.approvalRequired,
      amount: toFixedMoney(row.minimumSettlementAmount),
    });
    await audit(tx, actor, {
      eventType: 'operator_finance.configuration.changed',
      action: 'UPDATE',
      operatorId,
      resourceId: configuration.id,
      permissionCode: CODE.CONFIGURATION,
      reason: dto.reason,
      before: previous ? summary(previous) : undefined,
      after: summary(configuration),
    });
    return configuration;
  });

const DECISION_ACTION: Record<DestinationDecision, AdminAuditAction> = {
  VERIFIED: 'VERIFY',
  REJECTED: 'REJECT',
  SUSPENDED: 'STATUS_CHANGE',
};

const decideDestination = async (
  actor: FinanceAdmin,
  destinationId: string,
  to: DestinationDecision,
  reason: string,
): Promise<OperatorSettlementDestination> => {
  const destination = await prisma.$transaction(async (tx) => {
    const { before, after } = await OperatorDestinationService.decide(
      tx,
      destinationId,
      to,
      actor,
      reason,
    );
    await audit(tx, actor, {
      eventType: `operator_finance.destination.${to.toLowerCase()}`,
      action: DECISION_ACTION[to],
      operatorId: after.operatorId,
      resourceId: after.id,
      permissionCode: CODE.DESTINATION,
      reason,
      before: { status: before.verificationStatus },
      after: { status: after.verificationStatus },
    });
    return after;
  });
  OperatorDestinationService.notifyDecision(destination);
  return destination;
};

// --------------------------------------------------------------------------------- holds (§11.2)

const HOLD_SUBJECT = 'OperatorFinancialHold';

const holdSummary = (hold: OperatorFinancialHold): Record<string, unknown> => ({
  status: hold.status,
  holdType: hold.holdType,
  ...(hold.amount && { amount: toFixedMoney(hold.amount) }),
});

const createHold = async (
  actor: FinanceAdmin,
  operatorId: string,
  dto: HoldBody,
): Promise<OperatorFinancialHold> => {
  const hold = await prisma.$transaction(async (tx) => {
    if ((await tx.tvdeOperator.count({ where: { id: operatorId } })) === 0) {
      throw OperatorFinanceErrors.operatorNotFound();
    }
    const created = await OperatorHoldService.create(tx, operatorId, dto, actor);
    await audit(tx, actor, {
      eventType: 'operator_finance.hold.created',
      action: 'CREATE',
      operatorId,
      resourceId: created.id,
      permissionCode: CODE.HOLD_CREATE,
      reason: dto.reason,
      after: holdSummary(created),
    });
    return created;
  });
  OperatorHoldService.notify(hold);
  return hold;
};

const requestHoldRelease = (
  actor: FinanceAdmin,
  operatorId: string,
  holdId: string,
  reason: string,
): Promise<SubmittedApproval> =>
  prisma.$transaction(async (tx) => {
    const hold = await OperatorHoldService.find(tx, operatorId, holdId);
    if (hold.status !== 'ACTIVE') throw OperatorFinanceErrors.holdReleased();
    const approval = await MakerCheckerService.submit(tx, {
      actionType: 'FINANCIAL_HOLD_RELEASE',
      subjectType: HOLD_SUBJECT,
      subjectId: hold.id,
      subjectUserId: await operatorUserId(tx, operatorId),
      payload: {
        holdId: hold.id,
        operatorId,
        holdType: hold.holdType,
        amount: hold.amount ? toFixedMoney(hold.amount) : null,
        operatorRevenueId: hold.operatorRevenueId,
      },
      gate: ApprovalGate.evaluate({ actionType: 'FINANCIAL_HOLD_RELEASE' }),
      reason,
      requestedBy: requestedBy(actor),
      requestId: actor.requestId ?? null,
    });
    await audit(tx, actor, {
      eventType: 'operator_finance.hold.release_requested',
      action: 'UPDATE',
      operatorId,
      resourceId: hold.id,
      permissionCode: CODE.HOLD_RELEASE,
      reason,
      after: holdSummary(hold),
      approvalId: approval.approvalId,
    });
    return approval;
  });

const activeHold = async (
  tx: TransactionClient,
  holdId: string,
): Promise<OperatorFinancialHold> => {
  const seen = await tx.operatorFinancialHold.findUnique({
    where: { id: holdId },
    select: { operatorId: true },
  });
  if (!seen) return stale();
  const hold = await OperatorHoldService.find(tx, seen.operatorId, holdId);
  return hold.status === 'ACTIVE' ? hold : stale();
};

export const holdReleaseExecutor: ApprovalExecutor = {
  actionType: 'FINANCIAL_HOLD_RELEASE',
  subjectType: HOLD_SUBJECT,
  checkerRule: CODE.HOLD_RELEASE,
  makerPermissionCode: CODE.HOLD_RELEASE,
  stepUpScopes: ['PAYOUT_SETTLEMENT_APPROVAL'],

  async checkStillValid(tx, request) {
    await activeHold(tx, request.subjectId);
  },

  async onApproved(tx, request, decider) {
    const hold = await activeHold(tx, request.subjectId);
    const released = await OperatorHoldService.release(
      tx,
      hold,
      { userId: request.requestedByUserId, role: 'ADMIN' },
      request.requestReason,
      decider.userId,
    );
    await audit(tx, decider, {
      eventType: 'operator_finance.hold.released',
      action: 'APPROVE',
      operatorId: hold.operatorId,
      resourceId: hold.id,
      permissionCode: CODE.HOLD_RELEASE,
      reason: request.requestReason,
      before: holdSummary(hold),
      after: holdSummary(released),
      approvalId: request.id,
    });
    return {
      executionRef: { holdId: hold.id },
      afterCommit: () => Promise.resolve(OperatorHoldService.notify(released)),
    };
  },
};
registerApprovalExecutor(holdReleaseExecutor);

// ----------------------------------------------------------------------- adjustments (§8.2, §20.5)

const adjustmentSummary = (row: OperatorSettlementAdjustment): Record<string, unknown> => ({
  status: row.status,
  reference: row.adjustmentReference,
  adjustmentType: row.adjustmentType,
  amount: toFixedMoney(row.amount),
});

const { adjustmentInvalid } = OperatorFinanceErrors;

/** The signed amount and the records an adjustment refers to, checked against current state. */
const resolveAdjustment = async (
  tx: TransactionClient,
  operatorId: string,
  dto: AdjustmentBody,
): Promise<{ amount: Prisma.Decimal; settlementId: string | null }> => {
  const { adjustmentType: type, operatorRevenueId, settlementId } = dto;
  if (type === 'SETTLEMENT_REVERSAL') {
    const settlement = await tx.operatorSettlement.findFirst({
      where: { id: settlementId, operatorId },
    });
    if (!settlement) throw OperatorFinanceErrors.settlementNotFound();
    if (settlement.settlementStatus !== 'SUCCEEDED') {
      throw adjustmentInvalid('Only a completed settlement can be reversed.');
    }
    const reversed = await tx.operatorSettlementAdjustment.count({
      where: {
        settlementId,
        adjustmentType: type,
        status: { in: ['PENDING_APPROVAL', 'APPLIED'] },
      },
    });
    if (reversed > 0) throw adjustmentInvalid('This settlement was already reversed.');
    return { amount: settlement.settlementAmount, settlementId: settlement.id };
  }
  const revenue = operatorRevenueId
    ? await tx.operatorRevenue.findFirst({ where: { id: operatorRevenueId, operatorId } })
    : null;
  if (operatorRevenueId && !revenue) throw OperatorFinanceErrors.revenueNotFound();
  if (revenue?.revenueStatus === 'REVERSED') {
    throw adjustmentInvalid('A reversed revenue cannot be adjusted.');
  }
  if (type === 'REVENUE_REVERSAL') {
    const payable = payableOf(revenue!);
    if (payable.isZero()) throw adjustmentInvalid('There is nothing left to reverse.');
    return { amount: payable.negated(), settlementId: null };
  }
  const amount = new Prisma.Decimal(dto.amount!).times(ADJUSTMENT_SIGN[type]);
  if (revenue && payableOf(revenue).plus(amount).isNegative()) {
    throw adjustmentInvalid('The adjustment is larger than the revenue.');
  }
  return { amount, settlementId: null };
};

export interface AdjustmentApproval extends SubmittedApproval {
  adjustmentId: string;
  adjustmentReference: string;
}

const requestAdjustment = async (
  actor: FinanceAdmin,
  operatorId: string,
  dto: AdjustmentBody,
  key: string,
): Promise<AdjustmentApproval> =>
  prisma.$transaction(async (tx) => {
    if ((await tx.tvdeOperator.count({ where: { id: operatorId } })) === 0) {
      throw OperatorFinanceErrors.operatorNotFound();
    }
    await lockOperatorPayable(tx, operatorId);
    const idempotencyKey = `operator-adjustment:${actor.userId}:${key}`;
    const earlier = await tx.operatorSettlementAdjustment.findUnique({ where: { idempotencyKey } });
    if (earlier) return replayAdjustment(tx, earlier, operatorId, dto);

    const { amount, settlementId } = await resolveAdjustment(tx, operatorId, dto);
    const adjustment = await tx.operatorSettlementAdjustment.create({
      data: {
        adjustmentReference: financeReference(REFERENCE_PREFIX.ADJUSTMENT),
        operatorId,
        operatorRevenueId: dto.operatorRevenueId ?? null,
        settlementId,
        adjustmentType: dto.adjustmentType,
        amount,
        currency: OPERATOR_FINANCE_CURRENCY,
        reason: dto.reason,
        description: dto.description ?? null,
        reference: dto.reference ?? null,
        createdBy: actor.userId,
        idempotencyKey,
      },
    });
    const approval = await MakerCheckerService.submit(tx, {
      actionType: 'OPERATOR_FINANCIAL_ADJUSTMENT',
      subjectType: 'OperatorSettlementAdjustment',
      subjectId: adjustment.id,
      subjectUserId: await operatorUserId(tx, operatorId),
      payload: {
        adjustmentId: adjustment.id,
        operatorId,
        operatorRevenueId: adjustment.operatorRevenueId,
        settlementId,
        adjustmentType: adjustment.adjustmentType,
        amount: toFixedMoney(amount),
        currency: adjustment.currency,
      },
      gate: ApprovalGate.evaluate({ actionType: 'OPERATOR_FINANCIAL_ADJUSTMENT' }),
      reason: dto.reason,
      requestedBy: requestedBy(actor),
      idempotencyKey,
      requestId: actor.requestId ?? null,
    });
    await audit(tx, actor, {
      eventType: 'operator_finance.adjustment.requested',
      action: 'CREATE',
      operatorId,
      resourceId: adjustment.id,
      permissionCode: CODE.ADJUST_CREATE,
      reason: dto.reason,
      after: adjustmentSummary(adjustment),
      approvalId: approval.approvalId,
    });
    return {
      ...approval,
      adjustmentId: adjustment.id,
      adjustmentReference: adjustment.adjustmentReference,
    };
  });

const replayAdjustment = async (
  tx: TransactionClient,
  earlier: OperatorSettlementAdjustment,
  operatorId: string,
  dto: AdjustmentBody,
): Promise<AdjustmentApproval> => {
  const same =
    earlier.operatorId === operatorId &&
    earlier.adjustmentType === dto.adjustmentType &&
    earlier.operatorRevenueId === (dto.operatorRevenueId ?? null) &&
    earlier.settlementId === (dto.settlementId ?? null) &&
    (!dto.amount || earlier.amount.abs().equals(dto.amount));
  if (!same) throw OperatorFinanceErrors.idempotencyConflict();
  const approval = await tx.makerCheckerRequest.findFirstOrThrow({
    where: { actionType: 'OPERATOR_FINANCIAL_ADJUSTMENT', subjectId: earlier.id },
    orderBy: { requestedAt: 'desc' },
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
};

const pendingAdjustment = async (
  tx: TransactionClient,
  adjustmentId: string,
): Promise<OperatorSettlementAdjustment> => {
  const seen = await tx.operatorSettlementAdjustment.findUnique({
    where: { id: adjustmentId },
    select: { operatorId: true },
  });
  if (!seen) return stale();
  await lockOperatorPayable(tx, seen.operatorId);
  const adjustment = await tx.operatorSettlementAdjustment.findUniqueOrThrow({
    where: { id: adjustmentId },
  });
  return adjustment.status === 'PENDING_APPROVAL' ? adjustment : stale();
};

export const operatorAdjustmentExecutor: ApprovalExecutor = {
  actionType: 'OPERATOR_FINANCIAL_ADJUSTMENT',
  checkerRule: CODE.ADJUST_APPROVE,
  makerPermissionCode: CODE.ADJUST_CREATE,
  stepUpScopes: ['FINANCIAL_ADJUSTMENT'],

  async checkStillValid(tx, request) {
    const adjustment = await pendingAdjustment(tx, request.subjectId);
    if (!adjustment.operatorRevenueId) return;
    const revenue = await tx.operatorRevenue.findUniqueOrThrow({
      where: { id: adjustment.operatorRevenueId },
    });
    const after = payableOf(revenue).plus(adjustment.amount);
    // A reversal must still cover exactly what is left; anything else must not overdraw it.
    if (
      revenue.revenueStatus === 'REVERSED' ||
      after.isNegative() ||
      (adjustment.adjustmentType === 'REVENUE_REVERSAL' && !after.isZero())
    ) {
      stale();
    }
  },

  async onApproved(tx, request, decider) {
    const pending = await pendingAdjustment(tx, request.subjectId);
    const applied = await OperatorAdjustmentService.apply(tx, pending, decider);
    await audit(tx, decider, {
      eventType: 'operator_finance.adjustment.approved',
      action: 'APPROVE',
      operatorId: pending.operatorId,
      resourceId: pending.id,
      permissionCode: CODE.ADJUST_APPROVE,
      reason: pending.reason,
      before: adjustmentSummary(pending),
      after: adjustmentSummary(applied.adjustment),
      approvalId: request.id,
    });
    return {
      executionRef: { adjustmentId: pending.id },
      afterCommit: () => {
        applied.cancelled.forEach(announce);
        OperatorAdjustmentService.notify(applied);
        return Promise.resolve();
      },
    };
  },

  async onClosed(tx, request, reason) {
    await tx.operatorSettlementAdjustment.updateMany({
      where: { id: request.subjectId, status: 'PENDING_APPROVAL' },
      data: { status: reason === 'CHECKER_REJECTED' ? 'REJECTED' : 'CANCELLED' },
    });
  },
};
registerApprovalExecutor(operatorAdjustmentExecutor);

// ----------------------------------------------------------------------------- settlements (§14)

const settlementSummary = (settlement: OperatorSettlement): Record<string, unknown> => ({
  status: settlement.settlementStatus,
  reference: settlement.settlementReference,
  amount: toFixedMoney(settlement.settlementAmount),
});

const auditSettlement = (
  tx: TransactionClient,
  actor: FinanceAdmin,
  entry: {
    event: string;
    action: AdminAuditAction;
    permissionCode: string;
    reason: string;
    before: OperatorSettlement;
    after: OperatorSettlement;
    approvalId?: string;
  },
): Promise<void> =>
  audit(tx, actor, {
    eventType: `operator_finance.settlement.${entry.event}`,
    action: entry.action,
    operatorId: entry.after.operatorId,
    resourceId: entry.after.id,
    permissionCode: entry.permissionCode,
    reason: entry.reason,
    before: settlementSummary(entry.before),
    after: settlementSummary(entry.after),
    approvalId: entry.approvalId,
  });

/** The approval is bound to this version and this calculation (§14.1). */
const versionOf = (settlement: OperatorSettlement): string =>
  `${settlement.version}:${settlement.snapshotHash}`;

const requestSettlementApproval = (
  actor: FinanceAdmin,
  settlementId: string,
  reason: string,
): Promise<SubmittedApproval> =>
  prisma.$transaction(async (tx) => {
    const settlement = await lockSettlement(tx, settlementId);
    await OperatorSettlementService.assertApprovable(tx, settlement);
    const approval = await MakerCheckerService.submit(tx, {
      actionType: 'SETTLEMENT_APPROVAL',
      subjectType: 'OperatorSettlement',
      subjectId: settlement.id,
      subjectUserId: await operatorUserId(tx, settlement.operatorId),
      subjectVersion: versionOf(settlement),
      payload: {
        settlementId: settlement.id,
        settlementReference: settlement.settlementReference,
        amount: toFixedMoney(settlement.settlementAmount),
        currency: settlement.currency,
        requiredApproval: requiredApproval(
          settlement.settlementAmount,
          configurationOf(settlement),
        ),
      },
      gate: ApprovalGate.evaluate({ actionType: 'SETTLEMENT_APPROVAL' }),
      reason,
      requestedBy: requestedBy(actor),
      requestId: actor.requestId ?? null,
    });
    await auditSettlement(tx, actor, {
      event: 'approval_requested',
      action: 'UPDATE',
      permissionCode: CODE.SETTLEMENT_APPROVE,
      reason,
      before: settlement,
      after: settlement,
      approvalId: approval.approvalId,
    });
    return approval;
  });

export const settlementApprovalExecutor: ApprovalExecutor = {
  actionType: 'SETTLEMENT_APPROVAL',
  checkerRule: CODE.SETTLEMENT_APPROVE,
  makerPermissionCode: CODE.SETTLEMENT_APPROVE,
  stepUpScopes: ['PAYOUT_SETTLEMENT_APPROVAL'],

  async checkStillValid(tx, request) {
    const settlement = await lockSettlement(tx, request.subjectId);
    if (versionOf(settlement) !== request.subjectVersion) stale();
    await OperatorSettlementService.assertApprovable(tx, settlement).catch(stale);
  },

  async onApproved(tx, request, decider) {
    const settlement = await lockSettlement(tx, request.subjectId);
    const required = requiredApproval(settlement.settlementAmount, configurationOf(settlement));
    if (required === 'SUPER_ADMIN' && decider.role !== 'SUPER_ADMIN') {
      throw approvalError(
        'ADMIN_APPROVAL_NOT_ELIGIBLE',
        'Only a Super Admin may approve this settlement.',
      );
    }
    const approved = await OperatorSettlementService.approve(
      tx,
      settlement,
      decider,
      request.requestReason,
    );
    await auditSettlement(tx, decider, {
      event: 'approved',
      action: 'APPROVE',
      permissionCode: CODE.SETTLEMENT_APPROVE,
      reason: request.requestReason,
      before: settlement,
      after: approved,
      approvalId: request.id,
    });
    return {
      executionRef: { settlementId: approved.id },
      afterCommit: () => Promise.resolve(announce(approved)),
    };
  },
};
registerApprovalExecutor(settlementApprovalExecutor);

const rejectSettlement = async (
  actor: FinanceAdmin,
  settlementId: string,
  reason: string,
): Promise<OperatorSettlement> => {
  const rejected = await prisma.$transaction(async (tx) => {
    const before = await lockSettlement(tx, settlementId);
    const after = await OperatorSettlementService.reject(tx, before, actor, reason);
    await auditSettlement(tx, actor, {
      event: 'rejected',
      action: 'REJECT',
      permissionCode: CODE.SETTLEMENT_REJECT,
      reason,
      before,
      after,
    });
    return after;
  });
  announce(rejected);
  return rejected;
};

const retrySettlement = (
  actor: FinanceAdmin,
  settlementId: string,
  reason: string,
): Promise<OperatorSettlement> =>
  OperatorSettlementProcessingService.retry(settlementId, actor, reason, (tx, before, after) =>
    auditSettlement(tx, actor, {
      event: 'retried',
      action: 'EXECUTE',
      permissionCode: CODE.SETTLEMENT_RETRY,
      reason,
      before,
      after,
    }),
  );

export const OperatorFinanceAdminService = {
  createAgreement,
  createAgreementVersion,
  submitAgreement,
  changeAgreement,
  configure,
  decideDestination,
  createHold,
  requestHoldRelease,
  requestAdjustment,
  requestSettlementApproval,
  rejectSettlement,
  retrySettlement,
};
