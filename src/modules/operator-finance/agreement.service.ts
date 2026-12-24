import { randomUUID } from 'node:crypto';
import type { OperatorAgreementStatus, OperatorCommercialAgreement, Prisma } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { buildPaginationMeta } from '../../types/api.types';
import type { TMeta } from '../../utils/sendResponse';
import { SYSTEM_ACTOR, type FinanceActor } from '../earning/earning.state';
import {
  AGREEMENT_TRANSITIONS,
  OPERATOR_FINANCE_CURRENCY,
  SUBJECT,
} from './operator-finance.constant';
import { OperatorFinanceErrors, RevenueCalculationError } from './operator-finance.errors';
import { notifyOperatorFinance } from './operator-finance.notification';
import { lockOperatorPayable, recordHistory } from './operator-finance.state';
import type { AgreementBody, AgreementListQuery } from './operator-finance.validation';

/**
 * Versioned commercial agreements (§5). A change is a new version; the one that applied when a Ride
 * completed is found by its effective window [effectiveFrom, effectiveUntil).
 */

const assertDates = (effectiveFrom: Date, effectiveUntil: Date | null, now = new Date()): void => {
  if (effectiveUntil && (effectiveUntil <= effectiveFrom || effectiveUntil <= now)) {
    throw OperatorFinanceErrors.agreementDates();
  }
};

const lock = async (
  tx: TransactionClient,
  agreementId: string,
): Promise<OperatorCommercialAgreement> => {
  const seen = await tx.operatorCommercialAgreement.findUnique({
    where: { id: agreementId },
    select: { operatorId: true },
  });
  if (!seen) throw OperatorFinanceErrors.agreementNotFound();
  await lockOperatorPayable(tx, seen.operatorId);
  return tx.operatorCommercialAgreement.findUniqueOrThrow({ where: { id: agreementId } });
};

const change = async (
  tx: TransactionClient,
  agreement: OperatorCommercialAgreement,
  to: OperatorAgreementStatus,
  actor: FinanceActor,
  reason: string | null,
  data: Prisma.OperatorCommercialAgreementUncheckedUpdateInput = {},
): Promise<OperatorCommercialAgreement> => {
  const from = agreement.agreementStatus;
  if (!AGREEMENT_TRANSITIONS[from].includes(to)) {
    throw OperatorFinanceErrors.agreementTransition(from, to);
  }
  const updated = await tx.operatorCommercialAgreement.update({
    where: { id: agreement.id },
    data: { ...data, agreementStatus: to, ...(actor.userId && { updatedBy: actor.userId }) },
  });
  await recordHistory(tx, {
    operatorId: agreement.operatorId,
    subjectType: SUBJECT.AGREEMENT,
    subjectId: agreement.id,
    action: to,
    previousStatus: from,
    newStatus: to,
    actor,
    reason,
    metadata: { agreementKey: agreement.agreementKey, version: agreement.version },
  });
  return updated;
};

const write = async (
  tx: TransactionClient,
  actor: FinanceActor,
  identity: { agreementKey: string; version: number; operatorId: string },
  dto: AgreementBody,
): Promise<OperatorCommercialAgreement> => {
  assertDates(dto.effectiveFrom, dto.effectiveUntil ?? null);
  const agreement = await tx.operatorCommercialAgreement.create({
    data: {
      ...identity,
      agreementName: dto.agreementName,
      agreementType: dto.agreementType,
      revenueModel: dto.revenueModel,
      platformCommissionType: dto.platformCommissionType,
      platformCommissionValue: dto.platformCommissionValue ?? null,
      operatorShareType: dto.operatorShareType,
      operatorShareValue: dto.operatorShareValue ?? null,
      fixedServiceFee: dto.fixedServiceFee,
      eligibleFareComponents: dto.eligibleFareComponents,
      excludeIncludedTax: dto.excludeIncludedTax,
      applicableRideTypes: dto.applicableRideTypes,
      currency: OPERATOR_FINANCE_CURRENCY,
      effectiveFrom: dto.effectiveFrom,
      effectiveUntil: dto.effectiveUntil ?? null,
      createdBy: actor.userId!,
      updatedBy: actor.userId!,
    },
  });
  await recordHistory(tx, {
    operatorId: agreement.operatorId,
    subjectType: SUBJECT.AGREEMENT,
    subjectId: agreement.id,
    action: 'CREATED',
    newStatus: 'DRAFT',
    actor,
    reason: dto.reason,
    metadata: { agreementKey: agreement.agreementKey, version: agreement.version },
  });
  return agreement;
};

const create = async (
  tx: TransactionClient,
  actor: FinanceActor,
  operatorId: string,
  dto: AgreementBody,
): Promise<OperatorCommercialAgreement> => {
  if ((await tx.tvdeOperator.count({ where: { id: operatorId } })) === 0) {
    throw OperatorFinanceErrors.operatorNotFound();
  }
  await lockOperatorPayable(tx, operatorId);
  return write(tx, actor, { agreementKey: randomUUID(), version: 1, operatorId }, dto);
};

const createVersion = async (
  tx: TransactionClient,
  actor: FinanceActor,
  agreementId: string,
  dto: AgreementBody,
): Promise<OperatorCommercialAgreement> => {
  const { agreementKey, operatorId } = await lock(tx, agreementId);
  const { _max } = await tx.operatorCommercialAgreement.aggregate({
    where: { agreementKey },
    _max: { version: true },
  });
  return write(tx, actor, { agreementKey, operatorId, version: (_max.version ?? 0) + 1 }, dto);
};

const intersects = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === 0 || b.length === 0 || a.some((value) => b.includes(value));

/** Another agreement in force for the same Ride types and time would make the split ambiguous. */
const assertNoOverlap = async (
  tx: TransactionClient,
  agreement: OperatorCommercialAgreement,
  effectiveFrom: Date,
): Promise<void> => {
  const others = await tx.operatorCommercialAgreement.findMany({
    where: {
      operatorId: agreement.operatorId,
      agreementKey: { not: agreement.agreementKey },
      agreementStatus: { in: ['ACTIVE', 'SUSPENDED'] },
      OR: [{ effectiveUntil: null }, { effectiveUntil: { gt: effectiveFrom } }],
      ...(agreement.effectiveUntil && { effectiveFrom: { lt: agreement.effectiveUntil } }),
    },
    select: { applicableRideTypes: true },
  });
  if (
    others.some((other) => intersects(other.applicableRideTypes, agreement.applicableRideTypes))
  ) {
    throw OperatorFinanceErrors.agreementOverlap();
  }
};

/** A start that passed while the draft waited begins now: an agreement is never retroactive. */
const startOf = (agreement: OperatorCommercialAgreement, now: Date): Date =>
  agreement.effectiveFrom > now ? agreement.effectiveFrom : now;

const assertActivatable = async (
  tx: TransactionClient,
  agreement: OperatorCommercialAgreement,
  now = new Date(),
): Promise<Date> => {
  const effectiveFrom = startOf(agreement, now);
  assertDates(effectiveFrom, agreement.effectiveUntil, now);
  await assertNoOverlap(tx, agreement, effectiveFrom);
  return effectiveFrom;
};

/** Puts a version in force and ends the earlier versions of the same agreement where it starts. */
const activate = async (
  tx: TransactionClient,
  agreement: OperatorCommercialAgreement,
  actor: FinanceActor,
  reason: string | null,
): Promise<OperatorCommercialAgreement> => {
  const now = new Date();
  const effectiveFrom = await assertActivatable(tx, agreement, now);
  const earlier = await tx.operatorCommercialAgreement.findMany({
    where: {
      agreementKey: agreement.agreementKey,
      id: { not: agreement.id },
      agreementStatus: { in: ['ACTIVE', 'SUSPENDED'] },
      OR: [{ effectiveUntil: null }, { effectiveUntil: { gt: effectiveFrom } }],
    },
  });
  for (const previous of earlier) {
    await tx.operatorCommercialAgreement.update({
      where: { id: previous.id },
      data: {
        effectiveUntil:
          previous.effectiveFrom > effectiveFrom ? previous.effectiveFrom : effectiveFrom,
      },
    });
    await recordHistory(tx, {
      operatorId: previous.operatorId,
      subjectType: SUBJECT.AGREEMENT,
      subjectId: previous.id,
      action: 'SUPERSEDED',
      previousStatus: previous.agreementStatus,
      newStatus: previous.agreementStatus,
      actor,
      metadata: { byVersion: agreement.version },
    });
  }
  return change(tx, agreement, 'ACTIVE', actor, reason, {
    effectiveFrom,
    approvedBy: actor.userId,
    approvedAt: now,
  });
};

const suspend = async (
  tx: TransactionClient,
  agreementId: string,
  actor: FinanceActor,
  reason: string,
): Promise<OperatorCommercialAgreement> =>
  change(tx, await lock(tx, agreementId), 'SUSPENDED', actor, reason, {
    suspendedBy: actor.userId,
    suspendedAt: new Date(),
  });

const resume = async (
  tx: TransactionClient,
  agreementId: string,
  actor: FinanceActor,
  reason: string,
): Promise<OperatorCommercialAgreement> => {
  const agreement = await lock(tx, agreementId);
  if (agreement.agreementStatus !== 'SUSPENDED') {
    throw OperatorFinanceErrors.agreementTransition(agreement.agreementStatus, 'ACTIVE');
  }
  assertDates(agreement.effectiveFrom, agreement.effectiveUntil);
  await assertNoOverlap(tx, agreement, agreement.effectiveFrom);
  return change(tx, agreement, 'ACTIVE', actor, reason, { suspendedBy: null, suspendedAt: null });
};

/** Ends it now, or at the moment it was suspended. Revenue already recorded is unchanged. */
const terminate = async (
  tx: TransactionClient,
  agreementId: string,
  actor: FinanceActor,
  reason: string,
): Promise<OperatorCommercialAgreement> => {
  const agreement = await lock(tx, agreementId);
  const now = new Date();
  const ended = agreement.suspendedAt ?? now;
  const end = ended > agreement.effectiveFrom ? ended : agreement.effectiveFrom;
  return change(tx, agreement, 'TERMINATED', actor, reason, {
    effectiveUntil:
      agreement.effectiveUntil && agreement.effectiveUntil < end ? agreement.effectiveUntil : end,
    terminatedBy: actor.userId,
    terminatedAt: now,
  });
};

/** The version that applied at `at`. A missing or unclear one is never replaced by a default. */
const resolve = async (
  tx: TransactionClient,
  context: { operatorId: string; rideType: string | null; at: Date },
): Promise<OperatorCommercialAgreement> => {
  const { operatorId, rideType, at } = context;
  const found = (
    await tx.operatorCommercialAgreement.findMany({
      where: {
        operatorId,
        agreementStatus: { in: ['ACTIVE', 'EXPIRED', 'TERMINATED', 'SUSPENDED'] },
        effectiveFrom: { lte: at },
        OR: [{ effectiveUntil: null }, { effectiveUntil: { gt: at } }],
      },
    })
  ).filter(
    ({ applicableRideTypes: types }) =>
      types.length === 0 || (rideType !== null && types.includes(rideType)),
  );
  if (found.length === 0) {
    throw new RevenueCalculationError(
      'AGREEMENT_NOT_FOUND',
      'No commercial agreement applied when the Ride completed.',
    );
  }
  if (found.length > 1) {
    throw new RevenueCalculationError(
      'AGREEMENT_AMBIGUOUS',
      'More than one commercial agreement applied when the Ride completed.',
    );
  }
  if (found[0].agreementStatus === 'SUSPENDED') {
    throw new RevenueCalculationError(
      'AGREEMENT_SUSPENDED',
      'The commercial agreement of this Ride is suspended.',
    );
  }
  return found[0];
};

const expire = async (agreementId: string): Promise<boolean> =>
  prisma.$transaction(async (tx) => {
    const agreement = await lock(tx, agreementId);
    const ended = agreement.effectiveUntil && agreement.effectiveUntil <= new Date();
    if (agreement.agreementStatus !== 'ACTIVE' || !ended) return false;
    await change(tx, agreement, 'EXPIRED', SYSTEM_ACTOR, null);
    return true;
  });

const endedAgreements = (take: number): Promise<Array<{ id: string }>> =>
  prisma.operatorCommercialAgreement.findMany({
    where: { agreementStatus: 'ACTIVE', effectiveUntil: { lte: new Date() } },
    select: { id: true },
    take,
  });

const list = async (
  query: AgreementListQuery,
): Promise<{ agreements: OperatorCommercialAgreement[]; meta: TMeta }> => {
  const where: Prisma.OperatorCommercialAgreementWhereInput = {
    ...(query.operatorId && { operatorId: query.operatorId }),
    ...(query.status && { agreementStatus: query.status }),
    ...(query.agreementKey && { agreementKey: query.agreementKey }),
  };
  const [agreements, total] = await Promise.all([
    prisma.operatorCommercialAgreement.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (query.page - 1) * query.limit,
      take: query.limit,
    }),
    prisma.operatorCommercialAgreement.count({ where }),
  ]);
  return { agreements, meta: buildPaginationMeta(total, query.page, query.limit) };
};

const detail = async (agreementId: string): Promise<Record<string, unknown>> => {
  const agreement = await prisma.operatorCommercialAgreement.findUnique({
    where: { id: agreementId },
  });
  if (!agreement) throw OperatorFinanceErrors.agreementNotFound();
  const [versions, history] = await Promise.all([
    prisma.operatorCommercialAgreement.findMany({
      where: { agreementKey: agreement.agreementKey },
      orderBy: { version: 'desc' },
      select: {
        id: true,
        version: true,
        agreementStatus: true,
        effectiveFrom: true,
        effectiveUntil: true,
      },
    }),
    prisma.operatorFinanceHistory.findMany({
      where: { subjectType: SUBJECT.AGREEMENT, subjectId: agreementId },
      orderBy: { createdAt: 'asc' },
    }),
  ]);
  return { ...agreement, versions, history };
};

const notify = (agreement: OperatorCommercialAgreement): void =>
  notifyOperatorFinance(
    agreement.operatorId,
    'Commercial agreement updated',
    `Agreement "${agreement.agreementName}" version ${agreement.version} is now ${agreement.agreementStatus}.`,
    { agreementId: agreement.id, status: agreement.agreementStatus },
  );

export const OperatorAgreementService = {
  lock,
  create,
  createVersion,
  change,
  assertActivatable,
  activate,
  suspend,
  resume,
  terminate,
  resolve,
  expire,
  endedAgreements,
  list,
  detail,
  notify,
};
