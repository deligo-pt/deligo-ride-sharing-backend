import {
  Prisma,
  type DriverEarning,
  type DriverEarningAdjustment,
  type DriverEarningPolicy,
} from '@prisma/client';
import prisma from '../../config/db';
import { buildPaginationMeta } from '../../types/api.types';
import type { TMeta } from '../../utils/sendResponse';
import { ZERO, toFixedMoney } from '../../utils/money';
import {
  BALANCE_EARNING_STATUSES,
  EARNING_CURRENCY,
  EARNING_REPORT_TIME_ZONE,
} from './earning.constant';
import { EarningErrors } from './earning.errors';
import { outstandingOf, payableOf } from './earning.state';
import type {
  ByPeriodQuery,
  EarningListQuery,
  IssueQuery,
  ReconciliationQuery,
  ReportQuery,
} from './earning.validation';

/** Reads for every role. The caller's scope is applied to the query itself, never after it. */

export interface FinanceScope {
  driverId?: string;
  operatorId?: string;
}

type Row = DriverEarning & {
  adjustments: DriverEarningAdjustment[];
  earningPolicy: Pick<DriverEarningPolicy, 'name' | 'earningType'>;
};

const include = {
  adjustments: { where: { status: 'APPLIED' }, orderBy: { createdAt: 'asc' } },
  earningPolicy: { select: { name: true, earningType: true } },
} satisfies Prisma.DriverEarningInclude;

const presentAdjustment = (adjustment: DriverEarningAdjustment): Record<string, unknown> => ({
  adjustmentReference: adjustment.adjustmentReference,
  adjustmentType: adjustment.adjustmentType,
  amount: toFixedMoney(adjustment.amount),
  currency: adjustment.currency,
  description: adjustment.description,
  sourceType: adjustment.sourceType,
  status: adjustment.status,
  createdAt: adjustment.createdAt,
  approvedAt: adjustment.approvedAt,
});

const present = (earning: Row): Record<string, unknown> => {
  const incentives = earning.adjustments
    .filter((row) => row.adjustmentType === 'BONUS' || row.adjustmentType === 'INCENTIVE')
    .reduce((sum, row) => sum.plus(row.amount), ZERO);
  return {
    id: earning.id,
    earningReference: earning.earningReference,
    driverId: earning.driverId,
    operatorId: earning.operatorId,
    rideId: earning.rideId,
    rideReference: earning.rideReference,
    rideCompletedAt: earning.rideCompletedAt,
    grossEligibleAmount: toFixedMoney(earning.grossEligibleAmount),
    platformCommission: toFixedMoney(earning.platformCommission),
    deductions: toFixedMoney(earning.deductions),
    bonuses: toFixedMoney(earning.bonuses.plus(incentives)),
    tips: toFixedMoney(earning.tips),
    netEarningAmount: toFixedMoney(earning.netEarningAmount),
    adjustmentAmount: toFixedMoney(earning.adjustmentAmount),
    payableAmount: toFixedMoney(payableOf(earning)),
    paidAmount: toFixedMoney(earning.paidAmount),
    reservedAmount: toFixedMoney(earning.reservedAmount),
    outstandingAmount: toFixedMoney(outstandingOf(earning)),
    currency: earning.currency,
    earningStatus: earning.earningStatus,
    earningType: earning.earningPolicy.earningType,
    policyName: earning.earningPolicy.name,
    policyVersion: earning.earningPolicyVersion,
    adjustmentReferences: earning.adjustments.map((row) => row.adjustmentReference),
    calculatedAt: earning.calculatedAt,
    availableAt: earning.availableAt,
  };
};

const list = async (
  scope: FinanceScope,
  query: EarningListQuery,
): Promise<{ earnings: Record<string, unknown>[]; meta: TMeta }> => {
  const where: Prisma.DriverEarningWhereInput = {
    ...(query.driverId && { driverId: query.driverId }),
    ...(query.operatorId && { operatorId: query.operatorId }),
    ...(query.status && { earningStatus: query.status }),
    ...(query.rideReference && { rideReference: query.rideReference }),
    ...(query.earningType && { earningPolicy: { earningType: query.earningType } }),
    ...((query.from || query.to) && { rideCompletedAt: { gte: query.from, lte: query.to } }),
    AND: scope,
  };
  const [rows, total] = await Promise.all([
    prisma.driverEarning.findMany({
      where,
      include,
      orderBy: [{ rideCompletedAt: 'desc' }, { id: 'desc' }],
      skip: (query.page - 1) * query.limit,
      take: query.limit,
    }),
    prisma.driverEarning.count({ where }),
  ]);
  return { earnings: rows.map(present), meta: buildPaginationMeta(total, query.page, query.limit) };
};

const detail = async (scope: FinanceScope, earningId: string): Promise<Record<string, unknown>> => {
  const earning = await prisma.driverEarning.findFirst({
    where: { id: earningId, AND: scope },
    include,
  });
  if (!earning) throw EarningErrors.notFound();
  return {
    ...present(earning),
    calculationBreakdown: earning.calculationBreakdown,
    adjustments: earning.adjustments.map(presentAdjustment),
  };
};

/** Everything an investigation needs, including pending adjustments and the full history. */
const adminDetail = async (earningId: string): Promise<Record<string, unknown>> => {
  const earning = await prisma.driverEarning.findUnique({
    where: { id: earningId },
    include: {
      ...include,
      adjustments: { orderBy: { createdAt: 'asc' } },
      history: { orderBy: { createdAt: 'asc' } },
      allocations: {
        orderBy: { createdAt: 'asc' },
        include: { payout: { select: { payoutReference: true, payoutStatus: true } } },
      },
    },
  });
  if (!earning) throw EarningErrors.notFound();
  const applied = earning.adjustments.filter((row) => row.status === 'APPLIED');
  return {
    ...present({ ...earning, adjustments: applied }),
    payoutResponsibility: earning.payoutResponsibility,
    paymentReference: earning.paymentReference,
    finalFareReference: earning.finalFareReference,
    ledgerTransactionId: earning.ledgerTransactionId,
    holdReason: earning.holdReason,
    calculationBreakdown: earning.calculationBreakdown,
    earningPolicySnapshot: earning.earningPolicySnapshot,
    adjustments: earning.adjustments.map((row) => ({
      ...presentAdjustment(row),
      id: row.id,
      reason: row.reason,
      sourceReference: row.sourceReference,
      createdBy: row.createdBy,
      approvedBy: row.approvedBy,
      makerCheckerRequestId: row.makerCheckerRequestId,
    })),
    history: earning.history,
    payouts: earning.allocations.map((row) => ({
      payoutId: row.payoutId,
      payoutReference: row.payout.payoutReference,
      payoutStatus: row.payout.payoutStatus,
      amount: toFixedMoney(row.amount),
      allocationStatus: row.status,
    })),
  };
};

/** The payable subledger by category (§8.1), derived from the records themselves on every read. */
const balances = async (
  scope: FinanceScope,
  period: { from?: Date; to?: Date } = {},
): Promise<Record<string, unknown>> => {
  const inPeriod = (period.from || period.to) && { gte: period.from, lte: period.to };
  const [groups, reservations] = await Promise.all([
    prisma.driverEarning.groupBy({
      by: ['earningStatus', 'operatorId', 'payoutResponsibility'],
      where: { ...scope, ...(inPeriod && { rideCompletedAt: inPeriod }) },
      _sum: {
        grossEligibleAmount: true,
        platformCommission: true,
        deductions: true,
        netEarningAmount: true,
        adjustmentAmount: true,
        paidAmount: true,
        reservedAmount: true,
      },
      _count: true,
    }),
    prisma.driverPayoutAllocation.groupBy({
      by: ['payoutId'],
      where: {
        status: 'ACTIVE',
        earning: { ...scope, ...(inPeriod && { rideCompletedAt: inPeriod }) },
      },
      _sum: { amount: true },
    }),
  ]);
  const inTransfer = new Set(
    (
      await prisma.driverPayout.findMany({
        where: {
          id: { in: reservations.map((row) => row.payoutId) },
          payoutStatus: { in: ['PROCESSING', 'REQUIRES_REVIEW'] },
        },
        select: { id: true },
      })
    ).map((payout) => payout.id),
  );

  const total = {
    pending: ZERO,
    available: ZERO,
    onHold: ZERO,
    outstanding: ZERO,
    reserved: ZERO,
    processing: ZERO,
    paid: ZERO,
    reversed: ZERO,
    adjustments: ZERO,
    gross: ZERO,
    commission: ZERO,
    deductions: ZERO,
    net: ZERO,
  };
  const byOperator = new Map<string | null, Prisma.Decimal>();
  let count = 0;
  for (const row of groups) {
    const amounts = {
      netEarningAmount: row._sum.netEarningAmount ?? ZERO,
      adjustmentAmount: row._sum.adjustmentAmount ?? ZERO,
      paidAmount: row._sum.paidAmount ?? ZERO,
      reservedAmount: row._sum.reservedAmount ?? ZERO,
    };
    const owed = outstandingOf(amounts);
    count += row._count;
    total.gross = total.gross.plus(row._sum.grossEligibleAmount ?? ZERO);
    total.commission = total.commission.plus(row._sum.platformCommission ?? ZERO);
    total.deductions = total.deductions.plus(row._sum.deductions ?? ZERO);
    total.net = total.net.plus(amounts.netEarningAmount);
    total.adjustments = total.adjustments.plus(amounts.adjustmentAmount);
    total.paid = total.paid.plus(amounts.paidAmount);
    if (row.payoutResponsibility === 'PLATFORM')
      total.outstanding = total.outstanding.plus(payableOf(amounts)).minus(amounts.paidAmount);
    if (row.earningStatus === 'REVERSED')
      total.reversed = total.reversed.plus(amounts.netEarningAmount);
    if (row.earningStatus === 'PENDING' || row.earningStatus === 'PROCESSING')
      total.pending = total.pending.plus(owed);
    if (row.earningStatus === 'ON_HOLD') total.onHold = total.onHold.plus(owed);
    if (BALANCE_EARNING_STATUSES.includes(row.earningStatus)) {
      total.available = total.available.plus(owed);
      byOperator.set(row.operatorId, (byOperator.get(row.operatorId) ?? ZERO).plus(owed));
    }
  }
  for (const row of reservations) {
    const amount = row._sum.amount ?? ZERO;
    if (inTransfer.has(row.payoutId)) total.processing = total.processing.plus(amount);
    else total.reserved = total.reserved.plus(amount);
  }
  return {
    currency: EARNING_CURRENCY,
    earningCount: count,
    pendingEarnings: toFixedMoney(total.pending),
    availableBalance: toFixedMoney(total.available),
    onHoldEarnings: toFixedMoney(total.onHold),
    reservedPayoutAmount: toFixedMoney(total.reserved),
    processingPayoutAmount: toFixedMoney(total.processing),
    outstandingPlatformPayable: toFixedMoney(total.outstanding),
    paidEarnings: toFixedMoney(total.paid),
    reversedEarnings: toFixedMoney(total.reversed),
    authorizedAdjustments: toFixedMoney(total.adjustments),
    totalGrossEarnings: toFixedMoney(total.gross),
    totalPlatformCommission: toFixedMoney(total.commission),
    totalDeductions: toFixedMoney(total.deductions),
    totalNetEarnings: toFixedMoney(total.net),
    availableByOperator: [...byOperator].map(([operatorId, amount]) => ({
      operatorId,
      availableBalance: toFixedMoney(amount),
    })),
  };
};

interface PeriodRow {
  period: string;
  rides: number;
  gross: Prisma.Decimal;
  commission: Prisma.Decimal;
  deductions: Prisma.Decimal;
  net: Prisma.Decimal;
  adjustments: Prisma.Decimal;
}

/** Periods are Lisbon calendar days, weeks and months. Defaults to the last 90 days. */
const byPeriod = async (
  driverId: string,
  query: ByPeriodQuery,
): Promise<Record<string, unknown>[]> => {
  const to = query.to ?? new Date();
  const from = query.from ?? new Date(to.getTime() - 90 * 86_400_000);
  const rows = await prisma.$queryRaw<PeriodRow[]>(Prisma.sql`
    SELECT to_char(date_trunc(${query.period}, ("rideCompletedAt" AT TIME ZONE 'UTC') AT TIME ZONE ${EARNING_REPORT_TIME_ZONE}), 'YYYY-MM-DD') AS "period",
           count(*)::int AS "rides",
           sum("grossEligibleAmount") AS "gross", sum("platformCommission") AS "commission",
           sum("deductions") AS "deductions", sum("netEarningAmount") AS "net",
           sum("adjustmentAmount") AS "adjustments"
      FROM "driver_earnings"
     WHERE "driverId" = ${driverId} AND "rideCompletedAt" >= ${from} AND "rideCompletedAt" <= ${to}
     GROUP BY 1 ORDER BY 1 DESC`);
  return rows.map((row) => ({
    periodStart: row.period,
    rides: row.rides,
    grossEligibleAmount: toFixedMoney(row.gross),
    platformCommission: toFixedMoney(row.commission),
    deductions: toFixedMoney(row.deductions),
    netEarningAmount: toFixedMoney(row.net),
    adjustmentAmount: toFixedMoney(row.adjustments),
    payableAmount: toFixedMoney(row.net.plus(row.adjustments)),
    currency: EARNING_CURRENCY,
  }));
};

/** Unresolved findings; for one Operator only those about its own Rides, earnings and payouts. */
const countOpenFindings = async (operatorId?: string): Promise<number> => {
  if (!operatorId) {
    return prisma.driverFinanceReconciliationRecord.count({
      where: { status: { not: 'RESOLVED' } },
    });
  }
  const [row] = await prisma.$queryRaw<Array<{ count: number }>>(Prisma.sql`
    SELECT count(*)::int AS "count"
      FROM "driver_finance_reconciliation_records" f
     WHERE f."status" <> 'RESOLVED' AND CASE f."subjectType"
       WHEN 'DRIVER_EARNING' THEN EXISTS (
         SELECT 1 FROM "driver_earnings" d WHERE d."id" = f."subjectId" AND d."operatorId" = ${operatorId})
       WHEN 'DRIVER_EARNING_ADJUSTMENT' THEN EXISTS (
         SELECT 1 FROM "driver_earning_adjustments" j JOIN "driver_earnings" d ON d."id" = j."earningId"
          WHERE j."id" = f."subjectId" AND d."operatorId" = ${operatorId})
       WHEN 'DRIVER_PAYOUT' THEN EXISTS (
         SELECT 1 FROM "driver_payouts" o WHERE o."id" = f."subjectId" AND o."operatorId" = ${operatorId})
       WHEN 'RIDE_REFUND' THEN EXISTS (
         SELECT 1 FROM "rides" r WHERE r."id" = split_part(f."subjectId", ':', 1) AND r."operatorId" = ${operatorId})
       ELSE false END`);
  return row?.count ?? 0;
};

/** §22. Operational totals only: none of them states an accounting or VAT treatment. */
const report = async (query: ReportQuery): Promise<Record<string, unknown>> => {
  const operator = query.operatorId ? { operatorId: query.operatorId } : {};
  const period = query.from || query.to ? { gte: query.from, lte: query.to } : undefined;
  const [totals, rides, payouts, manual, openFindings] = await Promise.all([
    balances(operator, query),
    prisma.rideFare.aggregate({
      where: {
        ride: { driverEarning: { ...operator, ...(period && { rideCompletedAt: period }) } },
      },
      _sum: { finalPayableAmount: true, taxAmount: true },
    }),
    prisma.driverPayout.groupBy({
      by: ['payoutStatus'],
      where: { ...operator, ...(period && { requestedAt: period }) },
      _sum: { requestedAmount: true, paidAmount: true },
      _count: true,
    }),
    prisma.driverEarningAdjustment.groupBy({
      by: ['adjustmentType'],
      where: {
        status: 'APPLIED',
        earning: operator,
        ...(period && { approvedAt: period }),
      },
      _sum: { amount: true },
      _count: true,
    }),
    countOpenFindings(query.operatorId),
  ]);
  return {
    from: query.from ?? null,
    to: query.to ?? null,
    customerFares: {
      totalFinalFares: toFixedMoney(rides._sum.finalPayableAmount),
      taxIncludedInFares: toFixedMoney(rides._sum.taxAmount),
    },
    driverEarnings: totals,
    payouts: payouts.map((row) => ({
      status: row.payoutStatus,
      count: row._count,
      requestedAmount: toFixedMoney(row._sum.requestedAmount),
      transferredAmount: toFixedMoney(row._sum.paidAmount),
    })),
    adjustments: manual.map((row) => ({
      adjustmentType: row.adjustmentType,
      count: row._count,
      amount: toFixedMoney(row._sum.amount),
    })),
    openReconciliationFindings: openFindings,
  };
};

const reconciliation = async (query: ReconciliationQuery) => {
  const where: Prisma.DriverFinanceReconciliationRecordWhereInput = {
    ...(query.status && { status: query.status }),
    ...(query.check && { check: query.check }),
  };
  const [records, total] = await Promise.all([
    prisma.driverFinanceReconciliationRecord.findMany({
      where,
      orderBy: { lastSeenAt: 'desc' },
      skip: (query.page - 1) * query.limit,
      take: query.limit,
    }),
    prisma.driverFinanceReconciliationRecord.count({ where }),
  ]);
  return { records, meta: buildPaginationMeta(total, query.page, query.limit) };
};

const issues = async (query: IssueQuery) => {
  const where = { status: query.status };
  const [rows, total] = await Promise.all([
    prisma.driverEarningIssue.findMany({
      where,
      orderBy: { lastSeenAt: 'desc' },
      skip: (query.page - 1) * query.limit,
      take: query.limit,
    }),
    prisma.driverEarningIssue.count({ where }),
  ]);
  return { issues: rows, meta: buildPaginationMeta(total, query.page, query.limit) };
};

export const EarningQueryService = {
  list,
  detail,
  adminDetail,
  balances,
  byPeriod,
  report,
  reconciliation,
  issues,
};
