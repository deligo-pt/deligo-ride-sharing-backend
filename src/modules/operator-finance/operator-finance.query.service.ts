import {
  Prisma,
  type OperatorPayableTransactionType,
  type OperatorRevenue,
  type OperatorSettlement,
  type OperatorSettlementAdjustment,
} from '@prisma/client';
import prisma from '../../config/db';
import { buildPaginationMeta } from '../../types/api.types';
import { ZERO, toFixedMoney } from '../../utils/money';
import type { TMeta } from '../../utils/sendResponse';
import { OperatorConfigurationService, presentConfiguration } from './configuration.service';
import { presentDestination } from './destination.service';
import {
  IN_FLIGHT_SETTLEMENT_STATUSES,
  OPERATOR_FINANCE_CURRENCY,
  OPERATOR_FINANCE_TIME_ZONE,
  SUBJECT,
} from './operator-finance.constant';
import { OperatorFinanceErrors } from './operator-finance.errors';
import { outstandingOf, payableOf } from './operator-finance.state';
import type {
  AdjustmentQuery,
  OperatorListQuery,
  ReportQuery,
  RevenueQuery,
  SettlementQuery,
} from './operator-finance.validation';
import { availableForSettlement } from './settlement.service';

/** Reads for every role. The Operator scope is part of each query, never applied afterwards. */

export type OperatorScope = { operatorId?: string };
type Row = Record<string, unknown>;
type Page<K extends string> = Record<K, Row[]> & { meta: TMeta };

const paging = ({ page, limit }: { page: number; limit: number }) => ({
  skip: (page - 1) * limit,
  take: limit,
});
const between = (query: { from?: Date; to?: Date }): Prisma.DateTimeFilter | undefined =>
  query.from || query.to ? { gte: query.from, lte: query.to } : undefined;

// ------------------------------------------------------------------------------------- revenue

const presentRevenue = (revenue: OperatorRevenue): Row => ({
  id: revenue.id,
  revenueReference: revenue.revenueReference,
  operatorId: revenue.operatorId,
  rideId: revenue.rideId,
  rideReference: revenue.rideReference,
  rideCompletedAt: revenue.rideCompletedAt,
  driverId: revenue.driverId,
  grossEligibleAmount: toFixedMoney(revenue.grossEligibleAmount),
  driverEarningAmount: revenue.driverEarningAmount && toFixedMoney(revenue.driverEarningAmount),
  platformCommission: toFixedMoney(revenue.platformCommission),
  deductions: toFixedMoney(revenue.deductions),
  operatorRevenue: toFixedMoney(revenue.operatorRevenue),
  adjustments: toFixedMoney(revenue.adjustments),
  payableAmount: toFixedMoney(payableOf(revenue)),
  settledAmount: toFixedMoney(revenue.settledAmount),
  reservedAmount: toFixedMoney(revenue.reservedAmount),
  outstandingAmount: toFixedMoney(outstandingOf(revenue)),
  currency: revenue.currency,
  revenueStatus: revenue.revenueStatus,
  commercialAgreementId: revenue.commercialAgreementId,
  agreementVersion: revenue.agreementVersion,
  calculatedAt: revenue.calculatedAt,
  confirmedAt: revenue.confirmedAt,
  availableAt: revenue.availableAt,
});

const presentAdjustment = (row: OperatorSettlementAdjustment): Row => ({
  id: row.id,
  adjustmentReference: row.adjustmentReference,
  adjustmentType: row.adjustmentType,
  amount: toFixedMoney(row.amount),
  currency: row.currency,
  description: row.description,
  operatorRevenueId: row.operatorRevenueId,
  settlementId: row.settlementId,
  status: row.status,
  createdAt: row.createdAt,
  approvedAt: row.approvedAt,
});

const revenueWhere = (
  scope: OperatorScope,
  query: Omit<RevenueQuery, 'page' | 'limit'>,
): Prisma.OperatorRevenueWhereInput => ({
  ...(query.driverId && { driverId: query.driverId }),
  ...(query.rideId && { rideId: query.rideId }),
  ...(query.rideReference && { rideReference: query.rideReference }),
  ...(query.revenueStatus && { revenueStatus: query.revenueStatus }),
  ...(query.agreementId && { commercialAgreementId: query.agreementId }),
  ...(query.currency && { currency: query.currency }),
  rideCompletedAt: between(query),
  AND: scope,
});

const listRevenue = async (scope: OperatorScope, query: RevenueQuery): Promise<Page<'revenue'>> => {
  const where = revenueWhere(scope, query);
  const [rows, total] = await Promise.all([
    prisma.operatorRevenue.findMany({
      where,
      orderBy: [{ rideCompletedAt: 'desc' }, { id: 'desc' }],
      ...paging(query),
    }),
    prisma.operatorRevenue.count({ where }),
  ]);
  return {
    revenue: rows.map(presentRevenue),
    meta: buildPaginationMeta(total, query.page, query.limit),
  };
};

const agreementTerms = (snapshot: Prisma.JsonValue): Row => {
  const terms = snapshot as Record<string, unknown>;
  return Object.fromEntries(
    [
      'agreementName',
      'agreementType',
      'version',
      'revenueModel',
      'platformCommissionType',
      'platformCommissionValue',
      'operatorShareType',
      'operatorShareValue',
      'fixedServiceFee',
    ].map((name) => [name, terms[name] ?? null]),
  );
};

const revenueDetail = async (scope: OperatorScope, revenueId: string): Promise<Row> => {
  const revenue = await prisma.operatorRevenue.findFirst({
    where: { id: revenueId, AND: scope },
    include: {
      adjustmentRows: { where: { status: 'APPLIED' }, orderBy: { createdAt: 'asc' } },
      holds: { where: { status: 'ACTIVE' }, select: { holdType: true, createdAt: true } },
      allocations: {
        where: { status: { not: 'RELEASED' } },
        include: { settlement: { select: { settlementReference: true, settlementStatus: true } } },
      },
    },
  });
  if (!revenue) throw OperatorFinanceErrors.revenueNotFound();
  return {
    ...presentRevenue(revenue),
    agreement: agreementTerms(revenue.agreementSnapshot),
    calculationBreakdown: revenue.calculationBreakdown,
    adjustmentHistory: revenue.adjustmentRows.map(presentAdjustment),
    activeHolds: revenue.holds,
    settlements: revenue.allocations.map((row) => ({
      settlementId: row.settlementId,
      ...row.settlement,
      amount: toFixedMoney(row.amount),
    })),
  };
};

/** Adds what an investigation needs: sources, snapshots, ledger references and full history. */
const adminRevenueDetail = async (revenueId: string): Promise<Row> => {
  const [detail, revenue, adjustments, holds, history] = await Promise.all([
    revenueDetail({}, revenueId),
    prisma.operatorRevenue.findUniqueOrThrow({
      where: { id: revenueId },
      include: { transactions: { orderBy: { createdAt: 'asc' } }, chargebacks: true },
    }),
    prisma.operatorSettlementAdjustment.findMany({
      where: { operatorRevenueId: revenueId },
      orderBy: { createdAt: 'asc' },
    }),
    prisma.operatorFinancialHold.findMany({
      where: { operatorRevenueId: revenueId },
      orderBy: { createdAt: 'asc' },
    }),
    prisma.operatorFinanceHistory.findMany({
      where: { subjectType: SUBJECT.REVENUE, subjectId: revenueId },
      orderBy: { createdAt: 'asc' },
    }),
  ]);
  return {
    ...detail,
    paymentId: revenue.paymentId,
    agreementSnapshot: revenue.agreementSnapshot,
    fareSnapshot: revenue.fareSnapshot,
    driverEarningSnapshot: revenue.driverEarningSnapshot,
    ledgerPostedAt: revenue.ledgerPostedAt,
    ledgerTransactionId: revenue.ledgerTransactionId,
    payableTransactions: revenue.transactions,
    adjustmentHistory: adjustments,
    holds,
    chargebacks: revenue.chargebacks,
    history,
  };
};

const listAdjustments = async (
  operatorId: string,
  query: AdjustmentQuery,
): Promise<Page<'adjustments'>> => {
  const where: Prisma.OperatorSettlementAdjustmentWhereInput = {
    operatorId,
    status: 'APPLIED',
    ...(query.adjustmentType && { adjustmentType: query.adjustmentType }),
    ...(query.currency && { currency: query.currency }),
    createdAt: between(query),
  };
  const [rows, total] = await Promise.all([
    prisma.operatorSettlementAdjustment.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      ...paging(query),
    }),
    prisma.operatorSettlementAdjustment.count({ where }),
  ]);
  return {
    adjustments: rows.map(presentAdjustment),
    meta: buildPaginationMeta(total, query.page, query.limit),
  };
};

// --------------------------------------------------------------------------------- settlements

/** The account fingerprint is an internal comparison value and never leaves the server. */
const publicDestination = (snapshot: Prisma.JsonValue): Row => {
  const visible = { ...(snapshot as Row) };
  delete visible.accountFingerprint;
  return visible;
};

export const presentSettlement = (settlement: OperatorSettlement): Row => ({
  id: settlement.id,
  settlementReference: settlement.settlementReference,
  operatorId: settlement.operatorId,
  settlementPeriodStart: settlement.settlementPeriodStart,
  settlementPeriodEnd: settlement.settlementPeriodEnd,
  grossRevenue: toFixedMoney(settlement.grossRevenue),
  platformCommission: toFixedMoney(settlement.platformCommission),
  deductions: toFixedMoney(settlement.deductions),
  adjustments: toFixedMoney(settlement.adjustments),
  previousOutstandingBalance: toFixedMoney(settlement.previousOutstandingBalance),
  settlementAmount: toFixedMoney(settlement.settlementAmount),
  currency: settlement.currency,
  settlementStatus: settlement.settlementStatus,
  destination: publicDestination(settlement.destinationSnapshot),
  failureCode: settlement.failureCode,
  requestedAt: settlement.requestedAt,
  approvedAt: settlement.approvedAt,
  processedAt: settlement.processedAt,
  completedAt: settlement.completedAt,
});

const listSettlements = async (
  scope: OperatorScope,
  query: SettlementQuery,
): Promise<Page<'settlements'>> => {
  const where: Prisma.OperatorSettlementWhereInput = {
    ...(query.settlementStatus && { settlementStatus: query.settlementStatus }),
    ...(query.settlementReference && { settlementReference: query.settlementReference }),
    ...(query.currency && { currency: query.currency }),
    requestedAt: between(query),
    AND: scope,
  };
  const [rows, total] = await Promise.all([
    prisma.operatorSettlement.findMany({
      where,
      orderBy: [{ requestedAt: 'desc' }, { id: 'desc' }],
      ...paging(query),
    }),
    prisma.operatorSettlement.count({ where }),
  ]);
  return {
    settlements: rows.map(presentSettlement),
    meta: buildPaginationMeta(total, query.page, query.limit),
  };
};

const settlementDetail = async (scope: OperatorScope, settlementId: string): Promise<Row> => {
  const settlement = await prisma.operatorSettlement.findFirst({
    where: { id: settlementId, AND: scope },
    include: {
      history: {
        orderBy: { createdAt: 'asc' },
        select: { action: true, previousStatus: true, newStatus: true, createdAt: true },
      },
    },
  });
  if (!settlement) throw OperatorFinanceErrors.settlementNotFound();
  return {
    ...presentSettlement(settlement),
    calculation: settlement.calculationSnapshot,
    history: settlement.history,
  };
};

const adminSettlementDetail = async (settlementId: string): Promise<Row> => {
  const settlement = await prisma.operatorSettlement.findUnique({
    where: { id: settlementId },
    include: {
      history: { orderBy: { createdAt: 'asc' } },
      attempts: { orderBy: { attemptNumber: 'asc' } },
      allocations: { orderBy: { createdAt: 'asc' } },
      adjustedBy: { orderBy: { createdAt: 'asc' } },
    },
  });
  if (!settlement) throw OperatorFinanceErrors.settlementNotFound();
  return {
    ...presentSettlement(settlement),
    calculation: settlement.calculationSnapshot,
    snapshotHash: settlement.snapshotHash,
    provider: settlement.provider,
    providerReference: settlement.providerReference,
    failureReason: settlement.failureReason,
    reviewReason: settlement.reviewReason,
    requestedBy: settlement.requestedBy,
    approvedBy: settlement.approvedBy,
    history: settlement.history,
    attempts: settlement.attempts,
    allocations: settlement.allocations,
    reversals: settlement.adjustedBy.map(presentAdjustment),
  };
};

// --------------------------------------------------------------------------- balances (§9.1)

/** The position of one Operator, derived from its records and ledger postings on every read. */
const summary = async (operatorId: string): Promise<Row> => {
  const [groups, standAlone, reservations, ledger, position] = await Promise.all([
    prisma.operatorRevenue.groupBy({
      by: ['revenueStatus'],
      where: { operatorId },
      _sum: {
        grossEligibleAmount: true,
        platformCommission: true,
        deductions: true,
        operatorRevenue: true,
        adjustments: true,
        settledAmount: true,
        reservedAmount: true,
      },
      _count: true,
    }),
    prisma.operatorSettlementAdjustment.aggregate({
      where: { operatorId, operatorRevenueId: null, status: 'APPLIED' },
      _sum: { amount: true },
    }),
    prisma.operatorSettlement.findMany({
      where: { operatorId, allocations: { some: { status: 'ACTIVE' } } },
      select: { settlementStatus: true, settlementAmount: true },
    }),
    prisma.operatorPayableTransaction.groupBy({
      by: ['transactionType', 'direction'],
      where: { operatorId },
      _sum: { amount: true },
    }),
    availableForSettlement(prisma, operatorId),
  ]);
  const total = {
    pending: ZERO,
    confirmed: ZERO,
    onHold: position.heldAmount,
    reversed: ZERO,
    gross: ZERO,
    commission: ZERO,
    deductions: ZERO,
    revenue: ZERO,
    adjustments: standAlone._sum.amount ?? ZERO,
    outstanding: ZERO,
    settled: ZERO,
  };
  let count = 0;
  for (const { revenueStatus: status, _sum: sum, _count } of groups) {
    const owed = outstandingOf({
      operatorRevenue: sum.operatorRevenue ?? ZERO,
      adjustments: sum.adjustments ?? ZERO,
      settledAmount: sum.settledAmount ?? ZERO,
      reservedAmount: sum.reservedAmount ?? ZERO,
    });
    count += _count;
    total.gross = total.gross.plus(sum.grossEligibleAmount ?? ZERO);
    total.commission = total.commission.plus(sum.platformCommission ?? ZERO);
    total.deductions = total.deductions.plus(sum.deductions ?? ZERO);
    total.revenue = total.revenue.plus(sum.operatorRevenue ?? ZERO);
    total.adjustments = total.adjustments.plus(sum.adjustments ?? ZERO);
    if (status === 'PENDING' || status === 'PROCESSING') total.pending = total.pending.plus(owed);
    if (status === 'CONFIRMED') total.confirmed = total.confirmed.plus(owed);
    if (status === 'ON_HOLD') total.onHold = total.onHold.plus(owed);
    if (status === 'REVERSED') {
      total.reversed = total.reversed.plus(sum.operatorRevenue ?? ZERO);
    }
  }
  for (const { transactionType, direction, _sum } of ledger) {
    const amount = _sum.amount ?? ZERO;
    const signed = direction === 'CREDIT' ? amount : amount.negated();
    total.outstanding = total.outstanding.plus(signed);
    if (transactionType === 'SETTLEMENT') total.settled = total.settled.minus(signed);
  }
  const reservedIn = (inFlight: boolean): Prisma.Decimal =>
    reservations
      .filter((row) => IN_FLIGHT_SETTLEMENT_STATUSES.includes(row.settlementStatus) === inFlight)
      .reduce((sum, row) => sum.plus(row.settlementAmount), ZERO);
  return {
    operatorId,
    currency: OPERATOR_FINANCE_CURRENCY,
    revenueCount: count,
    pendingRevenue: toFixedMoney(total.pending),
    confirmedRevenue: toFixedMoney(total.confirmed),
    availableForSettlement: toFixedMoney(position.available),
    onHoldAmount: toFixedMoney(total.onHold),
    settlementsBlocked: position.blocked,
    reservedForSettlement: toFixedMoney(reservedIn(false)),
    processingSettlement: toFixedMoney(reservedIn(true)),
    settledAmount: toFixedMoney(total.settled),
    adjustments: toFixedMoney(total.adjustments),
    reversedAmount: toFixedMoney(total.reversed),
    outstandingBalance: toFixedMoney(total.outstanding),
    totalGrossEligibleRevenue: toFixedMoney(total.gross),
    totalPlatformCommission: toFixedMoney(total.commission),
    totalDeductions: toFixedMoney(total.deductions),
    totalOperatorRevenue: toFixedMoney(total.revenue),
  };
};

// ------------------------------------------------------------------------------- reports (§22)

const SETTLED_TYPES: OperatorPayableTransactionType[] = ['SETTLEMENT', 'SETTLEMENT_REVERSAL'];

/** §22.3. Opening + movements = closing, all from the payable postings of the shared ledger. */
const statement = async (operatorId: string, period: { from?: Date; to?: Date }): Promise<Row> => {
  const sum = async (createdAt?: Prisma.DateTimeFilter) => {
    const rows = await prisma.operatorPayableTransaction.groupBy({
      by: ['transactionType', 'direction'],
      where: { operatorId, createdAt },
      _sum: { amount: true },
    });
    return (types?: OperatorPayableTransactionType[]): Prisma.Decimal =>
      rows
        .filter((row) => !types || types.includes(row.transactionType))
        .reduce(
          (total, row) =>
            row.direction === 'CREDIT'
              ? total.plus(row._sum.amount ?? ZERO)
              : total.minus(row._sum.amount ?? ZERO),
          ZERO,
        );
  };
  const nothing = (): Prisma.Decimal => ZERO;
  const [before, during, everything, components, reserved] = await Promise.all([
    period.from ? sum({ lt: period.from }) : nothing,
    sum(between(period)),
    sum(),
    prisma.operatorRevenue.aggregate({
      where: { operatorId, ledgerPostedAt: { not: null, ...between(period) } },
      _sum: { grossEligibleAmount: true, platformCommission: true, deductions: true },
    }),
    prisma.operatorSettlementAllocation.aggregate({
      where: { status: 'ACTIVE', settlement: { operatorId } },
      _sum: { amount: true },
    }),
  ]);
  const movements = during();
  const adjustments = movements.minus(during(['REVENUE'])).minus(during(SETTLED_TYPES));
  return {
    openingBalance: toFixedMoney(before()),
    newOperatorRevenue: toFixedMoney(during(['REVENUE'])),
    grossEligibleRevenue: toFixedMoney(components._sum.grossEligibleAmount),
    platformCommission: toFixedMoney(components._sum.platformCommission),
    contractualDeductions: toFixedMoney(components._sum.deductions),
    approvedAdjustments: toFixedMoney(adjustments),
    completedSettlements: toFixedMoney(during(['SETTLEMENT']).negated()),
    reversedSettlements: toFixedMoney(during(['SETTLEMENT_REVERSAL'])),
    closingBalance: toFixedMoney(before().plus(movements)),
    settlementReservations: toFixedMoney(reserved._sum.amount),
    outstandingPayable: toFixedMoney(everything()),
  };
};

const REVENUE_SUMS = {
  grossEligibleAmount: true,
  driverEarningAmount: true,
  platformCommission: true,
  deductions: true,
  operatorRevenue: true,
  adjustments: true,
} as const;

const presentSums = (
  sum: Partial<Record<keyof typeof REVENUE_SUMS, Prisma.Decimal | null>>,
): Row => ({
  grossEligibleAmount: toFixedMoney(sum.grossEligibleAmount),
  driverEarningAmount: toFixedMoney(sum.driverEarningAmount),
  platformCommission: toFixedMoney(sum.platformCommission),
  deductions: toFixedMoney(sum.deductions),
  operatorRevenue: toFixedMoney(sum.operatorRevenue),
  adjustments: toFixedMoney(sum.adjustments),
});

/** Lisbon calendar days, weeks or months. */
const revenueByPeriod = async (
  operatorId: string,
  query: Pick<
    ReportQuery,
    'period' | 'from' | 'to' | 'driverId' | 'rideId' | 'revenueStatus' | 'agreementId'
  >,
): Promise<Row[]> => {
  const conditions = [
    Prisma.sql`"operatorId" = ${operatorId}`,
    ...(query.from ? [Prisma.sql`"rideCompletedAt" >= ${query.from}`] : []),
    ...(query.to ? [Prisma.sql`"rideCompletedAt" <= ${query.to}`] : []),
    ...(query.driverId ? [Prisma.sql`"driverId" = ${query.driverId}`] : []),
    ...(query.rideId ? [Prisma.sql`"rideId" = ${query.rideId}`] : []),
    ...(query.revenueStatus ? [Prisma.sql`"revenueStatus"::text = ${query.revenueStatus}`] : []),
    ...(query.agreementId ? [Prisma.sql`"commercialAgreementId" = ${query.agreementId}`] : []),
  ];
  const rows = await prisma.$queryRaw<
    Array<{ period: string; rides: number } & Record<keyof typeof REVENUE_SUMS, Prisma.Decimal>>
  >(Prisma.sql`
    SELECT to_char(date_trunc(${query.period}, ("rideCompletedAt" AT TIME ZONE 'UTC') AT TIME ZONE ${OPERATOR_FINANCE_TIME_ZONE}), 'YYYY-MM-DD') AS "period",
           count(*)::int AS "rides",
           sum("grossEligibleAmount") AS "grossEligibleAmount",
           sum("driverEarningAmount") AS "driverEarningAmount",
           sum("platformCommission") AS "platformCommission", sum("deductions") AS "deductions",
           sum("operatorRevenue") AS "operatorRevenue", sum("adjustments") AS "adjustments"
      FROM "operator_revenues"
     WHERE ${Prisma.join(conditions, ' AND ')}
     GROUP BY 1 ORDER BY 1 DESC LIMIT 400`);
  return rows.map(({ period, rides, ...sums }) => ({
    periodStart: period,
    rides,
    ...presentSums(sums),
  }));
};

const settlementsByStatus = async (operatorId: string, query: ReportQuery): Promise<Row[]> =>
  (
    await prisma.operatorSettlement.groupBy({
      by: ['settlementStatus'],
      where: {
        operatorId,
        ...(query.settlementStatus && { settlementStatus: query.settlementStatus }),
        requestedAt: between(query),
      },
      _sum: { settlementAmount: true },
      _count: true,
    })
  ).map((row) => ({
    settlementStatus: row.settlementStatus,
    count: row._count,
    amount: toFixedMoney(row._sum.settlementAmount),
  }));

const adjustmentsByType = async (operatorId: string, query: ReportQuery) =>
  (
    await prisma.operatorSettlementAdjustment.groupBy({
      by: ['adjustmentType'],
      where: { operatorId, status: 'APPLIED', approvedAt: between(query) },
      _sum: { amount: true },
      _count: true,
    })
  ).map((row) => ({
    adjustmentType: row.adjustmentType,
    count: row._count,
    amount: toFixedMoney(row._sum.amount),
  }));

/**
 * Every report of §22 in one answer, derived from the records. None of its figures states an
 * accounting or VAT treatment (§23). Settlement details need their own permission.
 */
const report = async (
  operatorId: string,
  query: ReportQuery,
  withSettlements: boolean,
): Promise<{ report: Row; meta: TMeta }> => {
  const where = revenueWhere({ operatorId }, query);
  const [balances, account, periods, drivers, adjustments, transactions, holds, rides] =
    await Promise.all([
      summary(operatorId),
      statement(operatorId, query),
      revenueByPeriod(operatorId, query),
      prisma.operatorRevenue.groupBy({
        by: ['driverId'],
        where,
        _sum: REVENUE_SUMS,
        _count: true,
        orderBy: { driverId: 'asc' },
      }),
      adjustmentsByType(operatorId, query),
      prisma.operatorPayableTransaction.groupBy({
        by: ['transactionType', 'direction'],
        where: {
          operatorId,
          ...(query.transactionType && { transactionType: query.transactionType }),
          createdAt: between(query),
        },
        _sum: { amount: true },
        _count: true,
      }),
      prisma.operatorFinancialHold.findMany({
        where: { operatorId, status: 'ACTIVE' },
        orderBy: { createdAt: 'desc' },
        select: { holdType: true, amount: true, operatorRevenueId: true, createdAt: true },
        take: 100,
      }),
      listRevenue({ operatorId }, query),
    ]);
  const [settlements, dailyReports] = withSettlements
    ? await Promise.all([
        settlementsByStatus(operatorId, query),
        prisma.operatorFinanceReport.findMany({
          where: { operatorId, periodStart: between(query) },
          orderBy: { periodStart: 'desc' },
          select: { periodStart: true, periodEnd: true, data: true, generatedAt: true },
          take: 31,
        }),
      ])
    : [null, null];
  return {
    report: {
      from: query.from ?? null,
      to: query.to ?? null,
      currency: OPERATOR_FINANCE_CURRENCY,
      balances,
      statement: account,
      revenueByPeriod: periods,
      driverSummaries: drivers.map((row) => ({
        driverId: row.driverId,
        rides: row._count,
        ...presentSums(row._sum),
      })),
      adjustments,
      refundAdjustments: adjustments.filter((row) => row.adjustmentType === 'REFUND'),
      chargebackAdjustments: adjustments.filter((row) => row.adjustmentType === 'CHARGEBACK'),
      payableTransactions: transactions.map((row) => ({
        transactionType: row.transactionType,
        direction: row.direction,
        count: row._count,
        amount: toFixedMoney(row._sum.amount),
      })),
      financialHolds: holds.map((hold) => ({
        ...hold,
        amount: hold.amount && toFixedMoney(hold.amount),
      })),
      rides: rides.revenue,
      ...(withSettlements && { settlements, dailyReports }),
    },
    meta: rides.meta,
  };
};

/** What is stored for one finished day. */
const dailyReport = async (operatorId: string, from: Date, to: Date): Promise<Row> => {
  const [revenue, account] = await Promise.all([
    prisma.operatorRevenue.aggregate({
      where: { operatorId, rideCompletedAt: { gte: from, lte: to } },
      _sum: REVENUE_SUMS,
      _count: true,
    }),
    statement(operatorId, { from, to }),
  ]);
  return { rides: revenue._count, ...presentSums(revenue._sum), statement: account };
};

// ----------------------------------------------------------------------------- administrators

const OPERATOR_IDENTITY = {
  id: true,
  operatorReference: true,
  tradingName: true,
  legalCompanyName: true,
  status: true,
} as const;

const presentOperator = (
  operator: Prisma.TvdeOperatorGetPayload<{ select: typeof OPERATOR_IDENTITY }>,
): Row => ({
  operatorId: operator.id,
  operatorReference: operator.operatorReference,
  operatorName: operator.tradingName ?? operator.legalCompanyName,
  operatorStatus: operator.status,
});

/** The platform-wide overview (§3.4): one row per Operator. */
const operators = async (query: OperatorListQuery): Promise<Page<'operators'>> => {
  const where: Prisma.TvdeOperatorWhereInput = query.search
    ? {
        OR: [
          { operatorReference: query.search },
          { tradingName: { contains: query.search, mode: 'insensitive' } },
          { legalCompanyName: { contains: query.search, mode: 'insensitive' } },
        ],
      }
    : {};
  const [rows, total] = await Promise.all([
    prisma.tvdeOperator.findMany({
      where,
      select: OPERATOR_IDENTITY,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      ...paging(query),
    }),
    prisma.tvdeOperator.count({ where }),
  ]);
  const operatorId = { in: rows.map((row) => row.id) };
  const [revenue, payable, open] = await Promise.all([
    prisma.operatorRevenue.groupBy({
      by: ['operatorId'],
      where: { operatorId },
      _sum: { operatorRevenue: true, platformCommission: true, adjustments: true },
      _count: true,
    }),
    prisma.operatorPayableTransaction.groupBy({
      by: ['operatorId', 'direction'],
      where: { operatorId },
      _sum: { amount: true },
    }),
    prisma.operatorSettlement.groupBy({
      by: ['operatorId'],
      where: { operatorId, allocations: { some: { status: 'ACTIVE' } } },
      _sum: { settlementAmount: true },
    }),
  ]);
  return {
    operators: rows.map((operator) => {
      const sums = revenue.find((row) => row.operatorId === operator.id);
      const side = (direction: string): Prisma.Decimal =>
        payable.find((row) => row.operatorId === operator.id && row.direction === direction)?._sum
          .amount ?? ZERO;
      return {
        ...presentOperator(operator),
        revenueCount: sums?._count ?? 0,
        totalOperatorRevenue: toFixedMoney(sums?._sum.operatorRevenue),
        totalPlatformCommission: toFixedMoney(sums?._sum.platformCommission),
        adjustments: toFixedMoney(sums?._sum.adjustments),
        reservedForSettlement: toFixedMoney(
          open.find((row) => row.operatorId === operator.id)?._sum.settlementAmount,
        ),
        outstandingBalance: toFixedMoney(side('CREDIT').minus(side('DEBIT'))),
        currency: OPERATOR_FINANCE_CURRENCY,
      };
    }),
    meta: buildPaginationMeta(total, query.page, query.limit),
  };
};

const RECENT = 50;

const operatorOverview = async (operatorId: string): Promise<Row> => {
  const operator = await prisma.tvdeOperator.findUnique({
    where: { id: operatorId },
    select: OPERATOR_IDENTITY,
  });
  if (!operator) throw OperatorFinanceErrors.operatorNotFound();
  const recent = { orderBy: { createdAt: 'desc' }, take: RECENT } as const;
  const [
    balances,
    account,
    configuration,
    agreements,
    destinations,
    holds,
    adjustments,
    settlements,
    issues,
    findings,
  ] = await Promise.all([
    summary(operatorId),
    statement(operatorId, {}),
    OperatorConfigurationService.resolve(prisma, operatorId),
    prisma.operatorCommercialAgreement.findMany({
      where: { operatorId, agreementStatus: { in: ['PENDING_APPROVAL', 'ACTIVE', 'SUSPENDED'] } },
      orderBy: { effectiveFrom: 'desc' },
    }),
    prisma.operatorSettlementDestination.findMany({ where: { operatorId }, ...recent }),
    prisma.operatorFinancialHold.findMany({ where: { operatorId }, ...recent }),
    prisma.operatorSettlementAdjustment.findMany({ where: { operatorId }, ...recent }),
    prisma.operatorSettlement.findMany({ where: { operatorId }, ...recent }),
    prisma.operatorRevenueIssue.findMany({
      where: { operatorId, status: 'OPEN' },
      orderBy: { lastSeenAt: 'desc' },
      take: RECENT,
    }),
    prisma.operatorFinanceReconciliationRecord.findMany({
      where: { operatorId, status: { not: 'RESOLVED' } },
      orderBy: { lastSeenAt: 'desc' },
      take: RECENT,
    }),
  ]);
  return {
    operator: presentOperator(operator),
    summary: balances,
    statement: account,
    settlementConfiguration: configuration && presentConfiguration(configuration),
    agreements,
    destinations: destinations.map(presentDestination),
    holds,
    adjustments,
    settlements: settlements.map(presentSettlement),
    revenueIssues: issues,
    reconciliationFindings: findings,
  };
};

export const OperatorFinanceQueryService = {
  listRevenue,
  revenueDetail,
  adminRevenueDetail,
  listAdjustments,
  listSettlements,
  settlementDetail,
  adminSettlementDetail,
  summary,
  report,
  dailyReport,
  operators,
  operatorOverview,
};
