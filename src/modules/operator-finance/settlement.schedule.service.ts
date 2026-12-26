import type { OperatorSettlementPeriod } from '@prisma/client';
import prisma from '../../config/db';
import { config } from '../../config';
import { AppError } from '../../utils/errors';
import { SYSTEM_ACTOR } from '../earning/earning.state';
import { notifyOperator } from '../earning/earning.notification';
import { OperatorConfigurationService, lastClosedPeriod } from './configuration.service';
import { OperatorSettlementService } from './settlement.service';

/**
 * Automatic settlements (§10, §24), only where the platform and the Operator's configuration both
 * enable them. A period is one row, so it is settled at most once whatever happens to a worker.
 */

const isEnabled = (): boolean =>
  config.operatorSettlements.enabled && config.operatorSettlements.automaticEnabled;

const closePeriods = async (now = new Date()): Promise<number> => {
  if (!isEnabled()) return 0;
  const configurations = await prisma.operatorSettlementConfiguration.findMany({
    where: {
      automaticSettlement: true,
      isActive: true,
      effectiveFrom: { lte: now },
      OR: [{ effectiveUntil: null }, { effectiveUntil: { gt: now } }],
    },
  });
  let closed = 0;
  for (const configuration of configurations) {
    const period = lastClosedPeriod(configuration, now);
    if (!period) continue;
    const { id: configurationId, operatorId } = configuration;
    const { count } = await prisma.operatorSettlementPeriod.createMany({
      data: [{ operatorId, configurationId, ...period }],
      skipDuplicates: true,
    });
    if (count === 0) continue;
    closed += 1;
    notifyOperator(
      operatorId,
      'OPERATOR_SETTLEMENT_VIEW',
      'Settlement period closed',
      'A settlement period has closed. Your settlement is being prepared.',
      { periodStart: period.periodStart, periodEnd: period.periodEnd },
    );
  }
  return closed;
};

/** Too little to settle: the amount stays available and is part of the next period. */
const CARRIED_OVER = [
  'OPERATOR_SETTLEMENT_INSUFFICIENT_BALANCE',
  'OPERATOR_SETTLEMENT_BELOW_MINIMUM',
];

const settlePeriod = async (period: OperatorSettlementPeriod): Promise<boolean> => {
  const { operatorId, periodStart, periodEnd } = period;
  const update = (data: {
    status?: 'SETTLED' | 'SKIPPED';
    settlementId?: string;
    lastErrorCode: string | null;
  }): Promise<unknown> =>
    prisma.operatorSettlementPeriod.update({ where: { id: period.id }, data });

  const current = await OperatorConfigurationService.resolve(prisma, operatorId);
  if (!current?.automaticSettlement) {
    await update({ status: 'SKIPPED', lastErrorCode: 'AUTOMATIC_SETTLEMENT_DISABLED' });
    return false;
  }
  try {
    const { settlement } = await OperatorSettlementService.create({
      operatorId,
      period: { periodStart, periodEnd },
      idempotencyKey: `operator-settlement:${operatorId}:${periodEnd.toISOString()}`,
      actor: SYSTEM_ACTOR,
    });
    await update({ status: 'SETTLED', settlementId: settlement.id, lastErrorCode: null });
    return true;
  } catch (err) {
    if (!(err instanceof AppError)) throw err;
    const { code } = err;
    // Anything else, such as a hold or an open settlement, is tried again once it is cleared.
    await update({
      ...(CARRIED_OVER.includes(code) && { status: 'SKIPPED' as const }),
      lastErrorCode: code,
    });
    return false;
  }
};

const duePeriods = async (): Promise<OperatorSettlementPeriod[]> =>
  isEnabled()
    ? prisma.operatorSettlementPeriod.findMany({
        where: { status: 'PENDING' },
        orderBy: [{ updatedAt: 'asc' }, { periodEnd: 'asc' }],
        take: config.operatorFinance.batchSize,
      })
    : [];

export const OperatorSettlementScheduleService = { closePeriods, duePeriods, settlePeriod };
