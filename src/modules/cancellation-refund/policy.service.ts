import { randomUUID } from 'node:crypto';
import type {
  CancellationPolicy,
  CancellationPolicyScenario,
  CancellationSource,
  Prisma,
  Ride,
} from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { buildPaginationMeta } from '../../types/api.types';
import { AdminAuditService } from '../admin/admin-audit.service';
import type { FinanceAdmin } from '../earning/earning.approval';
import { canonicalRideStatus } from '../ride/ride.constant';
import { CANCELLATION_CURRENCY, PERMISSION } from './cancellation-refund.constant';
import { CancellationRefundErrors } from './cancellation-refund.errors';
import type { PolicyBody, PolicyListQuery } from './cancellation-refund.validation';

/**
 * §6. A policy version never changes. A new version is created inactive and replaces the active one
 * when it is activated, so a cancellation always points at the exact rules it was judged by.
 */

const audit = (
  tx: TransactionClient,
  actor: FinanceAdmin,
  event: 'created' | 'activated' | 'deactivated',
  policy: CancellationPolicy,
  reason: string,
): Promise<unknown> =>
  AdminAuditService.record(tx, {
    actor: { type: actor.role, userId: actor.userId, sessionId: actor.sessionId ?? null },
    module: 'cancellation-refund',
    eventType: `cancellation.policy.${event}`,
    action: event === 'created' ? 'CREATE' : 'STATUS_CHANGE',
    resourceType: 'CANCELLATION_POLICY',
    resourceId: policy.id,
    permissionCode: PERMISSION.POLICY_MANAGE,
    stepUp: actor.stepUp ?? null,
    reason,
    changedFields: ['isActive'],
    after: { policyKey: policy.policyKey, version: policy.version, isActive: policy.isActive },
    requestId: actor.requestId ?? null,
  });

const find = async (
  policyId: string,
  db: TransactionClient = prisma,
): Promise<CancellationPolicy> => {
  const policy = await db.cancellationPolicy.findUnique({ where: { id: policyId } });
  if (!policy) throw CancellationRefundErrors.policyNotFound();
  return policy;
};

const lockKey = async (tx: TransactionClient, policyKey: string): Promise<void> => {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`cancellation-policy:${policyKey}`}))`;
};

/** Creates a policy, or the next version of the one `basedOnPolicyId` belongs to. */
const create = async (
  actor: FinanceAdmin,
  { reason, basedOnPolicyId, ...rules }: PolicyBody,
): Promise<CancellationPolicy> =>
  prisma.$transaction(async (tx) => {
    let policyKey: string = randomUUID();
    let version = 1;
    if (basedOnPolicyId) {
      ({ policyKey } = await find(basedOnPolicyId, tx));
      await lockKey(tx, policyKey);
      const latest = await tx.cancellationPolicy.aggregate({
        where: { policyKey },
        _max: { version: true },
      });
      version = (latest._max.version ?? 0) + 1;
    }
    const policy = await tx.cancellationPolicy.create({
      data: {
        ...rules,
        policyKey,
        version,
        allocation: rules.allocation ?? undefined,
        currency: CANCELLATION_CURRENCY,
        createdBy: actor.userId,
        updatedBy: actor.userId,
      },
    });
    await audit(tx, actor, 'created', policy, reason);
    return policy;
  });

const activate = async (
  actor: FinanceAdmin,
  policyId: string,
  reason: string,
): Promise<CancellationPolicy> =>
  prisma.$transaction(async (tx) => {
    const { policyKey } = await find(policyId, tx);
    await lockKey(tx, policyKey);
    const policy = await find(policyId, tx);
    if (policy.isActive) throw CancellationRefundErrors.policyActive();
    if (policy.effectiveUntil && policy.effectiveUntil <= new Date()) {
      throw CancellationRefundErrors.policyInvalid('The effective period is already over.');
    }
    await tx.cancellationPolicy.updateMany({
      where: { policyKey, isActive: true },
      data: { isActive: false, updatedBy: actor.userId },
    });
    const active = await tx.cancellationPolicy.update({
      where: { id: policyId },
      data: { isActive: true, updatedBy: actor.userId },
    });
    await audit(tx, actor, 'activated', active, reason);
    return active;
  });

const deactivate = async (
  actor: FinanceAdmin,
  policyId: string,
  reason: string,
): Promise<CancellationPolicy> =>
  prisma.$transaction(async (tx) => {
    const { policyKey } = await find(policyId, tx);
    await lockKey(tx, policyKey);
    if (!(await find(policyId, tx)).isActive) throw CancellationRefundErrors.policyInactive();
    const policy = await tx.cancellationPolicy.update({
      where: { id: policyId },
      data: { isActive: false, updatedBy: actor.userId },
    });
    await audit(tx, actor, 'deactivated', policy, reason);
    return policy;
  });

const list = async ({ page, limit, ...filters }: PolicyListQuery) => {
  const [total, policies] = await prisma.$transaction([
    prisma.cancellationPolicy.count({ where: filters }),
    prisma.cancellationPolicy.findMany({
      where: filters,
      orderBy: [{ createdAt: 'desc' }, { version: 'desc' }],
      skip: (page - 1) * limit,
      take: limit,
    }),
  ]);
  return { policies, meta: buildPaginationMeta(total, page, limit) };
};

// ----------------------------------------------------------------------------------- resolution

export interface PolicyContext {
  source: CancellationSource;
  scenario: CancellationPolicyScenario;
  ride: Pick<Ride, 'status' | 'rideType' | 'arrivedAt'>;
  at: Date;
}

/** When the free waiting time that started with the authoritative arrival is over. */
export const waitingEndsAt = (
  startedAt: Date | null,
  waitingPeriodSeconds: number | null,
): Date | null =>
  startedAt && waitingPeriodSeconds !== null
    ? new Date(startedAt.getTime() + waitingPeriodSeconds * 1_000)
    : null;

const needsWaiting = (policy: CancellationPolicy): boolean =>
  (policy.conditions as { afterWaitingPeriod?: boolean } | null)?.afterWaitingPeriod === true;

const applies = (policy: CancellationPolicy, { ride, at }: PolicyContext): boolean => {
  const statuses = policy.applicableRideStatuses.map(canonicalRideStatus);
  if (statuses.length > 0 && !statuses.includes(canonicalRideStatus(ride.status))) return false;
  if (policy.applicableRideTypes.length > 0) {
    if (!ride.rideType || !policy.applicableRideTypes.includes(ride.rideType)) return false;
  }
  if (!needsWaiting(policy)) return true;
  const end = waitingEndsAt(ride.arrivedAt, policy.waitingPeriodSeconds);
  return end !== null && end <= at;
};

const specificity = (policy: CancellationPolicy): number =>
  (needsWaiting(policy) ? 4 : 0) +
  (policy.applicableRideStatuses.length > 0 ? 2 : 0) +
  (policy.applicableRideTypes.length > 0 ? 1 : 0);

/** The most specific policy in force, then the latest start. Null: no approved policy applies. */
const resolve = async (
  db: TransactionClient,
  context: PolicyContext,
): Promise<CancellationPolicy | null> => {
  const candidates = await db.cancellationPolicy.findMany({
    where: {
      isActive: true,
      scenario: context.scenario,
      applicableActor: context.source,
      effectiveFrom: { lte: context.at },
      OR: [{ effectiveUntil: null }, { effectiveUntil: { gt: context.at } }],
    },
  });
  const [best] = candidates
    .filter((policy) => applies(policy, context))
    .sort(
      (a, b) =>
        specificity(b) - specificity(a) ||
        b.effectiveFrom.getTime() - a.effectiveFrom.getTime() ||
        a.policyKey.localeCompare(b.policyKey),
    );
  return best ?? null;
};

/** Everything needed to explain the decision later, whatever happens to the policy (§6.1). */
const snapshot = (policy: CancellationPolicy): Prisma.InputJsonObject =>
  JSON.parse(JSON.stringify(policy)) as Prisma.InputJsonObject;

export const CancellationPolicyService = {
  create,
  activate,
  deactivate,
  list,
  get: (policyId: string) => find(policyId),
  resolve,
  snapshot,
};
