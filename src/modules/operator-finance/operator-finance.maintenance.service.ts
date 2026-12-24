import { Prisma } from '@prisma/client';
import prisma from '../../config/db';
import { config } from '../../config';
import { OperatorAgreementService } from './agreement.service';
import { lastClosedPeriod } from './configuration.service';
import { OperatorImpactService } from './impact.service';
import {
  COLLECTED_PAYMENT_STATUSES,
  OPERATOR_FINANCE_MAINTENANCE_LOCK,
  UNCONFIRMED_STATUSES,
} from './operator-finance.constant';
import { OperatorLedger, isPayableRecognised } from './operator-finance.ledger';
import { announceSettlement } from './operator-finance.notification';
import { OperatorFinanceQueryService } from './operator-finance.query.service';
import { OperatorFinanceReconciliationService } from './operator-finance.reconciliation.service';
import { lockOperatorPayable } from './operator-finance.state';
import { OperatorRevenueService } from './revenue.service';
import { OperatorSettlementProcessingService } from './settlement.processing.service';
import { OperatorSettlementScheduleService } from './settlement.schedule.service';

/**
 * The periodic jobs of §24. Every step re-reads state under the Operator's lock, so repeating a
 * cycle or running it on several workers is safe; the advisory lock only avoids wasted work.
 */

export interface OperatorFinanceMaintenanceResult {
  agreementsExpired: number;
  revenueRecovered: number;
  impactsApplied: number;
  revenueConfirmed: number;
  adjustmentsPosted: number;
  revenueMadeAvailable: number;
  periodsClosed: number;
  settlementsGenerated: number;
  settlementsSubmitted: number;
  settlementsReconciled: number;
  settlementNoticesSent: number;
  reportsGenerated: number;
  reconciliationFindings: number;
}

/** One failing record must not stop the rest of the batch. */
const countDone = async <T>(
  items: readonly T[],
  work: (item: T) => Promise<boolean>,
): Promise<number> => {
  let done = 0;
  for (const item of items) {
    try {
      if (await work(item)) done += 1;
    } catch (err) {
      console.error(
        '[operator-finance] maintenance item failed',
        err instanceof Error ? err.message : 'unknown',
      );
    }
  }
  return done;
};

const { batchSize, recoveryLookbackDays } = config.operatorFinance;

const expireAgreements = async (): Promise<number> =>
  countDone(await OperatorAgreementService.endedAgreements(batchSize), ({ id }) =>
    OperatorAgreementService.expire(id),
  );

/** Completed Rides without revenue. Known failures wait five minutes and go last. */
const recoverMissingRevenue = async (): Promise<number> => {
  if (!config.operatorFinance.revenueEnabled) return 0;
  const since = new Date(Date.now() - recoveryLookbackDays * 86_400_000);
  const retryBefore = new Date(Date.now() - 5 * 60_000);
  const rides = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT r."id"
      FROM "rides" r
      LEFT JOIN "operator_revenues" o ON o."rideId" = r."id"
      LEFT JOIN "operator_revenue_issues" i ON i."rideId" = r."id"
     WHERE r."status" = 'COMPLETED' AND r."completedAt" >= ${since} AND o."id" IS NULL
       AND r."paymentMethod" IS DISTINCT FROM 'CASH'
       AND (i."id" IS NULL OR i."lastSeenAt" < ${retryBefore})
     ORDER BY i."lastSeenAt" ASC NULLS FIRST, r."completedAt" ASC
     LIMIT ${batchSize}`);
  return countDone(
    rides,
    async ({ id }) => (await OperatorRevenueService.generateForRide(id)) !== null,
  );
};

const applyPendingImpacts = async (): Promise<number> =>
  countDone(await OperatorImpactService.pendingPayments(batchSize), (paymentId) =>
    OperatorImpactService.syncPayment(paymentId),
  );

/** Validated payments, and revenue confirmed before the platform recognised its liability. */
const confirmRevenue = async (): Promise<number> => {
  const revenues = await prisma.operatorRevenue.findMany({
    where: {
      OR: [
        {
          revenueStatus: { in: [...UNCONFIRMED_STATUSES] },
          payment: { status: { in: [...COLLECTED_PAYMENT_STATUSES, 'DISPUTED'] } },
        },
        { revenueStatus: 'PENDING', payment: { status: 'REFUND_PENDING' } },
        ...(isPayableRecognised()
          ? [
              {
                confirmedAt: { not: null },
                ledgerPostedAt: null,
                revenueStatus: { not: 'REVERSED' as const },
              },
            ]
          : []),
      ],
    },
    orderBy: { updatedAt: 'asc' },
    take: batchSize,
    select: { id: true },
  });
  return countDone(revenues, ({ id }) => OperatorRevenueService.confirm(id));
};

const postStandAloneAdjustments = async (): Promise<number> => {
  if (!isPayableRecognised()) return 0;
  const adjustments = await prisma.operatorSettlementAdjustment.findMany({
    where: { operatorRevenueId: null, status: 'APPLIED', ledgerPostedAt: null },
    orderBy: { createdAt: 'asc' },
    take: batchSize,
    select: { id: true, operatorId: true },
  });
  return countDone(adjustments, ({ id, operatorId }) =>
    prisma.$transaction(async (tx) => {
      await lockOperatorPayable(tx, operatorId);
      const adjustment = await tx.operatorSettlementAdjustment.findUniqueOrThrow({ where: { id } });
      if (adjustment.ledgerPostedAt) return false;
      await OperatorLedger.postAdjustment(tx, adjustment);
      return true;
    }),
  );
};

const makeRevenueAvailable = async (): Promise<number> => {
  if (!config.operatorFinance.availabilityEnabled) return 0;
  const revenues = await prisma.operatorRevenue.findMany({
    where: OperatorRevenueService.availabilityWhere(),
    orderBy: { rideCompletedAt: 'asc' },
    take: batchSize,
    select: { id: true },
  });
  return countDone(revenues, ({ id }) => OperatorRevenueService.makeAvailable(id));
};

/** Status notices lost because a process stopped right after the change was committed. */
const sendMissedNotices = async (): Promise<number> => {
  const settlements = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT "id" FROM "operator_settlements"
     WHERE "notifiedStatus" IS DISTINCT FROM "settlementStatus" AND "settlementStatus" <> 'DRAFT'
       AND "updatedAt" < ${new Date(Date.now() - 60_000)}
     ORDER BY "updatedAt" LIMIT ${batchSize}`);
  return countDone(settlements, announceSettlement);
};

/** One statement per Operator and finished Lisbon day. */
const generateDailyReports = async (now = new Date()): Promise<number> => {
  const { periodStart, periodEnd } = lastClosedPeriod(
    { settlementFrequency: 'DAILY', settlementDay: null, effectiveFrom: new Date(0) },
    now,
  )!;
  const operators = await prisma.$queryRaw<Array<{ operatorId: string }>>(Prisma.sql`
    SELECT DISTINCT o."operatorId" FROM "operator_revenues" o
     WHERE o."createdAt" < ${periodEnd}
       AND NOT EXISTS (SELECT 1 FROM "operator_finance_reports" f
                        WHERE f."operatorId" = o."operatorId" AND f."periodStart" = ${periodStart})
     LIMIT ${batchSize}`);
  return countDone(operators, async ({ operatorId }) => {
    const lastInstant = new Date(periodEnd.getTime() - 1);
    const data = await OperatorFinanceQueryService.dailyReport(
      operatorId,
      periodStart,
      lastInstant,
    );
    const { count } = await prisma.operatorFinanceReport.createMany({
      data: [{ operatorId, periodStart, periodEnd, data: data as Prisma.InputJsonObject }],
      skipDuplicates: true,
    });
    return count > 0;
  });
};

let lastReconciliationAt = 0;

const reconcileIfDue = async (): Promise<number> => {
  const interval = config.operatorFinance.reconciliationIntervalMinutes * 60_000;
  if (Date.now() - lastReconciliationAt < interval) return 0;
  const findings = await OperatorFinanceReconciliationService.run();
  lastReconciliationAt = Date.now();
  return findings;
};

const run = async (): Promise<OperatorFinanceMaintenanceResult | null> =>
  prisma.$transaction(
    async (tx) => {
      const [lease] = await tx.$queryRaw<Array<{ locked: boolean }>>`
        SELECT pg_try_advisory_xact_lock(hashtext(${OPERATOR_FINANCE_MAINTENANCE_LOCK})) AS "locked"`;
      if (!lease?.locked) return null;
      return {
        agreementsExpired: await expireAgreements(),
        revenueRecovered: await recoverMissingRevenue(),
        impactsApplied: await applyPendingImpacts(),
        revenueConfirmed: await confirmRevenue(),
        adjustmentsPosted: await postStandAloneAdjustments(),
        revenueMadeAvailable: await makeRevenueAvailable(),
        periodsClosed: await OperatorSettlementScheduleService.closePeriods(),
        settlementsGenerated: await countDone(
          await OperatorSettlementScheduleService.duePeriods(),
          OperatorSettlementScheduleService.settlePeriod,
        ),
        settlementsSubmitted: await OperatorSettlementProcessingService.processApproved(),
        settlementsReconciled: await OperatorSettlementProcessingService.reconcileInFlight(),
        settlementNoticesSent: await sendMissedNotices(),
        reportsGenerated: await generateDailyReports(),
        reconciliationFindings: await reconcileIfDue(),
      };
    },
    { timeout: 600_000, maxWait: 5_000 },
  );

export const OperatorFinanceMaintenanceService = {
  run,
  expireAgreements,
  recoverMissingRevenue,
  applyPendingImpacts,
  confirmRevenue,
  makeRevenueAvailable,
  sendMissedNotices,
  generateDailyReports,
};
