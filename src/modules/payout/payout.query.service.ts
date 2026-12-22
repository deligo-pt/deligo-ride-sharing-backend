import type { DriverPayout, Prisma } from '@prisma/client';
import prisma from '../../config/db';
import { buildPaginationMeta } from '../../types/api.types';
import { toFixedMoney } from '../../utils/money';
import type { TMeta } from '../../utils/sendResponse';
import type { FinanceScope } from '../earning/earning.query.service';
import { PayoutErrors } from './payout.errors';
import type { PayoutListQuery } from './payout.validation';

const optionalMoney = (value: Prisma.Decimal | null): string | null =>
  value ? toFixedMoney(value) : null;

export const presentPayout = (payout: DriverPayout): Record<string, unknown> => ({
  id: payout.id,
  payoutReference: payout.payoutReference,
  driverId: payout.driverId,
  operatorId: payout.operatorId,
  requestedAmount: toFixedMoney(payout.requestedAmount),
  approvedAmount: optionalMoney(payout.approvedAmount),
  paidAmount: toFixedMoney(payout.paidAmount),
  currency: payout.currency,
  payoutMethod: payout.payoutMethod,
  payoutDestinationId: payout.payoutDestinationId,
  destination: payout.destinationSnapshot,
  payoutStatus: payout.payoutStatus,
  failureCode: payout.failureCode,
  failureReason: payout.failureReason,
  providerReference: payout.providerReference,
  requestedAt: payout.requestedAt,
  approvedAt: payout.approvedAt,
  processedAt: payout.processedAt,
  completedAt: payout.completedAt,
});

const allocations = {
  orderBy: { createdAt: 'asc' },
  include: { earning: { select: { earningReference: true, rideReference: true } } },
} satisfies Prisma.DriverPayout$allocationsArgs;

type Allocation = Prisma.DriverPayoutAllocationGetPayload<{ include: typeof allocations.include }>;

const presentAllocation = (row: Allocation): Record<string, unknown> => ({
  earningId: row.earningId,
  earningReference: row.earning.earningReference,
  rideReference: row.earning.rideReference,
  amount: toFixedMoney(row.amount),
  status: row.status,
});

const list = async (
  scope: FinanceScope,
  query: PayoutListQuery,
): Promise<{ payouts: Record<string, unknown>[]; meta: TMeta }> => {
  const where: Prisma.DriverPayoutWhereInput = {
    ...(query.driverId && { driverId: query.driverId }),
    ...(query.operatorId && { operatorId: query.operatorId }),
    ...(query.status && { payoutStatus: query.status }),
    ...(query.payoutReference && { payoutReference: query.payoutReference }),
    ...((query.from || query.to) && { requestedAt: { gte: query.from, lte: query.to } }),
    AND: scope,
  };
  const [rows, total] = await Promise.all([
    prisma.driverPayout.findMany({
      where,
      orderBy: [{ requestedAt: 'desc' }, { id: 'desc' }],
      skip: (query.page - 1) * query.limit,
      take: query.limit,
    }),
    prisma.driverPayout.count({ where }),
  ]);
  return {
    payouts: rows.map(presentPayout),
    meta: buildPaginationMeta(total, query.page, query.limit),
  };
};

const detail = async (scope: FinanceScope, payoutId: string): Promise<Record<string, unknown>> => {
  const payout = await prisma.driverPayout.findFirst({
    where: { id: payoutId, AND: scope },
    include: { allocations },
  });
  if (!payout) throw PayoutErrors.notFound();
  return { ...presentPayout(payout), earnings: payout.allocations.map(presentAllocation) };
};

const adminDetail = async (payoutId: string): Promise<Record<string, unknown>> => {
  const payout = await prisma.driverPayout.findUnique({
    where: { id: payoutId },
    include: {
      allocations,
      history: { orderBy: { createdAt: 'asc' } },
      attempts: { orderBy: { attemptNumber: 'asc' } },
    },
  });
  if (!payout) throw PayoutErrors.notFound();
  return {
    ...presentPayout(payout),
    provider: payout.provider,
    reviewReason: payout.reviewReason,
    operatorReviewRequired: payout.operatorReviewRequired,
    operatorReviewedById: payout.operatorReviewedById,
    operatorReviewedAt: payout.operatorReviewedAt,
    approvedById: payout.approvedById,
    earnings: payout.allocations.map(presentAllocation),
    attempts: payout.attempts,
    history: payout.history,
  };
};

export const PayoutQueryService = { list, detail, adminDetail };
