import type { OperatorSettlementConfiguration } from '@prisma/client';
import type { TransactionClient } from '../../config/db';
import { toFixedMoney } from '../../utils/money';
import {
  addLisbonDays,
  calendarDaysBetween,
  lisbonHourToInstant,
  toLisbonDate,
  type LisbonDate,
} from '../expiry-reminder/expiry-reminder.date';
import type { FinanceActor } from '../earning/earning.state';
import { OPERATOR_FINANCE_CURRENCY, SUBJECT } from './operator-finance.constant';
import { OperatorFinanceErrors } from './operator-finance.errors';
import { lockOperatorPayable, recordHistory } from './operator-finance.state';
import type { ConfigurationBody } from './operator-finance.validation';

/** Settlement schedules per Operator (§10). A change is a new row from its effective date on. */

export const presentConfiguration = (
  row: OperatorSettlementConfiguration,
): Record<string, unknown> => ({
  id: row.id,
  settlementFrequency: row.settlementFrequency,
  settlementDay: row.settlementDay,
  minimumSettlementAmount: toFixedMoney(row.minimumSettlementAmount),
  currency: row.currency,
  automaticSettlement: row.automaticSettlement,
  approvalRequired: row.approvalRequired,
  effectiveFrom: row.effectiveFrom,
  effectiveUntil: row.effectiveUntil,
  isActive: row.isActive,
});

const resolve = (
  tx: TransactionClient,
  operatorId: string,
  at = new Date(),
): Promise<OperatorSettlementConfiguration | null> =>
  tx.operatorSettlementConfiguration.findFirst({
    where: {
      operatorId,
      isActive: true,
      effectiveFrom: { lte: at },
      OR: [{ effectiveUntil: null }, { effectiveUntil: { gt: at } }],
    },
    orderBy: { effectiveFrom: 'desc' },
  });

/** Settlements already created keep the configuration they were calculated with. */
const replace = async (
  tx: TransactionClient,
  actor: FinanceActor,
  operatorId: string,
  dto: ConfigurationBody,
): Promise<{
  configuration: OperatorSettlementConfiguration;
  previous: OperatorSettlementConfiguration | null;
}> => {
  if ((await tx.tvdeOperator.count({ where: { id: operatorId } })) === 0) {
    throw OperatorFinanceErrors.operatorNotFound();
  }
  await lockOperatorPayable(tx, operatorId);
  const now = new Date();
  const effectiveFrom = dto.effectiveFrom && dto.effectiveFrom > now ? dto.effectiveFrom : now;
  const previous = await resolve(tx, operatorId, effectiveFrom);
  // A later change that was only planned is replaced by this one.
  await tx.operatorSettlementConfiguration.updateMany({
    where: { operatorId, isActive: true, effectiveFrom: { gte: effectiveFrom } },
    data: { isActive: false, updatedBy: actor.userId! },
  });
  if (previous && previous.effectiveFrom < effectiveFrom) {
    await tx.operatorSettlementConfiguration.update({
      where: { id: previous.id },
      data: { effectiveUntil: effectiveFrom, updatedBy: actor.userId! },
    });
  }
  const configuration = await tx.operatorSettlementConfiguration.create({
    data: {
      operatorId,
      settlementFrequency: dto.settlementFrequency,
      settlementDay: dto.settlementDay ?? null,
      minimumSettlementAmount: dto.minimumSettlementAmount,
      currency: OPERATOR_FINANCE_CURRENCY,
      automaticSettlement: dto.automaticSettlement,
      approvalRequired: dto.approvalRequired,
      effectiveFrom,
      createdBy: actor.userId!,
      updatedBy: actor.userId!,
    },
  });
  await recordHistory(tx, {
    operatorId,
    subjectType: SUBJECT.CONFIGURATION,
    subjectId: configuration.id,
    action: 'CONFIGURED',
    actor,
    reason: dto.reason,
    metadata: {
      settlementFrequency: configuration.settlementFrequency,
      settlementDay: configuration.settlementDay,
      minimumSettlementAmount: toFixedMoney(configuration.minimumSettlementAmount),
      automaticSettlement: configuration.automaticSettlement,
      approvalRequired: configuration.approvalRequired,
      replaces: previous?.id ?? null,
    },
  });
  return { configuration, previous };
};

const dayOfMonth = (date: LisbonDate): number => Number(date.slice(8));

/** ISO weekday, 1 is Monday. */
const weekday = (date: LisbonDate): number => new Date(`${date}T12:00:00Z`).getUTCDay() || 7;

const atMidnight = (date: LisbonDate): Date => lisbonHourToInstant(date, 0);

/**
 * The latest period that ended by `now`, on Lisbon calendar days. Null for schedules without fixed
 * periods and while the first period of the configuration is still running.
 */
export const lastClosedPeriod = (
  configuration: Pick<
    OperatorSettlementConfiguration,
    'settlementFrequency' | 'settlementDay' | 'effectiveFrom'
  >,
  now: Date,
): { periodStart: Date; periodEnd: Date } | null => {
  const { settlementFrequency: frequency, settlementDay: day, effectiveFrom } = configuration;
  const today = toLisbonDate(now);
  let end = today;
  let start: LisbonDate;
  if (frequency === 'DAILY') {
    start = addLisbonDays(end, -1);
  } else if (frequency === 'WEEKLY') {
    while (weekday(end) !== day) end = addLisbonDays(end, -1);
    start = addLisbonDays(end, -7);
  } else if (frequency === 'BIWEEKLY') {
    // Counted from the first settlement day after the configuration began.
    let anchor = addLisbonDays(toLisbonDate(effectiveFrom), 1);
    while (weekday(anchor) !== day) anchor = addLisbonDays(anchor, 1);
    const elapsed = calendarDaysBetween(anchor, today);
    if (elapsed < 0) return null;
    end = addLisbonDays(anchor, Math.floor(elapsed / 14) * 14);
    start = addLisbonDays(end, -14);
  } else if (frequency === 'MONTHLY') {
    while (dayOfMonth(end) !== day) end = addLisbonDays(end, -1);
    start = addLisbonDays(end, -1);
    while (dayOfMonth(start) !== day) start = addLisbonDays(start, -1);
  } else {
    return null;
  }
  const periodEnd = atMidnight(end);
  return periodEnd > effectiveFrom ? { periodStart: atMidnight(start), periodEnd } : null;
};

export const OperatorConfigurationService = { resolve, replace };
