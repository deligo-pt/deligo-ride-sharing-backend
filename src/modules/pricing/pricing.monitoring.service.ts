import prisma from '../../config/db';
import { PricingMetrics } from './pricing.observability';

interface FareTotalsRow {
  totalFareCalculations: number;
  averageRideFare: number | null;
  totalBaseFare: number | null;
  totalDistanceFare: number | null;
  totalTimeFare: number | null;
  totalWaitingCharge: number | null;
  totalSurgeAmount: number | null;
  totalAdditionalCharges: number | null;
  totalDiscount: number | null;
  totalTax: number | null;
}

const getMonitoringSnapshot = async () => {
  const [
    totalsRows,
    quotesByStatus,
    adjustmentsAggregate,
    configByStatus,
    pricingHistoryCount,
    calculationIssuesByStatus,
    reconciliationCount,
    paymentDiscrepancyCount,
    recentIssues,
    outboxByStatus,
  ] = await Promise.all([
    prisma.$queryRaw<FareTotalsRow[]>`
      SELECT
        COUNT(*)::int AS "totalFareCalculations",
        COALESCE(AVG("finalPayableAmount"), 0)::float AS "averageRideFare",
        COALESCE(SUM(("fareBreakdown"->>'baseFare')::numeric), 0)::float AS "totalBaseFare",
        COALESCE(SUM(("fareBreakdown"->>'distanceFare')::numeric), 0)::float AS "totalDistanceFare",
        COALESCE(SUM(("fareBreakdown"->>'timeFare')::numeric), 0)::float AS "totalTimeFare",
        COALESCE(SUM(("fareBreakdown"->>'waitingCharge')::numeric), 0)::float AS "totalWaitingCharge",
        COALESCE(SUM(("fareBreakdown"->>'surgeAmount')::numeric), 0)::float AS "totalSurgeAmount",
        COALESCE(SUM(("fareBreakdown"->>'additionalChargesTotal')::numeric), 0)::float AS "totalAdditionalCharges",
        COALESCE(SUM("discountAmount"), 0)::float AS "totalDiscount",
        COALESCE(SUM("taxAmount"), 0)::float AS "totalTax"
      FROM "ride_fares"`,
    prisma.fareQuote.groupBy({
      by: ['status'],
      _count: { _all: true },
    }),
    prisma.fareAdjustment.aggregate({
      _count: { _all: true },
      _sum: { adjustmentAmount: true },
    }),
    prisma.pricingConfig.groupBy({
      by: ['status'],
      _count: { _all: true },
    }),
    prisma.pricingHistory.count(),
    prisma.fareCalculationIssue.groupBy({
      by: ['status'],
      _count: { _all: true },
    }),
    prisma.fareReconciliationIssue.count({ where: { resolved: false } }),
    prisma.fareReconciliationIssue.count({
      where: { resolved: false, issueType: 'PAYMENT_AMOUNT_MISMATCH' },
    }),
    prisma.fareCalculationIssue.findMany({
      orderBy: { updatedAt: 'desc' },
      take: 20,
      select: {
        id: true,
        rideId: true,
        status: true,
        errorCode: true,
        attempts: true,
        lastAttemptAt: true,
        createdAt: true,
      },
    }),
    prisma.outboxEvent.groupBy({
      by: ['eventName', 'status'],
      where: { eventName: { startsWith: 'fare.' } },
      _count: { _all: true },
    }),
  ]);

  const totals = totalsRows[0] ?? {
    totalFareCalculations: 0,
    averageRideFare: 0,
    totalBaseFare: 0,
    totalDistanceFare: 0,
    totalTimeFare: 0,
    totalWaitingCharge: 0,
    totalSurgeAmount: 0,
    totalAdditionalCharges: 0,
    totalDiscount: 0,
    totalTax: 0,
  };
  const estimatedVsFinal = await prisma.$queryRaw<
    Array<{ averageDifference: number | null; comparedCount: number }>
  >`
    SELECT
      COALESCE(AVG((rf."finalPayableAmount" - q."estimatedFare")::numeric), 0)::float AS "averageDifference",
      COUNT(*)::int AS "comparedCount"
    FROM "ride_fares" rf
    JOIN "rides" r ON r."id" = rf."rideId"
    JOIN "fare_quotes" q ON q."id" = r."fareQuoteId"
    WHERE r."fareQuoteId" IS NOT NULL`;

  const count = Math.max(1, totals.totalFareCalculations);
  const average = (value: number | null | undefined): number =>
    Math.round((Number(value ?? 0) / count) * 100) / 100;
  const totalsNumber = {
    totalBaseFare: Number(totals.totalBaseFare ?? 0),
    totalDistanceFare: Number(totals.totalDistanceFare ?? 0),
    totalTimeFare: Number(totals.totalTimeFare ?? 0),
    totalWaitingCharge: Number(totals.totalWaitingCharge ?? 0),
    totalSurgeAmount: Number(totals.totalSurgeAmount ?? 0),
    totalAdditionalCharges: Number(totals.totalAdditionalCharges ?? 0),
    totalDiscount: Number(totals.totalDiscount ?? 0),
    totalTax: Number(totals.totalTax ?? 0),
  };

  return {
    generatedAt: new Date().toISOString(),
    metrics: PricingMetrics.snapshot(),
    totals: {
      ...totals,
      ...totalsNumber,
      averageRideFare: Number(totals.averageRideFare ?? 0),
    },
    averages: {
      baseFare: average(totals.totalBaseFare),
      distanceFare: average(totals.totalDistanceFare),
      timeFare: average(totals.totalTimeFare),
      waitingCharge: average(totals.totalWaitingCharge),
      surgeAmount: average(totals.totalSurgeAmount),
      additionalCharges: average(totals.totalAdditionalCharges),
      discount: average(totals.totalDiscount),
      tax: average(totals.totalTax),
    },
    estimatedVsFinal: {
      averageDifference: Number(estimatedVsFinal[0]?.averageDifference ?? 0),
      comparedCount: estimatedVsFinal[0]?.comparedCount ?? 0,
    },
    quotes: Object.fromEntries(quotesByStatus.map((row) => [row.status, row._count._all])),
    pricingConfigs: Object.fromEntries(configByStatus.map((row) => [row.status, row._count._all])),
    pricingConfigChanges: { totalHistoryEntries: pricingHistoryCount },
    adjustments: {
      count: adjustmentsAggregate._count._all,
      totalAdjustmentAmount: Number(adjustmentsAggregate._sum.adjustmentAmount ?? 0),
    },
    fareCalculationIssues: Object.fromEntries(
      calculationIssuesByStatus.map((row) => [row.status, row._count._all]),
    ),
    reconciliation: {
      unresolvedIssues: reconciliationCount,
      paymentAmountDiscrepancies: paymentDiscrepancyCount,
    },
    fareEvents: outboxByStatus.map((row) => ({
      eventName: row.eventName,
      status: row.status,
      count: row._count._all,
    })),
    recentCalculationIssues: recentIssues,
  };
};

export const PricingMonitoringService = { getMonitoringSnapshot };
