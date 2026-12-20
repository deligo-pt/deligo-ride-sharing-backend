import { randomBytes } from 'node:crypto';
import { type MakerCheckerCloseReason, type MakerCheckerRequest } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { AdminAuditService } from '../admin/admin-audit.service';
import { approvalError } from '../approvals/approval.errors';
import { ApprovalGate } from '../approvals/approval.gate';
import { registerApprovalExecutor } from '../approvals/approval.registry';
import type { ApprovalExecutor, SubmittedApproval } from '../approvals/approval.types';
import { MakerCheckerService } from '../approvals/maker-checker.service';
import { enqueueOutboxEvent } from '../../utils/outbox';
import {
  LEDGER_ACCOUNT_CODES,
  WALLET_ADJUSTMENT_REFERENCE_PREFIX,
  WALLET_CURRENCY,
  WALLET_EVENT_NAMES,
} from './wallet.constant';
import { WalletErrors } from './wallet.errors';
import { money } from './wallet.presenter';
import { WalletService } from './wallet.service';

/**
 * Part 18 §16. Every manual adjustment is a maker-checker request (§26 Q28): the maker records the
 * adjustment as PENDING_APPROVAL, a second administrator approves it, and only then does it post
 * to the ledger through the same atomic movement as every other wallet operation.
 */

const MAKER_CODE = 'admin:financial-adjustment:create';
const CHECKER_CODE = 'admin:financial-adjustment:approve';

export interface AdjustmentRequestInput {
  adjustmentType: 'CREDIT' | 'DEBIT';
  amount: string;
  currency?: string;
  reason: string;
  evidenceReference?: string | null;
  originalTransactionId?: string | null;
}

export interface AdjustmentActor {
  userId: string;
  role: 'ADMIN' | 'SUPER_ADMIN';
  sessionId?: string | null;
  requestId?: string | null;
  stepUp?: { scope: string; verifiedAt: Date } | null;
}

interface AdjustmentPayload {
  adjustmentId: string;
  walletId: string;
  adjustmentType: 'CREDIT' | 'DEBIT';
  amount: string;
  currency: string;
}

const payloadOf = (request: MakerCheckerRequest): AdjustmentPayload =>
  request.payload as unknown as AdjustmentPayload;

const newReference = (): string =>
  `${WALLET_ADJUSTMENT_REFERENCE_PREFIX}-${randomBytes(6).toString('hex').toUpperCase()}`;

const request = async (
  actor: AdjustmentActor,
  walletId: string,
  dto: AdjustmentRequestInput,
  idempotencyKey: string | undefined,
): Promise<SubmittedApproval & { adjustmentReference: string; adjustmentId: string }> => {
  const key = idempotencyKey?.trim();
  if (!key) throw WalletErrors.idempotencyKeyRequired();
  const currency = (dto.currency ?? WALLET_CURRENCY).toUpperCase();
  if (currency !== WALLET_CURRENCY) throw WalletErrors.currencyMismatch();
  const amount = WalletService.parseGross(dto.amount);
  const scopedKey = `wallet-adjustment:${actor.userId}:${key}`;

  const earlier = await prisma.walletAdjustment.findUnique({ where: { idempotencyKey: scopedKey } });
  if (earlier) {
    if (
      earlier.walletId !== walletId ||
      earlier.adjustmentType !== dto.adjustmentType ||
      !earlier.amount.equals(amount)
    ) {
      throw WalletErrors.idempotencyConflict();
    }
    const approval = earlier.makerCheckerRequestId
      ? await prisma.makerCheckerRequest.findUnique({ where: { id: earlier.makerCheckerRequestId } })
      : null;
    if (!approval) throw WalletErrors.adjustmentNotFound();
    return {
      approvalId: approval.id,
      status: approval.status,
      expiresAt: approval.expiresAt,
      payloadHash: approval.payloadHash,
      replayed: true,
      adjustmentReference: earlier.adjustmentReference,
      adjustmentId: earlier.id,
    };
  }

  const wallet = await prisma.wallet.findUnique({ where: { id: walletId } });
  if (!wallet) throw WalletErrors.notFound();
  if (wallet.ownerType !== 'CUSTOMER') {
    throw WalletErrors.adjustmentInvalid('Only a Customer wallet can be adjusted.');
  }
  if (wallet.status === 'CLOSED') throw WalletErrors.notActive(wallet.status);
  if (dto.adjustmentType === 'DEBIT' && wallet.balance.minus(wallet.reservedBalance).lessThan(amount)) {
    throw WalletErrors.insufficientBalance();
  }
  if (dto.originalTransactionId) {
    const original = await prisma.walletTransaction.findUnique({
      where: { id: dto.originalTransactionId },
      select: { walletId: true },
    });
    if (!original || original.walletId !== walletId) throw WalletErrors.originalTransactionInvalid();
  }

  const gate = ApprovalGate.evaluate({ actionType: 'WALLET_MANUAL_ADJUSTMENT' });
  return prisma.$transaction(async (tx) => {
    const adjustment = await tx.walletAdjustment.create({
      data: {
        adjustmentReference: newReference(),
        walletId,
        originalTransactionId: dto.originalTransactionId ?? null,
        adjustmentType: dto.adjustmentType,
        amount,
        currency,
        reason: dto.reason.trim(),
        evidenceReference: dto.evidenceReference?.trim() || null,
        status: 'PENDING_APPROVAL',
        requestedById: actor.userId,
        idempotencyKey: scopedKey,
      },
    });
    const payload: AdjustmentPayload = {
      adjustmentId: adjustment.id,
      walletId,
      adjustmentType: dto.adjustmentType,
      amount: money(amount),
      currency,
    };
    const submitted = await MakerCheckerService.submit(tx, {
      actionType: 'WALLET_MANUAL_ADJUSTMENT',
      subjectType: 'WalletAdjustment',
      subjectId: adjustment.id,
      subjectUserId: wallet.userId,
      payload: { ...payload },
      gate,
      reason: dto.reason,
      requestedBy: {
        userId: actor.userId,
        source: 'ADMIN',
        sessionId: actor.sessionId ?? null,
        stepUp: actor.stepUp ?? null,
      },
      idempotencyKey: scopedKey,
      requestId: actor.requestId ?? null,
    });
    await tx.walletAdjustment.update({
      where: { id: adjustment.id },
      data: { makerCheckerRequestId: submitted.approvalId },
    });
    await AdminAuditService.record(tx, {
      actor: { type: actor.role, userId: actor.userId, sessionId: actor.sessionId ?? null },
      module: 'wallet',
      eventType: WALLET_EVENT_NAMES.ADJUSTMENT_REQUESTED,
      action: 'CREATE',
      resourceType: 'WALLET_ADJUSTMENT',
      resourceId: adjustment.id,
      targetUserId: wallet.userId,
      permissionCode: MAKER_CODE,
      stepUp: actor.stepUp ?? null,
      reason: dto.reason,
      changedFields: ['status'],
      after: {
        status: 'PENDING_APPROVAL',
        adjustmentType: dto.adjustmentType,
        amount: money(amount),
        currency,
        walletReference: wallet.walletReference,
      },
      makerCheckerRequestId: submitted.approvalId,
      requestId: actor.requestId ?? null,
    });
    await enqueueOutboxEvent(tx, {
      eventName: WALLET_EVENT_NAMES.ADJUSTMENT_REQUESTED,
      aggregateType: 'WALLET_ADJUSTMENT',
      aggregateId: adjustment.id,
      actorId: actor.userId,
      payload: {
        adjustmentId: adjustment.id,
        adjustmentReference: adjustment.adjustmentReference,
        walletId,
        adjustmentType: dto.adjustmentType,
        amount: money(amount),
        currency,
      },
    });
    return { ...submitted, adjustmentReference: adjustment.adjustmentReference, adjustmentId: adjustment.id };
  });
};

const stillValid = async (tx: TransactionClient, approval: MakerCheckerRequest): Promise<void> => {
  const payload = payloadOf(approval);
  const adjustment = await tx.walletAdjustment.findUnique({ where: { id: payload.adjustmentId } });
  if (!adjustment || adjustment.status !== 'PENDING_APPROVAL') throw approvalError('ADMIN_APPROVAL_STALE');
  const wallet = await tx.wallet.findUnique({ where: { id: adjustment.walletId } });
  if (!wallet || wallet.status === 'CLOSED') throw approvalError('ADMIN_APPROVAL_STALE');
  if (adjustment.adjustmentType === 'DEBIT' && wallet.balance.minus(wallet.reservedBalance).lessThan(adjustment.amount)) {
    throw approvalError('ADMIN_APPROVAL_STALE');
  }
};

export const walletAdjustmentExecutor: ApprovalExecutor = {
  actionType: 'WALLET_MANUAL_ADJUSTMENT',
  checkerRule: CHECKER_CODE,
  makerPermissionCode: MAKER_CODE,
  stepUpScopes: ['FINANCIAL_ADJUSTMENT'],
  checkStillValid: stillValid,

  async onApproved(tx, approval, decider) {
    const payload = payloadOf(approval);
    const adjustment = await tx.walletAdjustment.findUniqueOrThrow({ where: { id: payload.adjustmentId } });
    if (adjustment.status === 'APPLIED') {
      return { executionRef: { adjustmentId: adjustment.id, walletTransactionId: adjustment.walletTransactionId } };
    }
    const wallet = await WalletService.lockWalletById(tx, adjustment.walletId);
    if (!wallet) throw approvalError('ADMIN_APPROVAL_STALE');

    const credit = adjustment.adjustmentType === 'CREDIT';
    const movement = await WalletService.applyMovement(tx, {
      wallet,
      kind: 'ADMIN',
      type: 'ADJUSTMENT',
      amount: adjustment.amount,
      balanceDelta: credit ? adjustment.amount : adjustment.amount.negated(),
      idempotencyKey: `wallet-adjustment-apply:${adjustment.id}`,
      sourceType: 'FINANCIAL_ADJUSTMENT',
      sourceId: adjustment.id,
      originalTransactionId: adjustment.originalTransactionId,
      description: `Adjustment ${adjustment.adjustmentReference}`,
      initiatedByUserId: approval.requestedByUserId,
      counterAccountCode: LEDGER_ACCOUNT_CODES.FINANCIAL_ADJUSTMENT,
      actorId: decider.userId,
      correlationId: approval.correlationId,
      metadata: { adjustmentReference: adjustment.adjustmentReference },
    });
    const now = new Date();
    await tx.walletAdjustment.update({
      where: { id: adjustment.id },
      data: {
        status: 'APPLIED',
        approvedById: decider.userId,
        approvedAt: now,
        appliedAt: now,
        walletTransactionId: movement.transaction.id,
      },
    });
    await AdminAuditService.record(tx, {
      actor: { type: decider.role, userId: decider.userId, sessionId: decider.sessionId },
      module: 'wallet',
      eventType: WALLET_EVENT_NAMES.ADJUSTMENT_APPROVED,
      action: 'APPROVE',
      resourceType: 'WALLET_ADJUSTMENT',
      resourceId: adjustment.id,
      targetUserId: wallet.userId,
      permissionCode: CHECKER_CODE,
      reason: adjustment.reason,
      changedFields: ['status'],
      before: { status: 'PENDING_APPROVAL' },
      after: { status: 'APPLIED', walletReference: wallet.walletReference },
      makerCheckerRequestId: approval.id,
    });
    await enqueueOutboxEvent(tx, {
      eventName: WALLET_EVENT_NAMES.ADJUSTMENT_APPROVED,
      aggregateType: 'WALLET_ADJUSTMENT',
      aggregateId: adjustment.id,
      actorId: decider.userId,
      payload: {
        adjustmentId: adjustment.id,
        adjustmentReference: adjustment.adjustmentReference,
        walletId: wallet.id,
        walletTransactionId: movement.transaction.id,
        adjustmentType: adjustment.adjustmentType,
        amount: money(adjustment.amount),
        currency: adjustment.currency,
      },
    });
    return {
      executionRef: { adjustmentId: adjustment.id, walletTransactionId: movement.transaction.id },
    };
  },

  async onClosed(tx, approval, reason: MakerCheckerCloseReason) {
    const payload = payloadOf(approval);
    const adjustment = await tx.walletAdjustment.findUnique({ where: { id: payload.adjustmentId } });
    if (!adjustment || adjustment.status !== 'PENDING_APPROVAL') return;
    await tx.walletAdjustment.update({
      where: { id: adjustment.id },
      data: {
        status: reason === 'CHECKER_REJECTED' ? 'REJECTED' : 'CANCELLED',
        failureReason: reason,
      },
    });
  },
};
registerApprovalExecutor(walletAdjustmentExecutor);

export const WalletAdjustmentService = { request };
