import { randomUUID } from 'node:crypto';
import { Prisma, type AssociationContractType, type DriverEarningPolicy } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { config } from '../../config';
import { buildPaginationMeta } from '../../types/api.types';
import type { TMeta } from '../../utils/sendResponse';
import { AdminAuditService } from '../admin/admin-audit.service';
import { EARNING_CURRENCY } from './earning.constant';
import { EarningErrors } from './earning.errors';
import type { PolicyBody, PolicyListQuery } from './earning.validation';

/**
 * Versioned earning policies (§5). A change is a new version; the version that applied when a Ride
 * completed is found by its effective window, even after it was superseded.
 */

export interface PolicyActor {
  userId: string;
  role: 'ADMIN' | 'SUPER_ADMIN' | 'TVDE_OPERATOR';
  sessionId?: string | null;
  requestId?: string | null;
  stepUp?: { scope: string; verifiedAt: Date } | null;
  /** Set for an Operator: it may only see and change policies it owns. */
  operatorId?: string;
}

const audit = async (
  tx: TransactionClient,
  actor: PolicyActor,
  policy: DriverEarningPolicy,
  event: 'created' | 'activated' | 'deactivated',
  previousStatus: string | null,
): Promise<void> => {
  const summary = { status: policy.status, policyKey: policy.policyKey, version: policy.version };
  if (actor.role === 'TVDE_OPERATOR') {
    await tx.auditLog.create({
      data: {
        actorId: actor.userId,
        actorRole: actor.role,
        action: `EARNING_POLICY_${event.toUpperCase()}`,
        resourceType: 'DRIVER_EARNING_POLICY',
        resourceId: policy.id,
        before: previousStatus ? { status: previousStatus } : undefined,
        after: summary,
      },
    });
    return;
  }
  await AdminAuditService.record(tx, {
    actor: { type: actor.role, userId: actor.userId, sessionId: actor.sessionId ?? null },
    module: 'earning',
    eventType: `earning.policy.${event}`,
    action: event === 'created' ? 'CREATE' : 'STATUS_CHANGE',
    resourceType: 'DRIVER_EARNING_POLICY',
    resourceId: policy.id,
    stepUp: actor.stepUp ?? null,
    changedFields: ['status'],
    before: previousStatus ? { status: previousStatus } : undefined,
    after: summary,
    requestId: actor.requestId ?? null,
  });
};

const scopeOf = (actor: PolicyActor): Prisma.DriverEarningPolicyWhereInput =>
  actor.operatorId ? { ownerOperatorId: actor.operatorId } : {};

const find = async (
  actor: PolicyActor,
  policyId: string,
  db: TransactionClient = prisma,
): Promise<DriverEarningPolicy> => {
  const policy = await db.driverEarningPolicy.findFirst({
    where: { id: policyId, ...scopeOf(actor) },
  });
  if (!policy) throw EarningErrors.policyNotFound();
  return policy;
};

/** One change at a time per policy, so version numbers and the active version never race. */
const lockPolicy = async (tx: TransactionClient, policyKey: string): Promise<void> => {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`earning-policy:${policyKey}`}))`;
};

const assertComplete = (dto: PolicyBody): void => {
  const missing = (field: string): Error =>
    EarningErrors.policyInvalid(`A ${dto.earningType} policy needs ${field}.`);
  if (dto.earningType === 'FIXED' && !dto.fixedAmount) throw missing('fixedAmount');
  if (dto.earningType === 'PERCENTAGE' && !dto.percentageRate) throw missing('percentageRate');
  if (dto.earningType === 'DISTANCE_BASED' && !dto.perKmRate) throw missing('perKmRate');
  if (dto.earningType === 'TIME_BASED' && !dto.perMinuteRate) throw missing('perMinuteRate');
  const parts = [dto.fixedAmount, dto.percentageRate, dto.perKmRate, dto.perMinuteRate].filter(
    Boolean,
  );
  if (dto.earningType === 'HYBRID' && parts.length < 2) throw missing('at least two earning rates');
  if (dto.percentageRate && dto.eligibleFareComponents.length === 0) {
    throw missing('eligibleFareComponents, the fare components that form its earning base');
  }
  if (dto.commissionType === 'NONE' && Number(dto.commissionValue) > 0) {
    throw EarningErrors.policyInvalid('A commissionValue needs a commissionType.');
  }
  if (dto.commissionType === 'PERCENTAGE' && Number(dto.commissionValue) > 100) {
    throw EarningErrors.policyInvalid('A percentage commission cannot exceed 100.');
  }
  if (dto.currency && dto.currency !== EARNING_CURRENCY) {
    throw EarningErrors.policyInvalid(`Only ${EARNING_CURRENCY} policies are supported.`);
  }
  if (dto.effectiveUntil && dto.effectiveUntil <= dto.effectiveFrom) {
    throw EarningErrors.policyInvalid('effectiveUntil must be after effectiveFrom.');
  }
};

const write = async (
  tx: TransactionClient,
  actor: PolicyActor,
  dto: PolicyBody,
  identity: { policyKey: string; version: number; ownerOperatorId: string | null },
): Promise<DriverEarningPolicy> => {
  const operators = identity.ownerOperatorId ? [identity.ownerOperatorId] : dto.applicableOperators;
  if (operators.length > 0) {
    const known = await tx.tvdeOperator.count({ where: { id: { in: operators } } });
    if (known !== new Set(operators).size) {
      throw EarningErrors.policyInvalid(
        'applicableOperators names an Operator that does not exist.',
      );
    }
  }
  const policy = await tx.driverEarningPolicy.create({
    data: {
      ...identity,
      name: dto.name,
      description: dto.description ?? null,
      earningType: dto.earningType,
      fixedAmount: dto.fixedAmount ?? null,
      percentageRate: dto.percentageRate ?? null,
      perKmRate: dto.perKmRate ?? null,
      perMinuteRate: dto.perMinuteRate ?? null,
      commissionType: dto.commissionType,
      commissionValue: dto.commissionValue,
      fixedDeduction: dto.fixedDeduction,
      eligibleFareComponents: [...new Set(dto.eligibleFareComponents)],
      excludeIncludedTax: dto.excludeIncludedTax,
      applicableRideTypes: dto.applicableRideTypes,
      applicableOperators: operators,
      applicableContractTypes: dto.applicableContractTypes,
      effectiveFrom: dto.effectiveFrom,
      effectiveUntil: dto.effectiveUntil ?? null,
      currency: EARNING_CURRENCY,
      createdById: actor.userId,
      updatedById: actor.userId,
    },
  });
  await audit(tx, actor, policy, 'created', null);
  return policy;
};

const create = async (actor: PolicyActor, dto: PolicyBody): Promise<DriverEarningPolicy> => {
  assertComplete(dto);
  return prisma.$transaction((tx) =>
    write(tx, actor, dto, {
      policyKey: randomUUID(),
      version: 1,
      ownerOperatorId: actor.operatorId ?? null,
    }),
  );
};

const createVersion = async (
  actor: PolicyActor,
  policyId: string,
  dto: PolicyBody,
): Promise<DriverEarningPolicy> => {
  assertComplete(dto);
  return prisma.$transaction(async (tx) => {
    const { policyKey, ownerOperatorId } = await find(actor, policyId, tx);
    await lockPolicy(tx, policyKey);
    const latest = await tx.driverEarningPolicy.findFirstOrThrow({
      where: { policyKey },
      orderBy: { version: 'desc' },
      select: { version: true },
    });
    return write(tx, actor, dto, { policyKey, version: latest.version + 1, ownerOperatorId });
  });
};

/** What the platform pays is its own decision, unless the Operator is the one who pays. */
const assertMayPutInForce = (actor: PolicyActor): void => {
  if (actor.role === 'TVDE_OPERATOR' && config.driverEarnings.payoutResponsibility !== 'OPERATOR') {
    throw EarningErrors.policyAdminApprovalRequired();
  }
};

const activate = async (actor: PolicyActor, policyId: string): Promise<DriverEarningPolicy> =>
  prisma.$transaction(async (tx) => {
    assertMayPutInForce(actor);
    const { policyKey } = await find(actor, policyId, tx);
    await lockPolicy(tx, policyKey);
    const policy = await find(actor, policyId, tx);
    if (policy.status !== 'DRAFT') throw EarningErrors.policyTransition(policy.status);
    const now = new Date();
    if (policy.effectiveUntil && policy.effectiveUntil <= now)
      throw EarningErrors.policyEffectiveDate();
    // A start date that passed while the version was a draft begins now, never retroactively.
    const effectiveFrom = policy.effectiveFrom > now ? policy.effectiveFrom : now;

    const current = await tx.driverEarningPolicy.findFirst({
      where: { policyKey, status: 'ACTIVE' },
    });
    if (current) {
      const until = current.effectiveFrom > effectiveFrom ? current.effectiveFrom : effectiveFrom;
      await tx.driverEarningPolicy.update({
        where: { id: current.id },
        data: {
          status: 'SUPERSEDED',
          effectiveUntil:
            current.effectiveUntil && current.effectiveUntil < until
              ? current.effectiveUntil
              : until,
          updatedById: actor.userId,
        },
      });
    }
    const active = await tx.driverEarningPolicy.update({
      where: { id: policy.id },
      data: { status: 'ACTIVE', effectiveFrom, updatedById: actor.userId },
    });
    await audit(tx, actor, active, 'activated', 'DRAFT');
    return active;
  });

const deactivate = async (actor: PolicyActor, policyId: string): Promise<DriverEarningPolicy> =>
  prisma.$transaction(async (tx) => {
    assertMayPutInForce(actor);
    const { policyKey } = await find(actor, policyId, tx);
    await lockPolicy(tx, policyKey);
    const policy = await find(actor, policyId, tx);
    if (policy.status !== 'ACTIVE' && policy.status !== 'DRAFT') {
      throw EarningErrors.policyTransition(policy.status);
    }
    const now = new Date();
    // A draft never applied, so its window closes empty and it can never match an earlier Ride.
    const end =
      policy.status === 'DRAFT' || policy.effectiveFrom > now ? policy.effectiveFrom : now;
    const inactive = await tx.driverEarningPolicy.update({
      where: { id: policy.id },
      data: {
        status: 'INACTIVE',
        effectiveUntil:
          policy.effectiveUntil && policy.effectiveUntil < end ? policy.effectiveUntil : end,
        updatedById: actor.userId,
      },
    });
    await audit(tx, actor, inactive, 'deactivated', policy.status);
    return inactive;
  });

const list = async (
  actor: PolicyActor,
  query: PolicyListQuery,
): Promise<{ policies: DriverEarningPolicy[]; meta: TMeta }> => {
  const where: Prisma.DriverEarningPolicyWhereInput = {
    ...scopeOf(actor),
    ...(query.status && { status: query.status }),
    ...(query.policyKey && { policyKey: query.policyKey }),
    ...(query.operatorId &&
      !actor.operatorId && { applicableOperators: { has: query.operatorId } }),
  };
  const [policies, total] = await Promise.all([
    prisma.driverEarningPolicy.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { version: 'desc' }],
      skip: (query.page - 1) * query.limit,
      take: query.limit,
    }),
    prisma.driverEarningPolicy.count({ where }),
  ]);
  return { policies, meta: buildPaginationMeta(total, query.page, query.limit) };
};

export interface PolicyContext {
  operatorId: string;
  rideType: string | null;
  contractType: AssociationContractType | null;
  /** The Ride's completion time. */
  at: Date;
}

const matches = (values: readonly string[], value: string | null): boolean =>
  values.length === 0 || (value !== null && values.includes(value));

/**
 * Overlapping policies resolve in a fixed order: the most specific one (Operator, then contract,
 * then Ride type), then the latest start, then the highest version, then the policy key.
 */
const resolve = async (
  db: TransactionClient,
  context: PolicyContext,
): Promise<DriverEarningPolicy | null> => {
  const inForce = await db.driverEarningPolicy.findMany({
    where: {
      status: { not: 'DRAFT' },
      effectiveFrom: { lte: context.at },
      OR: [{ effectiveUntil: null }, { effectiveUntil: { gt: context.at } }],
    },
  });
  const specificity = (policy: DriverEarningPolicy): number =>
    (policy.applicableOperators.length > 0 ? 4 : 0) +
    (policy.applicableContractTypes.length > 0 ? 2 : 0) +
    (policy.applicableRideTypes.length > 0 ? 1 : 0);
  const [best] = inForce
    .filter(
      (policy) =>
        matches(policy.applicableOperators, context.operatorId) &&
        matches(policy.applicableContractTypes, context.contractType) &&
        matches(policy.applicableRideTypes, context.rideType),
    )
    .sort(
      (a, b) =>
        specificity(b) - specificity(a) ||
        b.effectiveFrom.getTime() - a.effectiveFrom.getTime() ||
        b.version - a.version ||
        a.policyKey.localeCompare(b.policyKey),
    );
  return best ?? null;
};

export const EarningPolicyService = {
  create,
  createVersion,
  activate,
  deactivate,
  list,
  get: find,
  resolve,
};
