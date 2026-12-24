import crypto from 'node:crypto';
import { Prisma } from '@prisma/client';
import type {
  AdminAuditAction,
  AdminAuditResult,
  AdminAuditSeverity,
  UserRole,
} from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { AppError, BadRequestError } from '../../utils/errors';
import { getEffectivePermissionRisk } from './admin-permission.registry';
import type { AdminPermissionTier } from './admin-permission-catalogue';
import { projectAuditSummary } from './admin-audit.projection';

/**
 * AdminAuditService (Admin & Super Admin spec 6, 8.4): the only way to write `AdminAuditLog`.
 *
 *  - `record(tx, entry)` runs in the caller's transaction. If it throws, the caller's change must roll
 *    back: there is no asynchronous fallback for Tier 2 and Tier 3 (spec 6.7).
 *  - `recordDenied(entry)` runs outside any transaction, is best effort and rate limited, and only
 *    records Tier 2 and Tier 3 codes, so a flood of denials cannot slow the platform.
 *  - Entries carry ids, never values: no IP, user agent, name or contact (spec 6.5). Summaries pass
 *    through an allow-list projection. A free-text reason is checked for obvious personal data.
 *  - Nothing here updates or deletes. The database also refuses it (append-only triggers).
 *
 * Not in this milestone: seals, archive, query and export APIs (spec 6.4 steps 5-7, 6.8-6.10).
 */

export const AUDIT_SCHEMA_VERSION = 1;
export const AUDIT_SUMMARY_MAX_BYTES = 8 * 1024;
export const AUDIT_REASON_MIN = 3;
export const AUDIT_REASON_MAX = 500;

/** `lowercase.dotted`, at least two parts (spec 6.2). Mirrors the database CHECK. */
const EVENT_TYPE_PATTERN = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;

const SEVERITY_BY_TIER: Record<AdminPermissionTier, AdminAuditSeverity> = {
  T1: 'INFO',
  T2: 'NOTICE',
  T3: 'HIGH',
};

const SEVERITY_RANK: Record<AdminAuditSeverity, number> = {
  INFO: 0,
  NOTICE: 1,
  HIGH: 2,
  CRITICAL: 3,
};

export class AdminAuditWriteError extends AppError {
  constructor() {
    // Never echoes the entry: an audit failure must not leak what was being audited.
    super(
      'The administrative action could not be recorded and was not performed.',
      500,
      'ADMIN_AUDIT_WRITE_FAILED',
    );
  }
}

export class AdminReasonError extends BadRequestError {
  constructor(message: string, code: 'ADMIN_REASON_REQUIRED' | 'ADMIN_REASON_INVALID') {
    super(message, undefined, code);
  }
}

export interface AdminAuditActor {
  type: 'ADMIN' | 'SUPER_ADMIN' | 'SYSTEM';
  /** `User.id`. Required unless the actor is SYSTEM. */
  userId?: string | null;
  sessionId?: string | null;
}

export interface AdminAuditStepUp {
  scope: string;
  verifiedAt: Date;
}

export interface AdminAuditEntryInput {
  actor: AdminAuditActor;
  /** Owning module: `admin`, `wallet`, `operator`, ... */
  module: string;
  /** `lowercase.dotted`, for example `admin.permissions.updated`. */
  eventType: string;
  action: AdminAuditAction;
  resourceType: string;
  resourceId?: string | null;
  /** The affected account or data subject, by id only. */
  targetUserId?: string | null;
  result?: AdminAuditResult;
  /** Defaults from the tier of `permissionCode`. */
  severity?: AdminAuditSeverity;
  /** The `admin:*` code that authorised the action. Decides whether a reason is required. */
  permissionCode?: string | null;
  stepUp?: AdminAuditStepUp | null;
  reason?: string | null;
  changedFields?: readonly string[];
  /** Raw state before / after. Reduced by the projection registered for `resourceType`. */
  before?: unknown;
  after?: unknown;
  makerCheckerRequestId?: string | null;
  correlationId?: string;
  requestId?: string | null;
  /** For consumer and job writes: a repeat of the same (module, sourceEventId, occurredAt) is ignored. */
  sourceEventId?: string | null;
  /** The earlier entry this one corrects. */
  correctsEntryId?: string | null;
  occurredAt?: Date;
}

export interface AdminAuditRecordResult {
  id: string;
  entryHash: string;
  /** True when `sourceEventId` had already been recorded and nothing was written. */
  duplicate: boolean;
}

/** Whether `reason` is acceptable, and why not. Obvious personal data is rejected (spec 6.5 rule 5). */
export const validateAuditReason = (reason: string | null | undefined): string | null => {
  if (reason === null || reason === undefined) return 'missing';
  const trimmed = reason.trim();
  if (trimmed.length < AUDIT_REASON_MIN || trimmed.length > AUDIT_REASON_MAX) return 'length';
  if (/[^\s@]+@[^\s@]+\.[^\s@]+/.test(trimmed)) return 'email';
  // 9 or more digits, allowing spaces, dots and brackets between them, optionally after a "+".
  if (/\+?\d(?:[\s.()]?\d){8,}/.test(trimmed) || /\+\d[\d\s.()-]{7,}\d/.test(trimmed))
    return 'phone';
  if (/\b[A-Za-z]{2}\d{2}(?:\s?[A-Za-z0-9]{4}){2,7}(?:\s?[A-Za-z0-9]{1,4})?\b/.test(trimmed))
    return 'iban';
  return null;
};

export const assertValidAuditReason = (reason: string | null | undefined): string => {
  const problem = validateAuditReason(reason);
  if (problem === 'missing') {
    throw new AdminReasonError('A reason is required for this action.', 'ADMIN_REASON_REQUIRED');
  }
  if (problem === 'length') {
    throw new AdminReasonError(
      `The reason must be ${AUDIT_REASON_MIN} to ${AUDIT_REASON_MAX} characters.`,
      'ADMIN_REASON_INVALID',
    );
  }
  if (problem) {
    throw new AdminReasonError(
      'The reason must not contain personal data such as an e-mail address, phone number or IBAN.',
      'ADMIN_REASON_INVALID',
    );
  }
  return (reason as string).trim();
};

/** Deep, key-sorted JSON so the same content always hashes the same, whatever the key order. */
export const canonicalize = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => [k, canonicalize(v)]),
    );
  }
  return value;
};

/**
 * The content `entryHash` covers: every column except `entryHash` itself and `seq`. `seq` is assigned
 * by the database at insert, after the hash is computed; the seals (a later milestone) cover it by
 * ordering entries by `seq`. `schemaVersion` is part of the content, so the form can evolve.
 */
export const AUDIT_HASHED_COLUMNS = [
  'id',
  'occurredAt',
  'recordedAt',
  'actorType',
  'actorUserId',
  'actorAdminProfileId',
  'actorRole',
  'sessionId',
  'module',
  'eventType',
  'action',
  'resourceType',
  'resourceId',
  'targetUserId',
  'result',
  'severity',
  'permissionCode',
  'stepUpScope',
  'stepUpVerifiedAt',
  'reason',
  'changedFields',
  'beforeSummary',
  'afterSummary',
  'makerCheckerRequestId',
  'correlationId',
  'requestId',
  'sourceEventId',
  'correctsEntryId',
  'schemaVersion',
] as const;

export const computeAdminAuditEntryHash = (row: Record<string, unknown>): string => {
  const content: Record<string, unknown> = {};
  for (const column of AUDIT_HASHED_COLUMNS) {
    const value = row[column];
    content[column] = value === undefined ? null : value;
  }
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(canonicalize(content)))
    .digest('hex');
};

const summaryOrDigest = (
  resourceType: string,
  value: unknown,
): { summary: Prisma.InputJsonValue | typeof Prisma.DbNull; oversize: boolean } => {
  const projected = projectAuditSummary(resourceType, value);
  if (projected === null) return { summary: Prisma.DbNull, oversize: false };
  const serialized = JSON.stringify(projected);
  if (Buffer.byteLength(serialized, 'utf8') > AUDIT_SUMMARY_MAX_BYTES) {
    // Oversized: keep only a digest (spec 6.5 rule 6); `changedFields` still says what changed.
    return {
      summary: {
        _oversize: true,
        digest: crypto.createHash('sha256').update(serialized).digest('hex'),
      },
      oversize: true,
    };
  }
  return { summary: projected as Prisma.InputJsonValue, oversize: false };
};

const resolveActor = async (
  tx: Pick<TransactionClient, 'adminProfile'>,
  actor: AdminAuditActor,
): Promise<{
  actorType: AdminAuditActor['type'];
  actorUserId: string | null;
  actorAdminProfileId: string | null;
  actorRole: UserRole | null;
}> => {
  if (actor.type === 'SYSTEM') {
    return { actorType: 'SYSTEM', actorUserId: null, actorAdminProfileId: null, actorRole: null };
  }
  if (!actor.userId) {
    throw new BadRequestError('An administrative audit entry needs the acting user.');
  }
  const profile = await tx.adminProfile.findUnique({
    where: { userId: actor.userId },
    select: { id: true },
  });
  return {
    actorType: actor.type,
    actorUserId: actor.userId,
    actorAdminProfileId: profile?.id ?? null,
    actorRole: actor.type,
  };
};

type AdminAuditRowInput = Omit<Prisma.AdminAuditLogCreateManyInput, 'entryHash'> & {
  id: string;
  occurredAt: Date;
  correlationId: string;
};

const buildRow = async (
  tx: Pick<TransactionClient, 'adminProfile'>,
  entry: AdminAuditEntryInput,
  requireReason: boolean,
): Promise<{ row: AdminAuditRowInput; entryHash: string }> => {
  if (!EVENT_TYPE_PATTERN.test(entry.eventType)) {
    throw new BadRequestError('Invalid audit event type.', undefined, 'ADMIN_AUDIT_EVENT_INVALID');
  }

  const risk = entry.permissionCode ? getEffectivePermissionRisk(entry.permissionCode) : null;
  const result = entry.result ?? 'SUCCESS';

  let reason: string | null = null;
  if (entry.reason !== undefined && entry.reason !== null) {
    reason = assertValidAuditReason(entry.reason);
  } else if (requireReason && risk && risk.tier !== 'T1') {
    // Tier 2 and Tier 3 actions always say why (spec 4.3); a denial may not have a reason to give.
    assertValidAuditReason(null);
  }

  const defaultSeverity = risk ? SEVERITY_BY_TIER[risk.tier] : 'INFO';
  const severity =
    entry.severity && SEVERITY_RANK[entry.severity] >= SEVERITY_RANK[defaultSeverity]
      ? entry.severity
      : defaultSeverity;

  const actor = await resolveActor(tx, entry.actor);
  const before = summaryOrDigest(entry.resourceType, entry.before);
  const after = summaryOrDigest(entry.resourceType, entry.after);

  const now = new Date();
  const occurredAt = entry.occurredAt ?? now;

  const row = {
    id: crypto.randomUUID(),
    occurredAt,
    recordedAt: now,
    actorType: actor.actorType,
    actorUserId: actor.actorUserId,
    actorAdminProfileId: actor.actorAdminProfileId,
    actorRole: actor.actorRole,
    sessionId: entry.actor.sessionId ?? null,
    module: entry.module,
    eventType: entry.eventType,
    action: entry.action,
    resourceType: entry.resourceType,
    resourceId: entry.resourceId ?? null,
    targetUserId: entry.targetUserId ?? null,
    result,
    severity,
    permissionCode: entry.permissionCode ?? null,
    stepUpScope: entry.stepUp?.scope ?? null,
    stepUpVerifiedAt: entry.stepUp ? entry.stepUp.verifiedAt : null,
    reason,
    changedFields: [...(entry.changedFields ?? [])],
    beforeSummary: before.summary,
    afterSummary: after.summary,
    makerCheckerRequestId: entry.makerCheckerRequestId ?? null,
    correlationId: entry.correlationId ?? crypto.randomUUID(),
    requestId: entry.requestId ?? null,
    sourceEventId: entry.sourceEventId ?? null,
    correctsEntryId: entry.correctsEntryId ?? null,
    schemaVersion: AUDIT_SCHEMA_VERSION,
  };

  const entryHash = computeAdminAuditEntryHash({
    ...row,
    beforeSummary: before.summary === Prisma.DbNull ? null : before.summary,
    afterSummary: after.summary === Prisma.DbNull ? null : after.summary,
  });
  return { row, entryHash };
};

const record = async (
  tx: Pick<TransactionClient, 'adminProfile' | 'adminAuditLog'>,
  entry: AdminAuditEntryInput,
): Promise<AdminAuditRecordResult> => {
  // Validation errors (reason, event type, actor) are the caller's to fix and are returned as such.
  const { row, entryHash } = await buildRow(tx, entry, true);

  try {
    const { count } = await tx.adminAuditLog.createMany({
      data: [{ ...row, entryHash }],
      // ON CONFLICT DO NOTHING: a repeated (module, sourceEventId, occurredAt) is a replayed event.
      skipDuplicates: true,
    });
    return { id: row.id, entryHash, duplicate: count === 0 };
  } catch (err) {
    console.error(
      '[AdminAudit] write failed:',
      err instanceof Error ? err.message.split('\n')[0] : 'unknown error',
    );
    throw new AdminAuditWriteError();
  }
};

/** At most this many denials per actor and code per window; the rest are dropped, not queued. */
const DENIAL_LIMIT = 5;
const DENIAL_WINDOW_MS = 60_000;
const DENIAL_TRACKED_KEYS_MAX = 5_000;
const denialBuckets = new Map<string, { windowStart: number; count: number }>();

const allowDenial = (key: string, now: number): boolean => {
  const bucket = denialBuckets.get(key);
  if (!bucket || now - bucket.windowStart >= DENIAL_WINDOW_MS) {
    if (denialBuckets.size >= DENIAL_TRACKED_KEYS_MAX) denialBuckets.clear();
    denialBuckets.set(key, { windowStart: now, count: 1 });
    return true;
  }
  if (bucket.count >= DENIAL_LIMIT) return false;
  bucket.count += 1;
  return true;
};

/**
 * Records an authorization denial. Outside any transaction; best effort. Only Tier 2 and Tier 3 codes
 * are recorded (spec 6.1). Never throws. Returns whether an entry was written.
 */
const recordDenied = async (
  entry: Omit<AdminAuditEntryInput, 'result' | 'action'> & { permissionCode: string },
  options: {
    db?: Pick<TransactionClient, 'adminProfile' | 'adminAuditLog'>;
    now?: () => number;
  } = {},
): Promise<boolean> => {
  try {
    const risk = getEffectivePermissionRisk(entry.permissionCode);
    if (risk.tier === 'T1') return false;

    const key = `${entry.actor.userId ?? 'system'}|${entry.permissionCode}`;
    if (!allowDenial(key, (options.now ?? Date.now)())) return false;

    const db = options.db ?? prisma;
    const { row, entryHash } = await buildRow(
      db,
      { ...entry, action: 'DENY', result: 'DENIED', reason: entry.reason ?? null },
      false,
    );
    await db.adminAuditLog.createMany({ data: [{ ...row, entryHash }], skipDuplicates: true });
    return true;
  } catch (err) {
    console.error(
      '[AdminAudit] denial not recorded:',
      err instanceof Error ? err.message.split('\n')[0] : 'unknown error',
    );
    return false;
  }
};

/** Test hook. */
const resetDenialRateLimit = (): void => denialBuckets.clear();

/**
 * Creates the audit partitions for the current and coming months (the migration pre-creates
 * Dec 2026 - Dec 2028 and a default partition). Safe to call repeatedly. Never throws: a failure
 * leaves the default partition to catch the rows, and is logged.
 */
const ensurePartitions = async (
  db: Pick<TransactionClient, '$queryRaw'> = prisma,
  monthsAhead = 3,
): Promise<number | null> => {
  try {
    const rows = await db.$queryRaw<{ created: number }[]>(
      Prisma.sql`SELECT admin_audit_logs_ensure_partitions(${monthsAhead}::integer) AS created`,
    );
    return Number(rows[0]?.created ?? 0);
  } catch (err) {
    console.error(
      '[AdminAudit] could not ensure audit partitions:',
      err instanceof Error ? err.message.split('\n')[0] : 'unknown error',
    );
    return null;
  }
};

export const AdminAuditService = {
  record,
  recordDenied,
  ensurePartitions,
  resetDenialRateLimit,
};
