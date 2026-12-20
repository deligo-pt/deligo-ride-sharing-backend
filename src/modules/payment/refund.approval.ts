import { Prisma, type MakerCheckerRequest } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { AppError } from '../../utils/errors';
import { roundMoney } from '../../utils/money';
import { approvalError } from '../approvals/approval.errors';
import { ApprovalGate } from '../approvals/approval.gate';
import { registerApprovalExecutor } from '../approvals/approval.registry';
import type { ApprovalExecutor, SubmittedApproval } from '../approvals/approval.types';
import { MakerCheckerService } from '../approvals/maker-checker.service';
import { getPaymentGateway } from './gateway/payment.gateway.registry';
import { PaymentErrors } from './payment.errors';
import type { PaymentActor } from './payment.interface';
import { PaymentMetrics } from './payment.observability';
import { lockPaymentRow } from './payment.state';
import { amountToString, parsePositiveAmount } from './payment.util';
import { idempotencyKeyField, type RefundDto } from './payment.validation';
import {
  dispatchStoredRefund,
  prepareRefund,
  reserveRefundInTx,
  resolveRefundAmount,
  type RefundInstruction,
} from './refund.service';

const MAKER_CODE = 'admin:refund:initiate';
const CHECKER_CODE = 'admin:refund:approve';

interface RefundApprovalPayload {
  paymentId: string;
  /** The amount in full, fixed when the request is made: the checker approves this figure. */
  amount: string;
  currency: string;
  reasonCode: string | null;
  refundId: string | null;
  idempotencyKey: string;
}

interface RefundRequestActor {
  userId: string;
  sessionId?: string | null;
  requestId?: string | null;
  stepUp?: { scope: string; verifiedAt: Date } | null;
}

const payloadOf = (request: MakerCheckerRequest): RefundApprovalPayload =>
  request.payload as unknown as RefundApprovalPayload;

/** An admin refund moves real money, so a retry must be recognisable. The header is the contract; the body field is an equivalent, and the two must agree. */
const requireIdempotencyKey = (headerValue: string | undefined, bodyValue?: string): string => {
  const headerKey = headerValue?.trim() || null;
  if (headerKey !== null && !idempotencyKeyField.safeParse(headerKey).success) {
    throw PaymentErrors.refundIdempotencyKeyRequired();
  }
  if (headerKey !== null && bodyValue && headerKey !== bodyValue) {
    throw PaymentErrors.refundIdempotencyConflict();
  }
  const key = headerKey ?? bodyValue ?? null;
  if (!key) throw PaymentErrors.refundIdempotencyKeyRequired();
  return key;
};

/** The request the same maker already made with this key, if what is being sent is the same. */
const earlierRequest = async (
  makerId: string,
  key: string,
  paymentId: string,
  dto: RefundDto,
): Promise<SubmittedApproval | null> => {
  const earlier = await prisma.makerCheckerRequest.findUnique({
    where: {
      requestedByUserId_idempotencyKey: { requestedByUserId: makerId, idempotencyKey: key },
    },
  });
  if (!earlier) return null;
  const payload = payloadOf(earlier);
  const asked = dto.amount === undefined ? null : parsePositiveAmount(dto.amount);
  const same =
    earlier.actionType === 'REFUND_APPROVAL' &&
    payload.paymentId === paymentId &&
    (dto.amount === undefined || (asked && roundMoney(payload.amount).equals(asked))) &&
    (!dto.currency || dto.currency.toUpperCase() === payload.currency.toUpperCase()) &&
    (!dto.reasonCode || dto.reasonCode === payload.reasonCode) &&
    (!dto.refundId || dto.refundId === payload.refundId);
  if (!same) throw PaymentErrors.refundIdempotencyConflict();
  return {
    approvalId: earlier.id,
    status: earlier.status,
    expiresAt: earlier.expiresAt,
    payloadHash: earlier.payloadHash,
    replayed: true,
  };
};

const request = async (
  actor: RefundRequestActor,
  paymentId: string,
  dto: RefundDto,
  headerKey?: string,
): Promise<SubmittedApproval> => {
  const idempotencyKey = requireIdempotencyKey(headerKey, dto.idempotencyKey);
  const replay = await earlierRequest(actor.userId, idempotencyKey, paymentId, dto);
  if (replay) return replay;

  // Refused now, not when the second administrator opens it.
  const prepared = await prepareRefund({
    paymentId,
    amount: dto.amount,
    currency: dto.currency,
    refundId: dto.refundId ?? null,
    idempotencyKey,
  });
  const amount = resolveRefundAmount(
    prepared.payment,
    prepared.parsedAmount,
    dto.currency,
    prepared.gateway,
  );
  const payload: RefundApprovalPayload = {
    paymentId,
    amount: amountToString(amount),
    currency: prepared.payment.currency,
    reasonCode: dto.reasonCode ?? null,
    refundId: dto.refundId ?? null,
    idempotencyKey,
  };
  const gate = ApprovalGate.evaluate({ actionType: 'REFUND_APPROVAL' });
  return prisma.$transaction((tx) =>
    MakerCheckerService.submit(tx, {
      actionType: 'REFUND_APPROVAL',
      subjectType: 'Payment',
      subjectId: paymentId,
      payload: { ...payload },
      gate,
      reason: dto.reason,
      requestedBy: {
        userId: actor.userId,
        source: 'ADMIN',
        sessionId: actor.sessionId ?? null,
        stepUp: actor.stepUp ?? null,
      },
      idempotencyKey,
      requestId: actor.requestId ?? null,
    }),
  );
};

/** The payment must still be refundable for this amount; otherwise the maker has to ask again. */
const stillRefundable = async (
  tx: TransactionClient,
  approval: MakerCheckerRequest,
): Promise<void> => {
  const payload = payloadOf(approval);
  await lockPaymentRow(tx, payload.paymentId);
  const payment = await tx.payment.findUnique({
    where: { id: payload.paymentId },
    include: { refunds: true },
  });
  if (!payment) throw approvalError('ADMIN_APPROVAL_STALE');
  try {
    resolveRefundAmount(
      payment,
      new Prisma.Decimal(payload.amount),
      payload.currency,
      getPaymentGateway(payment.provider),
    );
  } catch (err) {
    if (err instanceof AppError) throw approvalError('ADMIN_APPROVAL_STALE');
    throw err;
  }
};

export const refundApprovalExecutor: ApprovalExecutor = {
  actionType: 'REFUND_APPROVAL',
  checkerRule: CHECKER_CODE,
  makerPermissionCode: MAKER_CODE,
  stepUpScopes: ['HIGH_VALUE_REFUND_APPROVAL'],
  checkStillValid: stillRefundable,

  async onApproved(tx, approval) {
    const payload = payloadOf(approval);
    if (!approval.requestedByUserId) throw approvalError('ADMIN_APPROVAL_STALE');
    const maker = await tx.user.findUniqueOrThrow({
      where: { id: approval.requestedByUserId },
      select: { role: true },
    });
    // The refund is the maker's act, authorised by the checker: it is audited under the maker with
    // the approval linked, and the engine audits the approval itself.
    const actor: PaymentActor = {
      userId: approval.requestedByUserId,
      role: maker.role,
      requestId: approval.requestId,
      correlationId: approval.correlationId,
      stepUp:
        approval.requesterStepUpScope && approval.requesterStepUpVerifiedAt
          ? { scope: approval.requesterStepUpScope, verifiedAt: approval.requesterStepUpVerifiedAt }
          : null,
    };
    const instruction: RefundInstruction = {
      paymentId: payload.paymentId,
      amount: payload.amount,
      currency: payload.currency,
      reasonCode: payload.reasonCode,
      refundId: payload.refundId,
      idempotencyKey: payload.idempotencyKey,
      initiatedBy: approval.requestedByUserId,
      actor,
      adminAudit: { reason: approval.requestReason, makerCheckerRequestId: approval.id },
      correlationId: approval.correlationId,
    };
    const prepared = await prepareRefund(instruction, tx);
    const reserved = await reserveRefundInTx(tx, prepared, instruction);
    return {
      executionRef: { refundId: reserved.refund.id, paymentId: payload.paymentId },
      afterCommit: async (): Promise<void> => {
        if (reserved.replay) return;
        PaymentMetrics.increment('refundsRequested');
        await dispatchStoredRefund(reserved.refund.id, {
          actor,
          correlationId: approval.correlationId,
        });
      },
    };
  },
};
registerApprovalExecutor(refundApprovalExecutor);

export const PaymentRefundApprovalService = { request };
