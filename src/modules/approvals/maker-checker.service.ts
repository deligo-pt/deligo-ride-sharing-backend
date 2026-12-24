import { createHash, randomUUID } from 'node:crypto';
import {
  Prisma,
  type MakerCheckerActionType,
  type MakerCheckerCloseReason,
  type MakerCheckerRequest,
  type MakerCheckerStatus,
} from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { AppError } from '../../utils/errors';
import { enqueueOutboxEvent } from '../../utils/outbox';
import { AdminAuditService, assertValidAuditReason } from '../admin/admin-audit.service';
import { registerAuditProjection } from '../admin/admin-audit.projection';
import { getEffectivePermissionRisk } from '../admin/admin-permission.registry';
import { ConfigProvider } from '../settings/config.provider';
import { approvalError } from './approval.errors';
import { approvalExecutor } from './approval.registry';
import {
  SUPER_ADMIN_CHECKER,
  type ApprovalActorContext,
  type ApprovalDecider,
  type ApprovalOutcome,
  type SubmitApprovalInput,
  type SubmittedApproval,
} from './approval.types';

/**
 * The only approval record and state machine (Admin & Super Admin spec 5, ADR-006). A gated action
 * does nothing until a second eligible administrator approves exactly what the maker submitted.
 * Self-approval is refused here and again by the database.
 */

const RESOURCE = 'MakerCheckerRequest';
registerAuditProjection(
  RESOURCE,
  ['actionType', 'status', 'closeReason', 'subjectType', 'subjectId'].map((path) => ({
    path,
    masking: 'NONE' as const,
  })),
);

const canonical = (value: unknown): string => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  return `{${Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
    .join(',')}}`;
};

export const approvalPayloadHash = (input: {
  actionType: MakerCheckerActionType;
  subjectType: string;
  subjectId: string;
  subjectVersion?: string | null;
  payload: unknown;
}): string =>
  createHash('sha256')
    .update(
      canonical({
        actionType: input.actionType,
        subjectType: input.subjectType,
        subjectId: input.subjectId,
        subjectVersion: input.subjectVersion ?? null,
        payload: input.payload,
      }),
    )
    .digest('hex');

const superAdminOnly = (rule: string): boolean =>
  rule === SUPER_ADMIN_CHECKER || getEffectivePermissionRisk(rule).superAdminOnly;

/** Administrators who satisfy `checkerRule` right now. SUPER_ADMIN holds every code. */
const eligibleWhere = (checkerRule: string): Prisma.UserWhereInput => ({
  status: 'ACTIVE',
  isDeleted: false,
  OR: [
    { role: 'SUPER_ADMIN' },
    ...(superAdminOnly(checkerRule)
      ? []
      : [
          {
            role: 'ADMIN' as const,
            permissions: {
              some: {
                scopeType: 'PLATFORM' as const,
                revokedAt: null,
                permission: { code: checkerRule, isActive: true },
              },
            },
          },
        ]),
  ],
});

const countEligibleApprovers = (
  checkerRule: string,
  exclude: ReadonlyArray<string | null | undefined>,
  db: TransactionClient | typeof prisma = prisma,
): Promise<number> =>
  db.user.count({
    where: {
      ...eligibleWhere(checkerRule),
      id: { notIn: exclude.filter((id): id is string => Boolean(id)) },
    },
  });

/** Whether this administrator satisfies `rule` now: active, and holding it. */
const holds = async (userId: string, rule: string): Promise<boolean> =>
  (await prisma.user.count({ where: { AND: [eligibleWhere(rule), { id: userId }] } })) > 0;

/** Read fresh from the database, never from the request (spec 5.3 rules 1 to 4). */
const assertMayDecide = async (
  request: MakerCheckerRequest,
  userId: string,
): Promise<ApprovalDecider['role']> => {
  if (userId === request.requestedByUserId) {
    throw approvalError('ADMIN_APPROVAL_SELF_APPROVAL_FORBIDDEN');
  }
  if (userId === request.subjectUserId) {
    throw approvalError('ADMIN_APPROVAL_SUBJECT_SELF_FORBIDDEN');
  }
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { role: true } });
  if (!user || (user.role !== 'ADMIN' && user.role !== 'SUPER_ADMIN')) {
    throw approvalError('ADMIN_APPROVAL_NOT_ELIGIBLE');
  }
  if (!(await holds(userId, request.checkerRule))) {
    throw approvalError('ADMIN_APPROVAL_NOT_ELIGIBLE');
  }
  return user.role;
};

const find = async (approvalId: string): Promise<MakerCheckerRequest> => {
  const request = await prisma.makerCheckerRequest.findUnique({ where: { id: approvalId } });
  if (!request) throw approvalError('ADMIN_APPROVAL_NOT_FOUND');
  return request;
};

const assertOpen = (request: MakerCheckerRequest): void => {
  if (request.status === 'EXPIRED') throw approvalError('ADMIN_APPROVAL_EXPIRED');
  if (request.status !== 'PENDING') throw approvalError('ADMIN_APPROVAL_NOT_PENDING');
  if (request.expiresAt.getTime() <= Date.now()) throw approvalError('ADMIN_APPROVAL_EXPIRED');
};

const lock = async (tx: TransactionClient, approvalId: string): Promise<MakerCheckerRequest> => {
  await tx.$executeRaw`SELECT 1 FROM "maker_checker_requests" WHERE "id" = ${approvalId} FOR UPDATE`;
  return tx.makerCheckerRequest.findUniqueOrThrow({ where: { id: approvalId } });
};

interface Closing {
  status: Exclude<MakerCheckerStatus, 'PENDING' | 'APPROVED'>;
  reason: MakerCheckerCloseReason;
  /** Null when the system closes it. */
  actor: { userId: string; role: 'ADMIN' | 'SUPER_ADMIN'; sessionId: string } | null;
  note?: string | null;
  stepUp?: { scope: string; verifiedAt: Date } | null;
  requestId?: string | null;
}

/** The conditional update lets exactly one transition win (spec 12.3). */
const close = async (
  tx: TransactionClient,
  request: MakerCheckerRequest,
  closing: Closing,
): Promise<boolean> => {
  const now = new Date();
  const decided = closing.status === 'REJECTED';
  const updated = await tx.makerCheckerRequest.updateMany({
    where: { id: request.id, status: 'PENDING' },
    data: {
      status: closing.status,
      closeReason: closing.reason,
      closedAt: now,
      payloadSecure: null,
      version: { increment: 1 },
      ...(decided
        ? {
            decidedByUserId: closing.actor?.userId,
            decidedAt: now,
            decisionNote: closing.note ?? null,
            deciderStepUpScope: closing.stepUp?.scope ?? null,
            deciderStepUpVerifiedAt: closing.stepUp?.verifiedAt ?? null,
          }
        : {}),
    },
  });
  if (updated.count === 0) return false;

  await approvalExecutor(request.actionType, request.subjectType).onClosed?.(
    tx,
    request,
    closing.reason,
    closing.actor?.userId ?? null,
  );

  const eventType = `admin.approval.${
    closing.status === 'REJECTED' ? 'rejected' : closing.status.toLowerCase()
  }`;
  await AdminAuditService.record(tx, {
    actor: closing.actor
      ? {
          type: closing.actor.role,
          userId: closing.actor.userId,
          sessionId: closing.actor.sessionId,
        }
      : { type: 'SYSTEM' },
    module: 'admin',
    eventType,
    action: closing.status === 'REJECTED' ? 'REJECT' : 'CANCEL',
    resourceType: RESOURCE,
    resourceId: request.id,
    targetUserId: request.subjectUserId,
    severity: closing.reason === 'EXECUTION_STALE' ? 'HIGH' : undefined,
    reason: closing.note ?? null,
    stepUp: closing.stepUp,
    after: {
      actionType: request.actionType,
      status: closing.status,
      closeReason: closing.reason,
      subjectType: request.subjectType,
      subjectId: request.subjectId,
    },
    makerCheckerRequestId: request.id,
    requestId: closing.requestId,
    correlationId: request.correlationId,
  });
  await enqueueOutboxEvent(tx, {
    eventName:
      closing.status === 'REJECTED'
        ? 'admin.approval.decided'
        : `admin.approval.${closing.status.toLowerCase()}`,
    aggregateType: 'APPROVAL',
    aggregateId: request.id,
    actorId: closing.actor?.userId,
    correlationId: request.correlationId,
    payload: {
      approvalId: request.id,
      actionType: request.actionType,
      ...(closing.status === 'REJECTED' ? { decision: 'REJECTED' } : {}),
      closeReason: closing.reason,
    },
  });
  return true;
};

const submitted = (request: MakerCheckerRequest, replayed: boolean): SubmittedApproval => ({
  approvalId: request.id,
  status: request.status,
  expiresAt: request.expiresAt,
  payloadHash: request.payloadHash,
  replayed,
});

/** Call inside the maker's transaction, together with the domain's own pending record. */
const submit = async (
  tx: TransactionClient,
  input: SubmitApprovalInput,
): Promise<SubmittedApproval> => {
  const executor = approvalExecutor(input.actionType, input.subjectType);
  const reason = assertValidAuditReason(input.reason);
  const payloadHash = approvalPayloadHash(input);
  const maker = input.requestedBy.userId;

  if (input.idempotencyKey) {
    const earlier = await tx.makerCheckerRequest.findUnique({
      where: {
        requestedByUserId_idempotencyKey: {
          requestedByUserId: maker,
          idempotencyKey: input.idempotencyKey,
        },
      },
    });
    if (earlier) {
      if (earlier.payloadHash !== payloadHash) throw approvalError('ADMIN_IDEMPOTENCY_CONFLICT');
      return submitted(earlier, true);
    }
  }

  const pending = await tx.makerCheckerRequest.findFirst({
    where: {
      actionType: input.actionType,
      subjectType: input.subjectType,
      subjectId: input.subjectId,
      status: 'PENDING',
    },
  });
  if (pending) {
    if (pending.expiresAt.getTime() > Date.now()) {
      throw approvalError('ADMIN_APPROVAL_ALREADY_PENDING');
    }
    // Past its time and not yet swept: it must not block a new request.
    await close(tx, pending, { status: 'EXPIRED', reason: 'TIMEOUT', actor: null });
  }

  const others = await countEligibleApprovers(
    executor.checkerRule,
    [maker, input.subjectUserId],
    tx,
  );
  if (others === 0) throw approvalError('ADMIN_APPROVER_UNAVAILABLE');

  const hours = await ConfigProvider.getNumber('admin.approval.expiry_hours', {
    consistency: 'STRONG',
  });
  const now = new Date();
  let request: MakerCheckerRequest;
  try {
    request = await tx.makerCheckerRequest.create({
      data: {
        actionType: input.actionType,
        requestSource: input.requestedBy.source,
        subjectType: input.subjectType,
        subjectId: input.subjectId,
        subjectUserId: input.subjectUserId ?? null,
        subjectVersion: input.subjectVersion ?? null,
        requestedByUserId: maker,
        requestedAt: now,
        requestReason: reason,
        gateMode: input.gate.mode,
        policySnapshot: input.gate.policySnapshot as Prisma.InputJsonValue,
        checkerRule: executor.checkerRule,
        payload: input.payload as Prisma.InputJsonValue,
        payloadHash,
        expiresAt: new Date(now.getTime() + hours * 3_600_000),
        requesterStepUpScope: input.requestedBy.stepUp?.scope ?? null,
        requesterStepUpVerifiedAt: input.requestedBy.stepUp?.verifiedAt ?? null,
        idempotencyKey: input.idempotencyKey ?? null,
        requestId: input.requestId ?? randomUUID(),
        correlationId: input.correlationId ?? randomUUID(),
      },
    });
  } catch (err) {
    if ((err as { code?: string }).code === 'P2002') {
      throw approvalError('ADMIN_APPROVAL_ALREADY_PENDING');
    }
    throw err;
  }

  const makerUser = await tx.user.findUniqueOrThrow({
    where: { id: maker },
    select: { role: true },
  });
  await AdminAuditService.record(tx, {
    actor: {
      type: makerUser.role === 'SUPER_ADMIN' ? 'SUPER_ADMIN' : 'ADMIN',
      userId: maker,
      sessionId: input.requestedBy.sessionId,
    },
    module: 'admin',
    eventType: 'admin.approval.requested',
    action: 'CREATE',
    resourceType: RESOURCE,
    resourceId: request.id,
    targetUserId: request.subjectUserId,
    permissionCode: executor.makerPermissionCode,
    stepUp: input.requestedBy.stepUp,
    reason,
    after: {
      actionType: request.actionType,
      status: request.status,
      subjectType: request.subjectType,
      subjectId: request.subjectId,
    },
    makerCheckerRequestId: request.id,
    requestId: request.requestId,
    correlationId: request.correlationId,
  });
  await enqueueOutboxEvent(tx, {
    eventName: 'admin.approval.requested',
    aggregateType: 'APPROVAL',
    aggregateId: request.id,
    actorId: maker,
    correlationId: request.correlationId,
    payload: {
      approvalId: request.id,
      actionType: request.actionType,
      subjectType: request.subjectType,
      subjectId: request.subjectId,
      requestedByUserId: maker,
      expiresAt: request.expiresAt.toISOString(),
    },
  });
  return submitted(request, false);
};

/** A maker who has since lost their account cannot have their request carried out (spec 3.8). */
const makerGone = async (request: MakerCheckerRequest): Promise<boolean> => {
  if (request.requestSource !== 'ADMIN' || !request.requestedByUserId) return false;
  const active = await prisma.user.count({
    where: {
      id: request.requestedByUserId,
      status: 'ACTIVE',
      isDeleted: false,
      role: { in: ['ADMIN', 'SUPER_ADMIN'] },
    },
  });
  return active === 0;
};

/** Spec 12.4: the decision and everything it causes commit together, or nothing does. */
const approve = async (
  ctx: ApprovalActorContext,
  approvalId: string,
  input: { expectedPayloadHash: string; note?: string },
): Promise<{
  approvalId: string;
  status: 'APPROVED';
  decidedAt: Date;
  executionRef: ApprovalOutcome['executionRef'] | null;
}> => {
  const seen = await find(approvalId);
  assertOpen(seen);
  await assertMayDecide(seen, ctx.userId);
  const executor = approvalExecutor(seen.actionType, seen.subjectType);
  const stepUp = await ctx.verifyStepUp(executor.stepUpScopes);
  const note = input.note ? assertValidAuditReason(input.note) : null;

  if (await makerGone(seen)) {
    await prisma.$transaction((tx) =>
      close(tx, seen, { status: 'CANCELLED', reason: 'MAKER_DEACTIVATED', actor: null }),
    );
    throw approvalError('ADMIN_APPROVAL_NOT_PENDING');
  }

  let done: { decidedAt: Date; outcome: ApprovalOutcome };
  try {
    done = await prisma.$transaction(
      async (tx) => {
        const request = await lock(tx, approvalId);
        assertOpen(request);
        if (request.payloadHash !== input.expectedPayloadHash) {
          throw approvalError('ADMIN_APPROVAL_PAYLOAD_CHANGED');
        }
        const role = await assertMayDecide(request, ctx.userId);
        const decider: ApprovalDecider = { userId: ctx.userId, role, sessionId: ctx.sessionId };
        await executor.checkStillValid(tx, request);
        const outcome = await executor.onApproved(tx, request, decider);

        const now = new Date();
        const updated = await tx.makerCheckerRequest.updateMany({
          where: { id: request.id, status: 'PENDING', expiresAt: { gt: now } },
          data: {
            status: 'APPROVED',
            closeReason: 'NONE',
            decidedByUserId: ctx.userId,
            decidedAt: now,
            decisionNote: note,
            deciderStepUpScope: stepUp?.scope ?? null,
            deciderStepUpVerifiedAt: stepUp?.verifiedAt ?? null,
            executedAt: now,
            closedAt: now,
            payloadSecure: null,
            executionRef: outcome.executionRef ?? Prisma.DbNull,
            version: { increment: 1 },
          },
        });
        if (updated.count === 0) throw approvalError('ADMIN_APPROVAL_NOT_PENDING');

        await AdminAuditService.record(tx, {
          actor: { type: role, userId: ctx.userId, sessionId: ctx.sessionId },
          module: 'admin',
          eventType: 'admin.approval.approved',
          action: 'APPROVE',
          resourceType: RESOURCE,
          resourceId: request.id,
          targetUserId: request.subjectUserId,
          permissionCode:
            request.checkerRule === SUPER_ADMIN_CHECKER
              ? executor.makerPermissionCode
              : request.checkerRule,
          stepUp,
          reason: note ?? 'Approved after review',
          after: {
            actionType: request.actionType,
            status: 'APPROVED',
            subjectType: request.subjectType,
            subjectId: request.subjectId,
          },
          makerCheckerRequestId: request.id,
          requestId: ctx.requestId,
          correlationId: request.correlationId,
        });
        await enqueueOutboxEvent(tx, {
          eventName: 'admin.approval.decided',
          aggregateType: 'APPROVAL',
          aggregateId: request.id,
          actorId: ctx.userId,
          correlationId: request.correlationId,
          payload: {
            approvalId: request.id,
            actionType: request.actionType,
            decision: 'APPROVED',
            decidedByUserId: ctx.userId,
          },
        });
        return { decidedAt: now, outcome };
      },
      { timeout: 20_000 },
    );
  } catch (err) {
    if (err instanceof AppError && err.code === 'ADMIN_APPROVAL_STALE') {
      // The attempt rolled back; record why the request can never be approved.
      const role = await assertMayDecide(seen, ctx.userId);
      await prisma.$transaction((tx) =>
        close(tx, seen, {
          status: 'REJECTED',
          reason: 'EXECUTION_STALE',
          actor: { userId: ctx.userId, role, sessionId: ctx.sessionId },
          note: 'The subject changed after submission',
          stepUp,
          requestId: ctx.requestId,
        }),
      );
      throw err;
    }
    if (err instanceof AppError && err.code.startsWith('ADMIN_APPROVAL_')) throw err;
    console.error(`[approvals] ${seen.actionType} ${approvalId} could not be executed`, err);
    throw approvalError('ADMIN_APPROVAL_EXECUTION_FAILED');
  }

  try {
    await done.outcome.afterCommit?.();
  } catch (err) {
    console.error(`[approvals] follow-up of ${approvalId} failed`, err);
  }
  return {
    approvalId,
    status: 'APPROVED',
    decidedAt: done.decidedAt,
    executionRef: done.outcome.executionRef ?? null,
  };
};

const reject = async (
  ctx: ApprovalActorContext,
  approvalId: string,
  input: { note: string },
): Promise<void> => {
  const seen = await find(approvalId);
  assertOpen(seen);
  const role = await assertMayDecide(seen, ctx.userId);
  const stepUp = await ctx.verifyStepUp(
    approvalExecutor(seen.actionType, seen.subjectType).stepUpScopes,
  );
  const note = assertValidAuditReason(input.note);
  const won = await prisma.$transaction(async (tx) => {
    const request = await lock(tx, approvalId);
    assertOpen(request);
    return close(tx, request, {
      status: 'REJECTED',
      reason: 'CHECKER_REJECTED',
      actor: { userId: ctx.userId, role, sessionId: ctx.sessionId },
      note,
      stepUp,
      requestId: ctx.requestId,
    });
  });
  if (!won) throw approvalError('ADMIN_APPROVAL_NOT_PENDING');
};

/** The maker withdraws, or a holder of `admin:approval:cancel-any` cancels. */
const cancel = async (
  ctx: ApprovalActorContext,
  approvalId: string,
  input: { reason: string },
): Promise<MakerCheckerStatus> => {
  const seen = await find(approvalId);
  const user = await prisma.user.findUniqueOrThrow({
    where: { id: ctx.userId },
    select: { role: true },
  });
  const isMaker = seen.requestedByUserId === ctx.userId;
  if (!isMaker && !(await holds(ctx.userId, 'admin:approval:cancel-any'))) {
    throw approvalError('ADMIN_APPROVAL_CANCEL_FORBIDDEN');
  }
  // Repeating a cancel returns where the request ended up.
  if (seen.status !== 'PENDING') return seen.status;
  const note = assertValidAuditReason(input.reason);
  await prisma.$transaction(async (tx) => {
    const request = await lock(tx, approvalId);
    if (request.status !== 'PENDING') return;
    await close(tx, request, {
      status: 'CANCELLED',
      reason: isMaker ? 'MAKER_WITHDREW' : 'ADMIN_CANCELLED',
      actor: {
        userId: ctx.userId,
        role: user.role === 'SUPER_ADMIN' ? 'SUPER_ADMIN' : 'ADMIN',
        sessionId: ctx.sessionId,
      },
      note,
      requestId: ctx.requestId,
    });
  });
  return (await find(approvalId)).status;
};

const closeAll = async (
  where: Prisma.MakerCheckerRequestWhereInput,
  status: 'CANCELLED' | 'EXPIRED',
  reason: MakerCheckerCloseReason,
  take = 500,
): Promise<number> => {
  const requests = await prisma.makerCheckerRequest.findMany({
    where: { ...where, status: 'PENDING' },
    orderBy: { expiresAt: 'asc' },
    take,
  });
  let closed = 0;
  for (const request of requests) {
    try {
      const won = await prisma.$transaction((tx) =>
        close(tx, request, { status, reason, actor: null }),
      );
      if (won) closed += 1;
    } catch (err) {
      console.error(`[approvals] ${request.id} could not be closed`, err);
    }
  }
  return closed;
};

/** Job `admin.approval.expire`. Safe to run twice. */
const expireDue = (asOf: Date = new Date(), batchSize = 200): Promise<number> =>
  closeAll({ expiresAt: { lte: asOf } }, 'EXPIRED', 'TIMEOUT', batchSize);

/** A suspended or deactivated administrator's pending requests are withdrawn (spec 3.8). */
const cancelForMaker = (userId: string): Promise<number> =>
  closeAll(
    { requestedByUserId: userId, requestSource: 'ADMIN' },
    'CANCELLED',
    'MAKER_DEACTIVATED',
  );

export const MakerCheckerService = {
  submit,
  approve,
  reject,
  cancel,
  expireDue,
  cancelForMaker,
  countEligibleApprovers,
  eligibleWhere,
};
