import { Prisma, type DriverEligibilityOverrideKind } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import {
  AdminAuditService,
  validateAuditReason,
  type AdminAuditEntryInput,
} from '../admin/admin-audit.service';
import { AppError, ConflictError, NotFoundError } from '../../utils/errors';
import { buildPaginationMeta } from '../../types/api.types';
import { EligibilityService } from '../driver/eligibility.service';
import { NotificationService, logNotificationFailure } from '../notification/notification.service';
import { EligibilityAccess } from './eligibility.access';
import { EXEMPTIBLE_REASON_CODES } from './eligibility.constant';
import {
  eligibilityAuditSelect,
  eligibilityHistorySelect,
  eligibilityOverrideSelect,
  eligibilityProfileSelect,
  presentEligibility,
  presentEligibilityAudit,
  presentEligibilityHistory,
  presentEligibilityItem,
  presentEligibilityOverride,
  presentEligibilityProfile,
} from './eligibility.presenter';
import type {
  EligibilityAuditQuery,
  EligibilityComplianceInput,
  EligibilityHistoryQuery,
  EligibilityListQuery,
  EligibilityOverrideInput,
  EligibilityRecheckInput,
  RevokeEligibilityOverrideInput,
} from './eligibility.validation';
import { driverUserId } from '../driver/driver.identity';

interface EligibilityActor {
  id: string;
  role: string;
  sessionId?: string | null;
  requestId?: string | null;
  correlationId?: string;
}

/** The `AdminAuditLog` entry of an administrator's eligibility decision, in its transaction. */
const recordEligibilityAudit = async (
  tx: TransactionClient,
  actor: EligibilityActor,
  entry: Pick<
    AdminAuditEntryInput,
    'eventType' | 'action' | 'resourceType' | 'resourceId' | 'targetUserId' | 'before' | 'after'
  > & { permissionCode?: string; reason?: string | null },
): Promise<void> => {
  const { reason, ...rest } = entry;
  await AdminAuditService.record(tx, {
    ...rest,
    module: 'eligibility',
    actor: {
      type: actor.role === 'SUPER_ADMIN' ? 'SUPER_ADMIN' : 'ADMIN',
      userId: actor.id,
      sessionId: actor.sessionId ?? null,
    },
    requestId: actor.requestId ?? null,
    correlationId: actor.correlationId,
    severity: 'NOTICE',
    // The reason stays on the eligibility record; the log takes it only without personal data.
    reason: reason && validateAuditReason(reason) === null ? reason : null,
  });
};

const LIVE_ASSOCIATION_STATUSES = ['ACTIVE', 'SUSPENDED', 'TERMINATION_REQUESTED'] as const;

const isUniqueViolation = (err: unknown): boolean =>
  err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';

const findProfile = async (driverProfileId: string) => {
  const profile = await prisma.driverProfile.findUnique({
    where: { id: driverProfileId },
    select: eligibilityProfileSelect,
  });
  // A Driver with no account yet has nothing to evaluate.
  if (!profile?.userId) throw new NotFoundError('Driver profile');
  return { ...profile, userId: profile.userId };
};

const scopeProfile = async (driverProfileId: string, operatorId?: string): Promise<void> => {
  if (operatorId) await EligibilityAccess.assertDriverInOperatorScope(driverProfileId, operatorId);
};

/** Marks lapsed active overrides EXPIRED, audits it and re-evaluates the affected Driver. */
const syncExpiredOverrides = async (driverProfileId: string): Promise<void> => {
  const now = new Date();
  const expired = await prisma.driverEligibilityOverride.findMany({
    where: {
      driverProfileId,
      status: 'ACTIVE',
      expiresAt: { not: null, lte: now },
    },
    select: { id: true, driverProfileId: true, kind: true, expiresAt: true },
  });
  if (expired.length === 0) return;

  const changedProfiles: string[] = [];
  await prisma.$transaction(async (tx) => {
    for (const row of expired) {
      const updated = await tx.driverEligibilityOverride.updateMany({
        where: { id: row.id, status: 'ACTIVE' },
        data: { status: 'EXPIRED' },
      });
      if (updated.count === 0) continue;
      changedProfiles.push(row.driverProfileId);
      await tx.driverEligibilityAudit.create({
        data: {
          driverProfileId: row.driverProfileId,
          action: 'OVERRIDE_EXPIRED',
          actorRole: 'SYSTEM',
          reason: 'Override expired automatically',
          metadata: {
            overrideId: row.id,
            kind: row.kind,
            expiresAt: row.expiresAt?.toISOString() ?? null,
          },
        },
      });
    }
  });

  if (changedProfiles.length > 0) {
    await EligibilityService.observeDriverProfiles(changedProfiles, 'OVERRIDE_CHANGE');
  }
};

const searchWhere = (search?: string): Prisma.DriverProfileWhereInput =>
  search
    ? {
        OR: [
          { licenseNumber: { contains: search, mode: 'insensitive' } },
          { imtDriverRegistrationNumber: { contains: search, mode: 'insensitive' } },
          { user: { is: { firstName: { contains: search, mode: 'insensitive' } } } },
          { user: { is: { lastName: { contains: search, mode: 'insensitive' } } } },
          { user: { is: { email: { contains: search, mode: 'insensitive' } } } },
          { user: { is: { phone: { contains: search, mode: 'insensitive' } } } },
        ],
      }
    : {};

const list = async (query: EligibilityListQuery, operatorId?: string) => {
  const scopedOperatorId = operatorId ?? query.operatorId;
  const where: Prisma.DriverProfileWhereInput = {
    isDeleted: false,
    ...(query.kycStatus ? { kycStatus: query.kycStatus } : {}),
    ...(query.isAvailable !== undefined ? { isAvailable: query.isAvailable } : {}),
    user: { is: { role: 'DRIVER', isDeleted: false } },
    ...(scopedOperatorId
      ? {
          operatorAssociations: {
            some: {
              tvdeOperatorId: scopedOperatorId,
              status: { in: [...LIVE_ASSOCIATION_STATUSES] },
            },
          },
        }
      : {}),
    ...searchWhere(query.search),
    userId: { not: null },
  };

  const profiles = await prisma.driverProfile.findMany({
    where,
    select: eligibilityProfileSelect,
    orderBy: { createdAt: 'desc' },
  });

  const results = await EligibilityService.evaluate(
    prisma,
    profiles.map(driverUserId),
  );
  await EligibilityService.observe([...results.values()], 'MANUAL_CHECK');

  const items = profiles.flatMap((profile) => {
    const result = results.get(driverUserId(profile));
    if (!result) return [];
    if (query.status !== undefined && result.status !== query.status) return [];
    if (query.eligible !== undefined && result.eligible !== query.eligible) return [];
    if (query.qualified !== undefined && result.qualified !== query.qualified) return [];
    if (query.reasonCode) {
      const codes: string[] = [
        ...result.reasonCodes,
        ...result.reasons.map((reason) => reason.code),
        ...result.warnings.map((reason) => reason.code),
      ];
      if (!codes.includes(query.reasonCode)) return [];
    }
    if (query.scope) {
      const scopes = [...result.reasons, ...result.warnings].map((reason) => reason.scope);
      if (!scopes.includes(query.scope)) return [];
    }
    return [presentEligibilityItem(profile, result)];
  });

  const total = items.length;
  const start = (query.page - 1) * query.limit;
  return {
    items: items.slice(start, start + query.limit),
    meta: buildPaginationMeta(total, query.page, query.limit),
  };
};

const complianceSelect = {
  criminalRecordStatus: true,
  criminalRecordCheckedAt: true,
  criminalRecordValidUntil: true,
  imtRegistrationExpiresAt: true,
} as const satisfies Prisma.DriverProfileSelect;

const complianceSnapshot = (
  row: Prisma.DriverProfileGetPayload<{ select: typeof complianceSelect }>,
) => ({
  criminalRecordStatus: row.criminalRecordStatus,
  criminalRecordCheckedAt: row.criminalRecordCheckedAt?.toISOString() ?? null,
  criminalRecordValidUntil: row.criminalRecordValidUntil?.toISOString() ?? null,
  imtRegistrationExpiresAt: row.imtRegistrationExpiresAt?.toISOString() ?? null,
});

/** `operatorId` is set for Operator callers, who never receive the `compliance` block. */
const get = async (driverProfileId: string, operatorId?: string) => {
  await scopeProfile(driverProfileId, operatorId);
  await syncExpiredOverrides(driverProfileId);

  const profile = await findProfile(driverProfileId);
  const result = await EligibilityService.evaluateOne(prisma, profile.userId);
  await EligibilityService.observe([result], 'MANUAL_CHECK');

  const [compliance, overrides, history, audit] = await Promise.all([
    operatorId
      ? null
      : prisma.driverProfile.findUniqueOrThrow({
          where: { id: driverProfileId },
          select: complianceSelect,
        }),
    prisma.driverEligibilityOverride.findMany({
      where: { driverProfileId },
      orderBy: { createdAt: 'desc' },
      take: 20,
      select: eligibilityOverrideSelect,
    }),
    prisma.driverEligibilityHistory.findMany({
      where: { driverProfileId },
      orderBy: { seq: 'desc' },
      take: 20,
      select: eligibilityHistorySelect,
    }),
    prisma.driverEligibilityAudit.findMany({
      where: { driverProfileId },
      orderBy: { createdAt: 'desc' },
      take: 20,
      select: eligibilityAuditSelect,
    }),
  ]);

  return {
    driver: presentEligibilityProfile(profile),
    ...(compliance ? { compliance: complianceSnapshot(compliance) } : {}),
    eligibility: presentEligibility(result),
    overrides: overrides.map((override) => presentEligibilityOverride(override)),
    history: history.map((entry) => presentEligibilityHistory(entry)),
    audit: audit.map((entry) => presentEligibilityAudit(entry)),
  };
};

const queryHistory = async (driverProfileId: string, query: EligibilityHistoryQuery) => {
  const where: Prisma.DriverEligibilityHistoryWhereInput = {
    driverProfileId,
    ...(query.trigger ? { trigger: query.trigger } : {}),
    ...(query.eligible !== undefined ? { eligible: query.eligible } : {}),
  };

  const [total, rows] = await Promise.all([
    prisma.driverEligibilityHistory.count({ where }),
    prisma.driverEligibilityHistory.findMany({
      where,
      orderBy: { seq: 'desc' },
      skip: (query.page - 1) * query.limit,
      take: query.limit,
      select: eligibilityHistorySelect,
    }),
  ]);

  return {
    items: rows.map((row) => presentEligibilityHistory(row)),
    meta: buildPaginationMeta(total, query.page, query.limit),
  };
};

const getHistory = async (
  driverProfileId: string,
  query: EligibilityHistoryQuery,
  operatorId?: string,
) => {
  await scopeProfile(driverProfileId, operatorId);
  const profile = await findProfile(driverProfileId);
  const result = await queryHistory(profile.id, query);
  return {
    driverProfileId: profile.id,
    driverUserId: profile.userId,
    ...result,
  };
};

const getDriverHistory = async (driverUserId: string, query: EligibilityHistoryQuery) => {
  const profile = await prisma.driverProfile.findUnique({
    where: { userId: driverUserId },
    select: { id: true, userId: true },
  });
  if (!profile) throw new NotFoundError('Driver profile');
  const result = await queryHistory(profile.id, query);
  return {
    driverProfileId: profile.id,
    driverUserId: profile.userId,
    ...result,
  };
};

const getAudit = async (
  driverProfileId: string,
  query: EligibilityAuditQuery,
  operatorId?: string,
) => {
  await scopeProfile(driverProfileId, operatorId);
  const profile = await findProfile(driverProfileId);
  const where: Prisma.DriverEligibilityAuditWhereInput = {
    driverProfileId: profile.id,
    ...(query.action ? { action: query.action } : {}),
  };

  const [total, rows] = await Promise.all([
    prisma.driverEligibilityAudit.count({ where }),
    prisma.driverEligibilityAudit.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (query.page - 1) * query.limit,
      take: query.limit,
      select: eligibilityAuditSelect,
    }),
  ]);

  return {
    driverProfileId: profile.id,
    driverUserId: profile.userId,
    items: rows.map((row) => presentEligibilityAudit(row)),
    meta: buildPaginationMeta(total, query.page, query.limit),
  };
};

const recheck = async (
  actor: EligibilityActor,
  driverProfileId: string,
  input: EligibilityRecheckInput,
  operatorId?: string,
) => {
  await scopeProfile(driverProfileId, operatorId);
  await syncExpiredOverrides(driverProfileId);

  const profile = await findProfile(driverProfileId);
  const result = await EligibilityService.evaluateOne(prisma, profile.userId);
  await EligibilityService.observe([result], 'MANUAL_CHECK');

  await prisma.driverEligibilityAudit.create({
    data: {
      driverProfileId: profile.id,
      action: 'RECHECKED',
      actorId: actor.id,
      actorRole: actor.role,
      reason: input.note ?? null,
      metadata: {
        eligible: result.eligible,
        qualified: result.qualified,
        reasonCodes: result.reasons.map((reason) => reason.code),
      },
    },
  });

  return {
    driver: presentEligibilityProfile(profile),
    eligibility: presentEligibility(result),
  };
};

/**
 * Records an Admin's verification of the criminal record and the IMT driver registration. These
 * are the only writers of those fields: a Driver or Operator can never declare them.
 */
const verifyCompliance = async (
  actor: EligibilityActor,
  driverProfileId: string,
  input: EligibilityComplianceInput,
) => {
  const compliance = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "driver_profiles" WHERE "id" = ${driverProfileId} FOR UPDATE`;
    const current = await tx.driverProfile.findFirst({
      where: { id: driverProfileId, isDeleted: false },
      select: { ...complianceSelect, imtDriverRegistrationNumber: true, userId: true },
    });
    if (!current) throw new NotFoundError('Driver profile');
    if (input.imtRegistrationExpiresAt && !current.imtDriverRegistrationNumber?.trim()) {
      throw new ConflictError('The Driver has no IMT registration number to verify.');
    }

    const updated = await tx.driverProfile.update({
      where: { id: driverProfileId },
      data: {
        ...(input.criminalRecordStatus
          ? {
              criminalRecordStatus: input.criminalRecordStatus,
              criminalRecordCheckedAt: new Date(),
              criminalRecordValidUntil: input.criminalRecordValidUntil ?? null,
            }
          : {}),
        ...(input.imtRegistrationExpiresAt !== undefined
          ? { imtRegistrationExpiresAt: input.imtRegistrationExpiresAt }
          : {}),
      },
      select: complianceSelect,
    });

    await tx.driverEligibilityAudit.create({
      data: {
        driverProfileId,
        action: 'COMPLIANCE_VERIFIED',
        actorId: actor.id,
        actorRole: actor.role,
        reason: input.note ?? null,
        metadata: { before: complianceSnapshot(current), after: complianceSnapshot(updated) },
      },
    });
    await recordEligibilityAudit(tx, actor, {
      eventType: 'eligibility.compliance.verified',
      action: 'VERIFY',
      resourceType: 'DRIVER_COMPLIANCE',
      resourceId: driverProfileId,
      targetUserId: current.userId,
      permissionCode: 'admin:driver-document:verify',
      reason: input.note,
      before: complianceSnapshot(current),
      after: complianceSnapshot(updated),
    });

    return updated;
  });

  await EligibilityService.observeDriverByProfileId(driverProfileId, 'DOCUMENT_REVIEW');

  const profile = await findProfile(driverProfileId);
  const result = await EligibilityService.evaluateOne(prisma, profile.userId);

  return {
    driver: presentEligibilityProfile(profile),
    compliance: complianceSnapshot(compliance),
    eligibility: presentEligibility(result),
  };
};

const notifyOverride = (
  driverUserId: string,
  kind: DriverEligibilityOverrideKind,
  action: 'created' | 'revoked',
): void => {
  const title =
    action === 'created'
      ? kind === 'BLOCK'
        ? 'Eligibility restricted'
        : 'Eligibility exemption applied'
      : 'Eligibility override lifted';
  const message =
    action === 'created'
      ? kind === 'BLOCK'
        ? 'An administrator has restricted your eligibility to receive rides. Please contact support.'
        : 'An administrator has applied a temporary eligibility exemption to your account.'
      : 'An administrator has lifted an eligibility override. Your eligibility has been recalculated.';

  void NotificationService.dispatch({
    userId: driverUserId,
    type: 'SECURITY',
    title,
    message,
    data: { kind, action },
  }).catch(logNotificationFailure('eligibility-override'));
};

const createOverride = async (
  actor: EligibilityActor,
  driverProfileId: string,
  input: EligibilityOverrideInput,
) => {
  await scopeProfile(driverProfileId);
  await syncExpiredOverrides(driverProfileId);
  const profile = await findProfile(driverProfileId);

  try {
    await prisma.$transaction(async (tx) => {
      const existing = await tx.driverEligibilityOverride.findFirst({
        where: { driverProfileId: profile.id, kind: input.kind, status: 'ACTIVE' },
        select: { id: true },
      });
      if (existing) {
        throw new AppError(
          `An active ${input.kind} override already exists for this Driver. Revoke it first.`,
          409,
          'ELIGIBILITY_OVERRIDE_CONFLICT',
        );
      }

      const reasonCodes =
        input.kind === 'EXEMPTION' ? (input.reasonCodes ?? []).filter((code) =>
          (EXEMPTIBLE_REASON_CODES as readonly string[]).includes(code),
        ) : [];

      const override = await tx.driverEligibilityOverride.create({
        data: {
          driverProfileId: profile.id,
          kind: input.kind,
          reasonCodes,
          reason: input.reason,
          startsAt: input.startsAt ?? new Date(),
          expiresAt: input.expiresAt ?? null,
          createdById: actor.id,
        },
        select: { id: true, kind: true, startsAt: true, expiresAt: true },
      });

      await tx.driverEligibilityAudit.create({
        data: {
          driverProfileId: profile.id,
          action: 'OVERRIDE_CREATED',
          actorId: actor.id,
          actorRole: actor.role,
          reason: input.reason,
          metadata: {
            overrideId: override.id,
            kind: override.kind,
            reasonCodes,
            startsAt: override.startsAt.toISOString(),
            expiresAt: override.expiresAt?.toISOString() ?? null,
            note: input.note ?? null,
          },
        },
      });
      await recordEligibilityAudit(tx, actor, {
        eventType: 'eligibility.override.created',
        action: 'OVERRIDE',
        resourceType: 'ELIGIBILITY_OVERRIDE',
        resourceId: override.id,
        targetUserId: profile.userId,
        reason: input.reason,
        after: { kind: override.kind, status: 'ACTIVE' },
      });
    });
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw new AppError(
        `An active ${input.kind} override already exists for this Driver. Revoke it first.`,
        409,
        'ELIGIBILITY_OVERRIDE_CONFLICT',
      );
    }
    throw err;
  }

  await EligibilityService.observeDriverProfiles([profile.id], 'OVERRIDE_CHANGE');
  notifyOverride(profile.userId, input.kind, 'created');
  return get(profile.id);
};

const revokeOverride = async (
  actor: EligibilityActor,
  driverProfileId: string,
  overrideId: string,
  input: RevokeEligibilityOverrideInput,
) => {
  await scopeProfile(driverProfileId);
  await syncExpiredOverrides(driverProfileId);
  const profile = await findProfile(driverProfileId);

  const override = await prisma.$transaction(async (tx) => {
    const current = await tx.driverEligibilityOverride.findFirst({
      where: { id: overrideId, driverProfileId: profile.id },
      select: { id: true, kind: true, status: true, expiresAt: true },
    });
    if (!current) throw new NotFoundError('Eligibility override');

    if (current.status === 'EXPIRED') {
      throw new AppError(
        'This override has already expired.',
        409,
        'ELIGIBILITY_OVERRIDE_EXPIRED',
      );
    }
    if (current.status === 'REVOKED') {
      throw new AppError(
        'This override has already been revoked.',
        409,
        'ELIGIBILITY_OVERRIDE_ALREADY_REVOKED',
      );
    }

    const updated = await tx.driverEligibilityOverride.updateMany({
      where: { id: current.id, status: 'ACTIVE' },
      data: {
        status: 'REVOKED',
        revokedAt: new Date(),
        revokedById: actor.id,
        revocationReason: input.reason,
      },
    });
    if (updated.count === 0) {
      throw new AppError(
        'The override changed while it was being revoked. Reload and try again.',
        409,
        'ELIGIBILITY_OVERRIDE_CONFLICT',
      );
    }

    await tx.driverEligibilityAudit.create({
      data: {
        driverProfileId: profile.id,
        action: 'OVERRIDE_REVOKED',
        actorId: actor.id,
        actorRole: actor.role,
        reason: input.reason,
        metadata: {
          overrideId: current.id,
          kind: current.kind,
          expiresAt: current.expiresAt?.toISOString() ?? null,
        },
      },
    });
    await recordEligibilityAudit(tx, actor, {
      eventType: 'eligibility.override.revoked',
      action: 'REVOKE',
      resourceType: 'ELIGIBILITY_OVERRIDE',
      resourceId: current.id,
      targetUserId: profile.userId,
      reason: input.reason,
      before: { kind: current.kind, status: 'ACTIVE' },
      after: { kind: current.kind, status: 'REVOKED' },
    });

    return current;
  });

  await EligibilityService.observeDriverProfiles([profile.id], 'OVERRIDE_CHANGE');
  notifyOverride(profile.userId, override.kind, 'revoked');
  return get(profile.id);
};

export const EligibilityManagementService = {
  list,
  get,
  getHistory,
  getDriverHistory,
  getAudit,
  recheck,
  verifyCompliance,
  createOverride,
  revokeOverride,
  syncExpiredOverrides,
};
