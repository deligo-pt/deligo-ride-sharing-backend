import { randomUUID } from 'node:crypto';
import { Prisma, type MakerCheckerCloseReason, type MakerCheckerRequest } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { AppError, NotFoundError } from '../../utils/errors';
import { enqueueOutboxEvent } from '../../utils/outbox';
import { AdminAuditService } from '../admin/admin-audit.service';
import { registerAuditProjection } from '../admin/admin-audit.projection';
import { approvalError } from '../approvals/approval.errors';
import { ApprovalGate } from '../approvals/approval.gate';
import { registerApprovalExecutor } from '../approvals/approval.registry';
import type { ApprovalExecutor, SubmittedApproval } from '../approvals/approval.types';
import { MakerCheckerService } from '../approvals/maker-checker.service';
import { ConfigProvider } from './config.provider';
import { ConfigErrors } from './setting.errors';
import { syncSystemSettings } from './setting.seed';
import {
  SETTING_KEYS,
  settingDefinition,
  settingValueProblem,
  type SettingKey,
} from './setting.definitions';

/**
 * Changing a platform setting (Global Settings spec 4.5, 10.3). A governed key is only recorded as
 * requested; the Admin approval engine applies it (ADR-006). `SettingChangeHistory` is the ledger.
 */

const RESOURCE = 'SystemSetting';
const SUBJECT_TYPE = 'SystemSetting';
registerAuditProjection(RESOURCE, [
  { path: 'value', masking: 'NONE' },
  { path: 'version', masking: 'NONE' },
]);

export const SETTING_UPDATE_CODE = 'admin:setting:update';
export const SETTING_UPDATE_SENSITIVE_CODE = 'admin:setting:update-sensitive';

export const isSettingKey = (key: string): key is SettingKey =>
  (SETTING_KEYS as readonly string[]).includes(key);

interface SettingActor {
  userId: string;
  role: 'ADMIN' | 'SUPER_ADMIN';
  sessionId: string;
  requestId?: string | null;
  stepUp?: { scope: string; verifiedAt: Date } | null;
}

/** Writes the new value if nobody else has since the version the maker saw. */
const write = async (
  tx: TransactionClient,
  change: {
    key: string;
    value: Prisma.InputJsonValue;
    fromVersion: number;
    changedByUserId: string;
    correlationId: string;
  },
): Promise<boolean> => {
  const updated = await tx.systemSetting.updateMany({
    where: { key: change.key, version: change.fromVersion },
    data: {
      value: change.value,
      isConfigured: true,
      version: { increment: 1 },
      updatedByUserId: change.changedByUserId,
    },
  });
  if (updated.count === 0) return false;
  await enqueueOutboxEvent(tx, {
    eventName: 'config.setting.updated',
    aggregateType: 'SETTING',
    aggregateId: change.key,
    actorId: change.changedByUserId,
    correlationId: change.correlationId,
    payload: { key: change.key, version: change.fromVersion + 1 },
  });
  return true;
};

const list = async () => {
  await syncSystemSettings();
  return prisma.systemSetting.findMany({
    where: { key: { in: SETTING_KEYS } },
    orderBy: { key: 'asc' },
    select: {
      key: true,
      namespace: true,
      valueType: true,
      value: true,
      version: true,
      isConfigured: true,
      requiresApproval: true,
      description: true,
    },
  });
};

export type SettingChangeResult =
  | { applied: true; changeId: string; version: number }
  | { applied: false; changeId: string; approval: SubmittedApproval };

const change = async (
  actor: SettingActor,
  key: string,
  input: { value: unknown; expectedVersion: number; reason: string },
  idempotencyKey?: string | null,
): Promise<SettingChangeResult> => {
  if (!isSettingKey(key)) throw ConfigErrors.unknownKey(key);
  const definition = settingDefinition(key);
  const problem = settingValueProblem(definition, input.value);
  if (problem !== null) throw ConfigErrors.invalidValue(key, problem);
  const value = input.value as Prisma.InputJsonValue;

  await syncSystemSettings();
  const gate = ApprovalGate.evaluate({
    actionType: 'SETTING_CHANGE',
    settingKey: key,
    definitionRequiresApproval: definition.requiresApproval ?? false,
  });
  const permissionCode = gate.requiresApproval ? SETTING_UPDATE_SENSITIVE_CODE : SETTING_UPDATE_CODE;
  const correlationId = randomUUID();

  const result = await prisma.$transaction(async (tx): Promise<SettingChangeResult> => {
    const row = await tx.systemSetting.findUniqueOrThrow({ where: { key } });
    if (row.version !== input.expectedVersion) {
      throw new AppError(
        'The setting was changed by someone else. Reload and try again.',
        409,
        'CONFIG_VERSION_CONFLICT',
      );
    }
    const history = {
      settingKey: key,
      changeKind: 'SETTING_VALUE_UPDATED' as const,
      previousValue: row.value === null ? Prisma.DbNull : (row.value as Prisma.InputJsonValue),
      newValue: value,
      previousVersion: row.version,
      reason: input.reason,
      requestedByUserId: actor.userId,
      sourceModule: 'settings',
      requestId: actor.requestId ?? null,
      correlationId,
    };

    if (!gate.requiresApproval) {
      const written = await write(tx, {
        key,
        value,
        fromVersion: row.version,
        changedByUserId: actor.userId,
        correlationId,
      });
      if (!written) throw ConfigErrors.invalidValue(key, 'it changed while being written');
      const entry = await tx.settingChangeHistory.create({
        data: { ...history, status: 'APPLIED', newVersion: row.version + 1, appliedAt: new Date() },
      });
      await AdminAuditService.record(tx, {
        actor: { type: actor.role, userId: actor.userId, sessionId: actor.sessionId },
        module: 'config',
        eventType: 'config.setting.updated',
        action: 'UPDATE',
        resourceType: RESOURCE,
        resourceId: key,
        permissionCode,
        stepUp: actor.stepUp,
        reason: input.reason,
        changedFields: ['value'],
        before: { value: row.value, version: row.version },
        after: { value, version: row.version + 1 },
        requestId: actor.requestId,
        correlationId,
      });
      return { applied: true, changeId: entry.id, version: row.version + 1 };
    }

    const approval = await MakerCheckerService.submit(tx, {
      actionType: 'SETTING_CHANGE',
      subjectType: SUBJECT_TYPE,
      subjectId: key,
      subjectVersion: String(row.version),
      payload: { key, previousVersion: row.version, value },
      gate,
      reason: input.reason,
      requestedBy: {
        userId: actor.userId,
        source: 'ADMIN',
        sessionId: actor.sessionId,
        stepUp: actor.stepUp,
      },
      idempotencyKey,
      requestId: actor.requestId,
      correlationId,
    });
    const entry = approval.replayed
      ? await tx.settingChangeHistory.findFirstOrThrow({
          where: { makerCheckerRequestId: approval.approvalId },
        })
      : await tx.settingChangeHistory.create({
          data: {
            ...history,
            status: 'PENDING_APPROVAL',
            makerCheckerRequestId: approval.approvalId,
            expiresAt: approval.expiresAt,
          },
        });
    return { applied: false, changeId: entry.id, approval };
  });

  if (result.applied) await ConfigProvider.invalidate(key);
  return result;
};

/** The approval request behind a pending change, for the `/settings/changes/:id` routes. */
const approvalIdOf = async (changeId: string): Promise<string> => {
  const entry = await prisma.settingChangeHistory.findUnique({
    where: { id: changeId },
    select: { makerCheckerRequestId: true },
  });
  if (!entry?.makerCheckerRequestId) throw new NotFoundError('Pending setting change');
  return entry.makerCheckerRequestId;
};

interface SettingChangePayload {
  key: SettingKey;
  previousVersion: number;
  value: Prisma.InputJsonValue;
}

const payloadOf = (request: MakerCheckerRequest): SettingChangePayload =>
  request.payload as unknown as SettingChangePayload;

const closedStatus = (reason: MakerCheckerCloseReason) => {
  if (reason === 'CHECKER_REJECTED' || reason === 'EXECUTION_STALE') return 'REJECTED' as const;
  return reason === 'TIMEOUT' ? ('EXPIRED' as const) : ('CANCELLED' as const);
};

export const settingChangeExecutor: ApprovalExecutor = {
  actionType: 'SETTING_CHANGE',
  checkerRule: 'admin:setting:approve',
  makerPermissionCode: SETTING_UPDATE_SENSITIVE_CODE,
  stepUpScopes: ['PLATFORM_CONFIG_CHANGE'],

  async checkStillValid(tx, request) {
    const { key, previousVersion, value } = payloadOf(request);
    const row = await tx.systemSetting.findUnique({ where: { key }, select: { version: true } });
    // The definition may have changed with a deployment since the maker asked.
    const stillValid =
      isSettingKey(key) && settingValueProblem(settingDefinition(key), value) === null;
    if (!stillValid || row?.version !== previousVersion) {
      throw approvalError('ADMIN_APPROVAL_STALE');
    }
  },

  async onApproved(tx, request, decider) {
    const { key, previousVersion, value } = payloadOf(request);
    const written = await write(tx, {
      key,
      value,
      fromVersion: previousVersion,
      changedByUserId: request.requestedByUserId!,
      correlationId: request.correlationId,
    });
    if (!written) throw approvalError('ADMIN_APPROVAL_STALE');
    const now = new Date();
    await tx.settingChangeHistory.updateMany({
      where: { makerCheckerRequestId: request.id, status: 'PENDING_APPROVAL' },
      data: {
        status: 'APPLIED',
        approvedByUserId: decider.userId,
        newVersion: previousVersion + 1,
        decidedAt: now,
        appliedAt: now,
      },
    });
    return {
      executionRef: { settingKey: key, version: previousVersion + 1 },
      afterCommit: () => ConfigProvider.invalidate(key),
    };
  },

  async onClosed(tx, request, reason) {
    await tx.settingChangeHistory.updateMany({
      where: { makerCheckerRequestId: request.id, status: 'PENDING_APPROVAL' },
      data: { status: closedStatus(reason), decidedAt: new Date() },
    });
  },
};
registerApprovalExecutor(settingChangeExecutor);

export const SettingChangeService = { list, change, approvalIdOf };
