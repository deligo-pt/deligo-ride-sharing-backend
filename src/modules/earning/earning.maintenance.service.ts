import { Prisma } from '@prisma/client';
import prisma from '../../config/db';
import { config } from '../../config';
import { PayoutProcessingService } from '../payout/payout.processing.service';
import { PayoutService } from '../payout/payout.service';
import { EARNING_MAINTENANCE_LOCK } from './earning.constant';
import { EarningQueryService } from './earning.query.service';
import { EarningReconciliationService } from './earning.reconciliation.service';
import { EarningService } from './earning.service';

/**
 * The periodic jobs of §23. Every step re-reads state under the Driver's lock, so repeating a cycle
 * or running it on several workers is safe; the advisory lock only avoids wasted work.
 */

export interface EarningMaintenanceResult {
  earningsRecovered: number;
  responsibilitiesConfirmed: number;
  refundedEarningsHeld: number;
  earningsMadeAvailable: number;
  reservationsRecovered: number;
  payoutsSubmitted: number;
  payoutsReconciled: number;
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
        '[driver-earnings] maintenance item failed',
        err instanceof Error ? err.message : 'unknown',
      );
    }
  }
  return done;
};

/** Completed Rides without an earning. Known failures wait five minutes and go last. */
const recoverMissingEarnings = async (): Promise<number> => {
  const since = new Date(Date.now() - config.driverEarnings.recoveryLookbackDays * 86_400_000);
  const retryBefore = new Date(Date.now() - 5 * 60_000);
  const rides = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT r."id"
      FROM "rides" r
      LEFT JOIN "driver_earnings" e ON e."rideId" = r."id"
      LEFT JOIN "driver_earning_issues" i ON i."rideId" = r."id"
     WHERE r."status" = 'COMPLETED' AND r."completedAt" >= ${since} AND e."id" IS NULL
       AND r."paymentMethod" IS DISTINCT FROM 'CASH'
       AND (i."id" IS NULL OR i."lastSeenAt" < ${retryBefore})
     ORDER BY i."lastSeenAt" ASC NULLS FIRST, r."completedAt" ASC
     LIMIT ${config.driverEarnings.batchSize}`);
  return countDone(rides, async ({ id }) => (await EarningService.generateForRide(id)) !== null);
};

const confirmResponsibilities = async (): Promise<number> => {
  if (config.driverEarnings.payoutResponsibility === 'UNCONFIRMED') return 0;
  const earnings = await prisma.driverEarning.findMany({
    where: { payoutResponsibility: 'UNCONFIRMED' },
    orderBy: { createdAt: 'asc' },
    take: config.driverEarnings.batchSize,
    select: { id: true },
  });
  return countDone(earnings, ({ id }) => EarningService.confirmResponsibility(id));
};

const processPending = async (): Promise<number> => {
  if (!config.driverEarnings.availabilityEnabled) return 0;
  const earnings = await prisma.driverEarning.findMany({
    where: EarningService.availabilityWhere(),
    orderBy: { rideCompletedAt: 'asc' },
    take: config.driverEarnings.batchSize,
    select: { id: true },
  });
  return countDone(earnings, ({ id }) => EarningService.makeAvailable(id));
};

/** §23.7: one summary per finished UTC day. */
const generateDailyReport = async (): Promise<number> => {
  const periodEnd = new Date();
  periodEnd.setUTCHours(0, 0, 0, 0);
  const periodStart = new Date(periodEnd.getTime() - 86_400_000);
  if (await prisma.driverFinanceReport.findUnique({ where: { periodStart }, select: { id: true } }))
    return 0;
  const data = await EarningQueryService.report({
    from: periodStart,
    to: new Date(periodEnd.getTime() - 1),
  });
  const { count } = await prisma.driverFinanceReport.createMany({
    data: [
      { periodStart, periodEnd, data: JSON.parse(JSON.stringify(data)) as Prisma.InputJsonObject },
    ],
    skipDuplicates: true,
  });
  return count;
};

let lastReconciliationAt = 0;

const run = async (): Promise<EarningMaintenanceResult | null> =>
  prisma.$transaction(
    async (tx) => {
      const [lease] = await tx.$queryRaw<Array<{ locked: boolean }>>`
        SELECT pg_try_advisory_xact_lock(hashtext(${EARNING_MAINTENANCE_LOCK})) AS "locked"`;
      if (!lease?.locked) return null;
      const result: EarningMaintenanceResult = {
        earningsRecovered: await recoverMissingEarnings(),
        responsibilitiesConfirmed: await confirmResponsibilities(),
        refundedEarningsHeld: await EarningService.holdRefundedEarnings(),
        earningsMadeAvailable: await processPending(),
        reservationsRecovered: await PayoutService.recoverStaleReservations(),
        payoutsSubmitted: await PayoutProcessingService.processApproved(),
        payoutsReconciled: await PayoutProcessingService.reconcileInFlight(),
        reportsGenerated: await generateDailyReport(),
        reconciliationFindings: 0,
      };
      if (
        Date.now() - lastReconciliationAt >=
        config.driverEarnings.reconciliationIntervalMinutes * 60_000
      ) {
        result.reconciliationFindings = await EarningReconciliationService.run();
        lastReconciliationAt = Date.now();
      }
      return result;
    },
    { timeout: 600_000, maxWait: 5_000 },
  );

export const EarningMaintenanceService = {
  run,
  recoverMissingEarnings,
  processPending,
  generateDailyReport,
};
