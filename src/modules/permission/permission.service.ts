import prisma, { type TransactionClient } from '../../config/db';
import { AppError, BadRequestError, ForbiddenError, NotFoundError } from '../../utils/errors';
import {
  ADMIN_PERMISSION_CODE_PATTERN,
  type PermissionSyncResult,
  getEffectivePermissionRisk,
  syncAdminPermissions,
} from '../admin/admin-permission.registry';
import {
  AdminAuditService,
  assertValidAuditReason,
  type AdminAuditStepUp,
} from '../admin/admin-audit.service';
import { ADMIN_PERMISSION_SET_RESOURCE } from '../admin/admin-audit.projection';
import type { AdminPermissionDefinition } from '../admin/admin-permission-catalogue';
import { approvalError } from '../approvals/approval.errors';
import { ApprovalGate } from '../approvals/approval.gate';
import { registerApprovalExecutor } from '../approvals/approval.registry';
import type { ApprovalExecutor, SubmittedApproval } from '../approvals/approval.types';
import { MakerCheckerService } from '../approvals/maker-checker.service';

/**
 * PermissionService (Authentication spec 6.6, 6.7, 11.3; Admin spec 4.5).
 *
 * `UserPermission` is the only source of enforcement for an ADMIN. `SUPER_ADMIN` holds platform
 * authority implicitly and needs no rows. This service never reads an `AdminProfile` to authorize.
 *
 * Operator-scoped (Fleet Manager) grants are not part of this milestone.
 */

export const SET_ADMIN_PERMISSIONS_CODE = 'admin:permission:manage';

export class PermissionError extends AppError {
  constructor(message: string, statusCode: number, code: string, details?: unknown) {
    super(message, statusCode, code, details);
  }
}

export interface SetAdminPermissionsInput {
  /** The ADMIN whose permissions are replaced. */
  userId: string;
  /** The complete desired set (replace semantics). Empty revokes everything. */
  permissionCodes: readonly string[];
  actorUserId: string;
  /** 3 to 500 characters, no personal data. Recorded in the audit entry. */
  reason: string;
  /** Optimistic lock on `AdminProfile.version` (G6). Omit to skip the check. */
  expectedVersion?: number;
  stepUp?: AdminAuditStepUp | null;
  sessionId?: string | null;
  correlationId?: string;
  requestId?: string | null;
  idempotencyKey?: string | null;
}

export interface SetAdminPermissionsResult {
  /** False when the requested set equals the current one; nothing was written or audited then. */
  changed: boolean;
  granted: string[];
  revoked: string[];
  /** The enforced set after the call, sorted. */
  permissionCodes: string[];
  auditEntryId: string | null;
  /** Set when a Tier 3 code was added: nothing is enforced until a second SUPER_ADMIN approves. */
  pendingApproval?: SubmittedApproval;
}

const sorted = (values: Iterable<string>): string[] => [...new Set(values)].sort();

const registerPermissions = async (
  definitions: readonly AdminPermissionDefinition[],
  db: Pick<TransactionClient, 'permission'> = prisma,
): Promise<PermissionSyncResult> => syncAdminPermissions(db, definitions);

/** The ADMIN's currently enforced `PLATFORM` codes (active grants on active catalogue rows). */
const listAdminPermissionCodes = async (
  userId: string,
  db: Pick<TransactionClient, 'userPermission'> = prisma,
): Promise<string[]> => {
  const rows = await db.userPermission.findMany({
    where: {
      userId,
      scopeType: 'PLATFORM',
      revokedAt: null,
      permission: { isActive: true, domain: 'admin' },
    },
    select: { permission: { select: { code: true } } },
  });
  return sorted(rows.map((row) => row.permission.code));
};

/** Reads `UserPermission` per call. There is no cache: a revocation holds on the next request (G7). */
const hasAdminPermission = async (
  userId: string,
  code: string,
  db: Pick<TransactionClient, 'userPermission'> = prisma,
): Promise<boolean> => {
  const row = await db.userPermission.findFirst({
    where: {
      userId,
      scopeType: 'PLATFORM',
      revokedAt: null,
      permission: { code, isActive: true },
    },
    select: { id: true },
  });
  return row !== null;
};

const validateCodes = (codes: readonly string[]): string[] => {
  const unique = sorted(codes);
  for (const code of unique) {
    if (code.includes('*') || !ADMIN_PERMISSION_CODE_PATTERN.test(code)) {
      throw new BadRequestError(
        `"${code}" is not a valid permission code. Wildcards are never stored.`,
        undefined,
        'RBAC_PERMISSION_INVALID',
      );
    }
    const risk = getEffectivePermissionRisk(code);
    if (risk.unclassified) {
      throw new PermissionError(
        `Permission "${code}" is not classified and cannot be granted.`,
        422,
        'ADMIN_PERMISSION_UNCLASSIFIED',
      );
    }
    if (risk.superAdminOnly) {
      // G2: an SA code is held only by SUPER_ADMIN, through implicit authority.
      throw new PermissionError(
        `Permission "${code}" is reserved for SUPER_ADMIN and cannot be granted.`,
        403,
        'RBAC_PERMISSION_NOT_GRANTABLE',
      );
    }
  }
  return unique;
};

const versionConflict = (): PermissionError =>
  new PermissionError(
    'The administrator was changed by someone else. Reload and try again.',
    409,
    'ADMIN_ACCOUNT_VERSION_CONFLICT',
  );

const setAdminPermissionsIn = async (
  tx: TransactionClient,
  input: SetAdminPermissionsInput,
  /** Present only while the approval engine carries out an approved request. */
  approval?: { id: string; decidedByUserId: string },
): Promise<SetAdminPermissionsResult> => {
  const reason = assertValidAuditReason(input.reason);

  if (input.actorUserId === input.userId) {
    // G3: nobody changes their own permissions.
    throw new PermissionError(
      'You cannot change your own permissions.',
      403,
      'RBAC_SELF_GRANT_FORBIDDEN',
    );
  }

  const codes = validateCodes(input.permissionCodes);

  // Lock the target first so two concurrent replacements for the same admin queue up.
  await tx.$executeRaw`SELECT 1 FROM "users" WHERE "id" = ${input.userId} FOR UPDATE`;

  const [actor, target] = await Promise.all([
    tx.user.findUnique({
      where: { id: input.actorUserId },
      select: { id: true, role: true, status: true, isDeleted: true },
    }),
    tx.user.findUnique({
      where: { id: input.userId },
      select: { id: true, role: true, status: true, isDeleted: true },
    }),
  ]);

  if (!actor || actor.isDeleted || actor.status !== 'ACTIVE') {
    throw new ForbiddenError('Your account may not perform this action.');
  }
  // `admin:permission:manage` is SUPER_ADMIN-only (Admin spec 4.2, delta 7).
  if (actor.role !== 'SUPER_ADMIN') {
    throw new PermissionError(
      'Only a SUPER_ADMIN can change administrator permissions.',
      403,
      'RBAC_PERMISSION_DENIED',
    );
  }
  if (!target) throw new NotFoundError('User');
  if (target.role !== 'ADMIN') {
    // G4: explicit platform grants belong to ADMIN users only; SUPER_ADMIN authority is implicit.
    throw new PermissionError(
      'Platform permissions can only be granted to an ADMIN.',
      403,
      'RBAC_PERMISSION_NOT_GRANTABLE',
    );
  }
  if (target.status === 'DELETED_ANONYMIZED' || target.isDeleted) {
    throw new PermissionError('This account is closed.', 409, 'USER_STATUS_TRANSITION_INVALID');
  }

  const catalogue = codes.length
    ? await tx.permission.findMany({
        where: { code: { in: codes } },
        select: { id: true, code: true, isActive: true, scopeType: true },
      })
    : [];
  const byCode = new Map(catalogue.map((row) => [row.code, row]));
  for (const code of codes) {
    const row = byCode.get(code);
    if (!row || !row.isActive || row.scopeType !== 'PLATFORM') {
      throw new PermissionError(
        `Permission "${code}" is not available.`,
        422,
        'RBAC_PERMISSION_UNKNOWN',
      );
    }
  }

  const existing = await tx.userPermission.findMany({
    where: { userId: input.userId, scopeType: 'PLATFORM' },
    select: {
      id: true,
      revokedAt: true,
      permission: { select: { code: true } },
    },
  });
  const liveCodes = sorted(
    existing.filter((r) => r.revokedAt === null).map((r) => r.permission.code),
  );

  const toGrant = codes.filter((code) => !liveCodes.includes(code));
  const toRevoke = liveCodes.filter((code) => !codes.includes(code));

  if (toGrant.length === 0 && toRevoke.length === 0) {
    return {
      changed: false,
      granted: [],
      revoked: [],
      permissionCodes: liveCodes,
      auditEntryId: null,
    };
  }

  // G5: widening with a Tier 3 code is dual-controlled, with no single-approver fallback.
  const gate = ApprovalGate.evaluate({
    actionType: 'ADMIN_PERMISSION_CHANGE_HIGH_PRIVILEGE',
    addedCodes: toGrant,
  });
  if (gate.requiresApproval && !approval) {
    const profile = await tx.adminProfile.findUnique({
      where: { userId: input.userId },
      select: { version: true },
    });
    if (input.expectedVersion !== undefined && profile?.version !== input.expectedVersion) {
      throw versionConflict();
    }
    const pendingApproval = await MakerCheckerService.submit(tx, {
      actionType: 'ADMIN_PERMISSION_CHANGE_HIGH_PRIVILEGE',
      subjectType: 'AdminPermissionSet',
      subjectId: input.userId,
      subjectUserId: input.userId,
      subjectVersion: String(profile?.version ?? 'none'),
      payload: { userId: input.userId, permissionCodes: codes },
      gate,
      reason,
      requestedBy: {
        userId: input.actorUserId,
        source: 'ADMIN',
        sessionId: input.sessionId,
        stepUp: input.stepUp,
      },
      idempotencyKey: input.idempotencyKey,
      requestId: input.requestId,
      correlationId: input.correlationId,
    });
    return {
      changed: false,
      granted: [],
      revoked: [],
      permissionCodes: liveCodes,
      auditEntryId: null,
      pendingApproval,
    };
  }

  if (input.expectedVersion !== undefined) {
    const locked = await tx.adminProfile.updateMany({
      where: { userId: input.userId, version: input.expectedVersion },
      data: { version: { increment: 1 } },
    });
    if (locked.count === 0) {
      throw versionConflict();
    }
  } else {
    await tx.adminProfile.updateMany({
      where: { userId: input.userId },
      data: { version: { increment: 1 } },
    });
  }

  const now = new Date();
  const rowByCode = new Map(existing.map((r) => [r.permission.code, r]));
  for (const code of toGrant) {
    const previous = rowByCode.get(code);
    if (previous) {
      // Re-grant: the row keeps its identity (history is in the audit log), revocation is cleared.
      await tx.userPermission.update({
        where: { id: previous.id },
        data: {
          revokedAt: null,
          revokedByUserId: null,
          grantedByUserId: input.actorUserId,
          grantedAt: now,
        },
      });
    } else {
      await tx.userPermission.create({
        data: {
          userId: input.userId,
          permissionId: (byCode.get(code) as { id: string }).id,
          scopeType: 'PLATFORM',
          scopeKey: 'PLATFORM',
          grantedByUserId: input.actorUserId,
          grantedAt: now,
        },
      });
    }
  }
  if (toRevoke.length > 0) {
    await tx.userPermission.updateMany({
      where: {
        userId: input.userId,
        scopeType: 'PLATFORM',
        revokedAt: null,
        permission: { code: { in: toRevoke } },
      },
      data: { revokedAt: now, revokedByUserId: input.actorUserId },
    });
  }

  const after = sorted(codes);
  const audit = await AdminAuditService.record(tx, {
    actor: { type: 'SUPER_ADMIN', userId: input.actorUserId, sessionId: input.sessionId },
    module: 'admin',
    eventType: 'admin.permissions.updated',
    action:
      toGrant.length > 0 && toRevoke.length === 0
        ? 'GRANT'
        : toRevoke.length > 0 && toGrant.length === 0
          ? 'REVOKE'
          : 'UPDATE',
    resourceType: ADMIN_PERMISSION_SET_RESOURCE,
    resourceId: input.userId,
    targetUserId: input.userId,
    permissionCode: SET_ADMIN_PERMISSIONS_CODE,
    stepUp: input.stepUp,
    reason,
    makerCheckerRequestId: approval?.id,
    changedFields: ['permissionCodes'],
    before: { permissionCodes: liveCodes, count: liveCodes.length },
    after: { permissionCodes: after, count: after.length },
    correlationId: input.correlationId,
    requestId: input.requestId,
  });

  return {
    changed: true,
    granted: toGrant,
    revoked: toRevoke,
    permissionCodes: after,
    auditEntryId: audit.id,
  };
};

/**
 * Replaces an ADMIN's platform permissions. Pass the caller's transaction to make the change and its
 * audit entry part of a larger unit; without one a transaction is opened. If the audit write fails,
 * nothing is changed.
 */
const setAdminPermissions = async (
  input: SetAdminPermissionsInput,
  tx?: TransactionClient,
): Promise<SetAdminPermissionsResult> => {
  if (tx) return setAdminPermissionsIn(tx, input);
  return prisma.$transaction((inner) => setAdminPermissionsIn(inner, input));
};

interface PermissionChangePayload {
  userId: string;
  permissionCodes: string[];
}

/** Spec 4.5 G5: the request holds the whole resulting set and is applied as the maker's change. */
const permissionChangeExecutor: ApprovalExecutor = {
  actionType: 'ADMIN_PERMISSION_CHANGE_HIGH_PRIVILEGE',
  checkerRule: 'SUPER_ADMIN',
  makerPermissionCode: SET_ADMIN_PERMISSIONS_CODE,
  stepUpScopes: ['ADMIN_PERMISSION_CHANGE'],

  async checkStillValid(tx, request) {
    const { userId } = request.payload as unknown as PermissionChangePayload;
    const profile = await tx.adminProfile.findUnique({
      where: { userId },
      select: { version: true },
    });
    const target = await tx.user.findUnique({
      where: { id: userId },
      select: { role: true, isDeleted: true },
    });
    const unchanged =
      String(profile?.version ?? 'none') === request.subjectVersion &&
      target?.role === 'ADMIN' &&
      !target.isDeleted;
    if (!unchanged) throw approvalError('ADMIN_APPROVAL_STALE');
  },

  async onApproved(tx, request, decider) {
    const { userId, permissionCodes } = request.payload as unknown as PermissionChangePayload;
    const applied = await setAdminPermissionsIn(
      tx,
      {
        userId,
        permissionCodes,
        reason: request.requestReason,
        actorUserId: request.requestedByUserId!,
        correlationId: request.correlationId,
      },
      { id: request.id, decidedByUserId: decider.userId },
    );
    return { executionRef: { userId, auditEntryId: applied.auditEntryId } };
  },
};
registerApprovalExecutor(permissionChangeExecutor);

export const PermissionService = {
  registerPermissions,
  setAdminPermissions,
  hasAdminPermission,
  listAdminPermissionCodes,
};
