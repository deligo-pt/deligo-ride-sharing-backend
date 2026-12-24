import { createHash } from 'node:crypto';
import {
  Prisma,
  type OperatorSettlement,
  type OperatorSettlementConfiguration,
} from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { config } from '../../config';
import { ZERO, clampZero, isSameMoney, minDecimal, toFixedMoney } from '../../utils/money';
import { canonicalize } from '../admin/admin-audit.service';
import { SYSTEM_ACTOR, financeReference, type FinanceActor } from '../earning/earning.state';
import { OperatorConfigurationService, presentConfiguration } from './configuration.service';
import { OperatorDestinationService, destinationSnapshot } from './destination.service';
import { getSettlementGateway } from './gateway/settlement.gateway.registry';
import {
  BLOCKING_CHECKS,
  OPEN_SETTLEMENT_STATUSES,
  OPERATOR_FINANCE_CURRENCY,
  OPERATOR_FINANCE_EVENTS,
  REFERENCE_PREFIX,
  UNSENT_SETTLEMENT_STATUSES,
} from './operator-finance.constant';
import { OperatorFinanceErrors } from './operator-finance.errors';
import { isPayableRecognised } from './operator-finance.ledger';
import { announce } from './operator-finance.notification';
import {
  changeSettlement,
  lockOperatorPayable,
  lockSettlement,
  publishSettlementEvent,
} from './operator-finance.state';
import {
  closeUnpaid,
  operatorHolds,
  planReservation,
  reservationProblem,
  reserve,
  settleableItems,
  totalOf,
  type Reservation,
} from './settlement.funds';

/** Settlement requests: eligibility, calculation, reservation and approval (§11, §12, §14). */

// ------------------------------------------------------------------------------ eligibility (§11)

/** The Operator's standing. Money that is owed stays owed whatever the answer is (§11.1). */
export const assertOperatorEligible = async (
  tx: TransactionClient,
  operatorId: string,
): Promise<void> => {
  const operator = await tx.tvdeOperator.findUnique({
    where: { id: operatorId },
    select: { status: true },
  });
  if (!operator) throw OperatorFinanceErrors.operatorNotFound();
  if (operator.status !== 'APPROVED' && !config.operatorSettlements.inactiveOperatorEnabled) {
    throw OperatorFinanceErrors.operatorNotEligible(operator.status);
  }
};

export const assertEnabled = (): void => {
  if (!config.operatorSettlements.enabled) throw OperatorFinanceErrors.settlementDisabled();
};

/** Everything that must hold before funds are reserved, except the amount itself. */
const assertCanReserve = async (tx: TransactionClient, operatorId: string): Promise<void> => {
  assertEnabled();
  if (!isPayableRecognised()) throw OperatorFinanceErrors.payableNotRecognised();
  getSettlementGateway(config.operatorSettlements.provider);
  await assertOperatorEligible(tx, operatorId);
  const open = await tx.operatorSettlement.count({
    where: { operatorId, settlementStatus: { in: OPEN_SETTLEMENT_STATUSES } },
  });
  if (open > 0) throw OperatorFinanceErrors.settlementOpen();
  if ((await operatorHolds(tx, operatorId)).blocked) throw OperatorFinanceErrors.settlementOnHold();
  const findings = await tx.operatorFinanceReconciliationRecord.count({
    where: { operatorId, status: { not: 'RESOLVED' }, check: { in: BLOCKING_CHECKS } },
  });
  if (findings > 0) throw OperatorFinanceErrors.reconciliationRequired();
};

// -------------------------------------------------------------------------------- calculation

const reserveItem = ({ item, amount }: Reservation): Prisma.InputJsonObject => {
  if (item.kind === 'ADJUSTMENT') {
    const { adjustment } = item;
    return {
      type: 'ADJUSTMENT',
      id: adjustment.id,
      reference: adjustment.adjustmentReference,
      adjustmentType: adjustment.adjustmentType,
      adjustmentAmount: toFixedMoney(adjustment.amount),
      settledBefore: toFixedMoney(adjustment.settledAmount),
      amount: toFixedMoney(amount),
    };
  }
  const { revenue } = item;
  return {
    type: 'REVENUE',
    id: revenue.id,
    reference: revenue.revenueReference,
    rideReference: revenue.rideReference,
    rideCompletedAt: revenue.rideCompletedAt.toISOString(),
    agreementVersion: revenue.agreementVersion,
    grossEligibleAmount: toFixedMoney(revenue.grossEligibleAmount),
    platformCommission: toFixedMoney(revenue.platformCommission),
    deductions: toFixedMoney(revenue.deductions),
    operatorRevenue: toFixedMoney(revenue.operatorRevenue),
    adjustments: toFixedMoney(revenue.adjustments),
    settledBefore: toFixedMoney(revenue.settledAmount),
    amount: toFixedMoney(amount),
  };
};

/** The sums of the included records of the period; everything older is the outstanding balance. */
const summarise = (plan: readonly Reservation[], periodStart: Date) => {
  const totals = {
    grossRevenue: ZERO,
    platformCommission: ZERO,
    deductions: ZERO,
    adjustments: ZERO,
    previousOutstandingBalance: ZERO,
  };
  for (const { item, amount } of plan) {
    if (item.at < periodStart) {
      totals.previousOutstandingBalance = totals.previousOutstandingBalance.plus(amount);
    } else if (item.kind === 'ADJUSTMENT') {
      totals.adjustments = totals.adjustments.plus(amount);
    } else {
      const { revenue } = item;
      totals.grossRevenue = totals.grossRevenue.plus(revenue.grossEligibleAmount);
      totals.platformCommission = totals.platformCommission.plus(revenue.platformCommission);
      totals.deductions = totals.deductions.plus(revenue.deductions);
      totals.adjustments = totals.adjustments.plus(revenue.adjustments);
    }
  }
  return totals;
};

export const settlementHash = (settlement: {
  calculationSnapshot: unknown;
  destinationSnapshot: unknown;
}): string =>
  createHash('sha256')
    .update(
      JSON.stringify(
        canonicalize([settlement.calculationSnapshot, settlement.destinationSnapshot]),
      ),
    )
    .digest('hex');

export interface SettlementRequest {
  operatorId: string;
  /** Everything that is available when omitted. */
  amount?: Prisma.Decimal;
  /** A closed schedule period; an on-demand request covers everything until now. */
  period?: { periodStart: Date; periodEnd: Date };
  idempotencyKey: string;
  actor: FinanceActor;
}

const onDemandPeriod = async (
  tx: TransactionClient,
  operatorId: string,
  plan: readonly Reservation[],
  now: Date,
): Promise<{ periodStart: Date; periodEnd: Date }> => {
  const last = await tx.operatorSettlement.findFirst({
    where: { operatorId, settlementStatus: 'SUCCEEDED' },
    orderBy: { settlementPeriodEnd: 'desc' },
    select: { settlementPeriodEnd: true },
  });
  const oldest = plan.reduce((min, { item }) => (item.at < min ? item.at : min), now);
  return { periodStart: last?.settlementPeriodEnd ?? oldest, periodEnd: now };
};

/** Creates the settlement and reserves its funds in one transaction, under the Operator's lock. */
const createInTx = async (
  tx: TransactionClient,
  request: SettlementRequest,
): Promise<{ settlement: OperatorSettlement; replayed: boolean }> => {
  const { operatorId, idempotencyKey, actor } = request;
  const requestedAmount = request.amount ? toFixedMoney(request.amount) : null;
  await lockOperatorPayable(tx, operatorId);
  const earlier = await tx.operatorSettlement.findUnique({ where: { idempotencyKey } });
  if (earlier) {
    const { requestedAmount: before } = earlier.calculationSnapshot as {
      requestedAmount: string | null;
    };
    if (before !== requestedAmount) throw OperatorFinanceErrors.idempotencyConflict();
    return { settlement: earlier, replayed: true };
  }

  await assertCanReserve(tx, operatorId);
  const now = new Date();
  const configuration = await OperatorConfigurationService.resolve(tx, operatorId, now);
  if (!configuration) throw OperatorFinanceErrors.configurationRequired();
  const destination = await OperatorDestinationService.requireDefault(tx, operatorId);

  const items = await settleableItems(tx, operatorId, request.period?.periodEnd);
  const holds = await operatorHolds(tx, operatorId);
  const available = clampZero(totalOf(items).minus(holds.amount));
  const amount = request.amount ?? available;
  if (available.isZero() || amount.greaterThan(available)) {
    throw OperatorFinanceErrors.insufficientBalance(toFixedMoney(available));
  }
  if (amount.lessThan(available) && !config.operatorSettlements.partialEnabled) {
    throw OperatorFinanceErrors.partialDisabled(toFixedMoney(available));
  }
  if (amount.lessThan(configuration.minimumSettlementAmount)) {
    throw OperatorFinanceErrors.belowMinimum(toFixedMoney(configuration.minimumSettlementAmount));
  }
  const plan = planReservation(items, amount);
  await assertAgreementsValid(tx, plan);

  const { periodStart, periodEnd } =
    request.period ?? (await onDemandPeriod(tx, operatorId, plan, now));
  const totals = summarise(plan, periodStart);
  const settlementReference = financeReference(REFERENCE_PREFIX.SETTLEMENT);
  const calculationSnapshot: Prisma.InputJsonObject = {
    requestedAmount,
    periodStart: periodStart.toISOString(),
    periodEnd: periodEnd.toISOString(),
    configuration: JSON.parse(
      JSON.stringify(presentConfiguration(configuration)),
    ) as Prisma.InputJsonObject,
    heldAmount: toFixedMoney(holds.amount),
    availableAmount: toFixedMoney(available),
    items: plan.map(reserveItem),
    totals: Object.fromEntries(
      Object.entries(totals).map(([name, value]) => [name, toFixedMoney(value)]),
    ),
    settlementAmount: toFixedMoney(amount),
    currency: OPERATOR_FINANCE_CURRENCY,
  };
  const snapshots = {
    calculationSnapshot,
    destinationSnapshot: destinationSnapshot(destination),
  };
  const draft = await tx.operatorSettlement.create({
    data: {
      settlementReference,
      operatorId,
      settlementPeriodStart: periodStart,
      settlementPeriodEnd: periodEnd,
      ...totals,
      settlementAmount: amount,
      currency: OPERATOR_FINANCE_CURRENCY,
      payoutDestinationId: destination.id,
      ...snapshots,
      snapshotHash: settlementHash(snapshots),
      provider: config.operatorSettlements.provider,
      idempotencyKey,
      requestedBy: actor.userId,
    },
  });
  await tx.operatorSettlementHistory.create({
    data: {
      settlementId: draft.id,
      action: 'CREATED',
      newStatus: 'DRAFT',
      actorId: actor.userId,
      actorRole: actor.role,
      metadata: { amount: toFixedMoney(amount), snapshotHash: draft.snapshotHash },
    },
  });
  await reserve(tx, draft, plan, actor);
  await publishSettlementEvent(tx, OPERATOR_FINANCE_EVENTS.SETTLEMENT_CREATED, draft, actor);
  const submitted = await changeSettlement(tx, draft, {
    to: 'PENDING_REVIEW',
    action: 'SUBMITTED_FOR_REVIEW',
    actor,
  });
  const settlement =
    requiredApproval(submitted.settlementAmount, configuration) === 'NONE'
      ? await approve(tx, submitted, SYSTEM_ACTOR, 'AUTOMATIC_APPROVAL')
      : submitted;
  return { settlement, replayed: false };
};

const assertAgreementsValid = async (
  tx: TransactionClient,
  plan: readonly Reservation[],
): Promise<void> => {
  const agreementIds = plan.flatMap(({ item }) =>
    item.kind === 'REVENUE' && item.outstanding.isPositive()
      ? [item.revenue.commercialAgreementId]
      : [],
  );
  const suspended = await tx.operatorCommercialAgreement.count({
    where: { id: { in: agreementIds }, agreementStatus: 'SUSPENDED' },
  });
  if (suspended > 0) throw OperatorFinanceErrors.agreementNotValid();
};

const create = async (
  request: SettlementRequest,
): Promise<{ settlement: OperatorSettlement; replayed: boolean }> => {
  const result = await prisma.$transaction((tx) => createInTx(tx, request), { timeout: 30_000 });
  if (!result.replayed) announce(result.settlement);
  return result;
};

/** A request by the Operator itself, only where the business allows it (§14.1). */
const requestByOperator = async (
  operatorId: string,
  userId: string,
  amount: string | undefined,
  idempotencyKey: string,
): Promise<{ settlement: OperatorSettlement; replayed: boolean }> => {
  if (!config.operatorSettlements.selfServiceEnabled) {
    throw OperatorFinanceErrors.selfServiceDisabled();
  }
  return create({
    operatorId,
    amount: amount ? new Prisma.Decimal(amount) : undefined,
    idempotencyKey: `operator-settlement:${operatorId}:request:${idempotencyKey}`,
    actor: { userId, role: 'TVDE_OPERATOR' },
  });
};

const cancelByOperator = async (
  operatorId: string,
  userId: string,
  settlementId: string,
): Promise<OperatorSettlement> => {
  if (!config.operatorSettlements.selfServiceEnabled) {
    throw OperatorFinanceErrors.selfServiceDisabled();
  }
  const cancelled = await prisma.$transaction(async (tx) => {
    const owned = await tx.operatorSettlement.count({ where: { id: settlementId, operatorId } });
    if (owned === 0) throw OperatorFinanceErrors.settlementNotFound();
    const settlement = await lockSettlement(tx, settlementId);
    if (!UNSENT_SETTLEMENT_STATUSES.includes(settlement.settlementStatus)) {
      throw OperatorFinanceErrors.notCancellable(settlement.settlementStatus);
    }
    const actor = { userId, role: 'TVDE_OPERATOR' };
    return closeUnpaid(tx, settlement, 'CANCELLED', actor, 'OPERATOR_REQUEST');
  });
  announce(cancelled);
  return cancelled;
};

// ------------------------------------------------------------------------------- approval (§14)

export type RequiredApproval = 'NONE' | 'ADMIN' | 'SUPER_ADMIN';

/** The Operator's own configuration can ask for more approval than the platform mode, never less. */
export const requiredApproval = (
  amount: Prisma.Decimal,
  configuration: Pick<OperatorSettlementConfiguration, 'approvalRequired'>,
): RequiredApproval => {
  const { approvalMode, autoApprovalMaxAmount, superAdminMinAmount } = config.operatorSettlements;
  if (approvalMode === 'SUPER_ADMIN') return 'SUPER_ADMIN';
  if (superAdminMinAmount > 0 && amount.greaterThanOrEqualTo(superAdminMinAmount)) {
    return 'SUPER_ADMIN';
  }
  const automatic =
    approvalMode === 'AUTOMATIC' ||
    approvalMode === 'CONTRACT' ||
    (approvalMode === 'THRESHOLD' && amount.lessThanOrEqualTo(autoApprovalMaxAmount));
  return automatic && !configuration.approvalRequired ? 'NONE' : 'ADMIN';
};

export const configurationOf = (
  settlement: OperatorSettlement,
): Pick<OperatorSettlementConfiguration, 'approvalRequired'> =>
  (settlement.calculationSnapshot as { configuration: { approvalRequired: boolean } })
    .configuration;

/** Nothing it was calculated from may have changed since (§14.1). */
const assertApprovable = async (
  tx: TransactionClient,
  settlement: OperatorSettlement,
): Promise<void> => {
  if (settlement.settlementStatus !== 'PENDING_REVIEW') {
    throw OperatorFinanceErrors.settlementTransition(settlement.settlementStatus, 'APPROVED');
  }
  await assertOperatorEligible(tx, settlement.operatorId);
  if (settlementHash(settlement) !== settlement.snapshotHash) {
    throw OperatorFinanceErrors.notApprovable('SNAPSHOT_CHANGED');
  }
  const problem =
    (await destinationProblem(tx, settlement)) ?? (await reservationProblem(tx, settlement));
  if (problem) throw OperatorFinanceErrors.notApprovable(problem);
};

/** The account must be the verified one of the snapshot, both at approval and at the transfer. */
export const destinationProblem = async (
  tx: TransactionClient,
  settlement: OperatorSettlement,
): Promise<string | null> => {
  const destination = await tx.operatorSettlementDestination.findUniqueOrThrow({
    where: { id: settlement.payoutDestinationId },
    select: { verificationStatus: true, accountFingerprint: true },
  });
  if (destination.verificationStatus !== 'VERIFIED') {
    return `DESTINATION_${destination.verificationStatus}`;
  }
  const { accountFingerprint } = settlement.destinationSnapshot as { accountFingerprint: string };
  return destination.accountFingerprint === accountFingerprint ? null : 'DESTINATION_CHANGED';
};

const approve = async (
  tx: TransactionClient,
  settlement: OperatorSettlement,
  actor: FinanceActor,
  reason: string,
): Promise<OperatorSettlement> => {
  const approved = await changeSettlement(tx, settlement, {
    to: 'APPROVED',
    action: 'APPROVED',
    actor,
    reason,
    metadata: { snapshotHash: settlement.snapshotHash },
    data: { approvedBy: actor.userId, approvedAt: new Date(), reviewReason: null },
  });
  await publishSettlementEvent(tx, OPERATOR_FINANCE_EVENTS.SETTLEMENT_APPROVED, approved, actor);
  return approved;
};

const reject = async (
  tx: TransactionClient,
  settlement: OperatorSettlement,
  actor: FinanceActor,
  reason: string,
): Promise<OperatorSettlement> => {
  if (settlement.settlementStatus !== 'PENDING_REVIEW') {
    throw OperatorFinanceErrors.settlementTransition(settlement.settlementStatus, 'REJECTED');
  }
  return closeUnpaid(tx, settlement, 'REJECTED', actor, reason);
};

/** Reserves the identical amounts again for a retry, or refuses when they are no longer there. */
export const reserveAgain = async (
  tx: TransactionClient,
  settlement: OperatorSettlement,
  actor: FinanceActor,
): Promise<void> => {
  await assertCanReserve(tx, settlement.operatorId);
  const { items } = settlement.calculationSnapshot as {
    items: Array<{ type: 'REVENUE' | 'ADJUSTMENT'; id: string; amount: string }>;
  };
  const current = await settleableItems(tx, settlement.operatorId);
  const plan = items.map((wanted): Reservation => {
    const amount = new Prisma.Decimal(wanted.amount);
    const item = current.find((row) =>
      row.kind === 'REVENUE' ? row.revenue.id === wanted.id : row.adjustment.id === wanted.id,
    );
    const covered =
      item &&
      (amount.isNegative()
        ? isSameMoney(item.outstanding, amount)
        : item.outstanding.greaterThanOrEqualTo(amount));
    if (!covered) {
      throw OperatorFinanceErrors.notRetryable(settlement.settlementStatus, 'PAYABLE_CHANGED');
    }
    return { item, amount };
  });
  await reserve(tx, settlement, plan, actor);
  const problem =
    (await destinationProblem(tx, settlement)) ?? (await reservationProblem(tx, settlement));
  if (problem) throw OperatorFinanceErrors.notRetryable(settlement.settlementStatus, problem);
};

/** What could be settled right now, for the summary and reports. */
export const availableForSettlement = async (
  tx: TransactionClient,
  operatorId: string,
): Promise<{ available: Prisma.Decimal; blocked: boolean; heldAmount: Prisma.Decimal }> => {
  const holds = await operatorHolds(tx, operatorId);
  const total = clampZero(totalOf(await settleableItems(tx, operatorId)));
  return {
    available: holds.blocked ? ZERO : clampZero(total.minus(holds.amount)),
    blocked: holds.blocked,
    heldAmount: holds.blocked ? total : minDecimal(total, holds.amount),
  };
};

export const OperatorSettlementService = {
  create,
  requestByOperator,
  cancelByOperator,
  assertApprovable,
  approve,
  reject,
};
