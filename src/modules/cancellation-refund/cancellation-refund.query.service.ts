import type {
  CancellationAdjustmentInstruction,
  CancellationFee,
  Prisma,
  Refund,
  RefundDispute,
  RefundHistory,
  RideCancellation,
  RideNoShow,
} from '@prisma/client';
import prisma from '../../config/db';
import { buildPaginationMeta } from '../../types/api.types';
import type { TMeta } from '../../utils/sendResponse';
import { toFixedMoney } from '../../utils/money';
import { CancellationRefundErrors } from './cancellation-refund.errors';
import { refundNoticeState } from './cancellation-refund.notification';
import type {
  AdminRefundListQuery,
  CancellationListQuery,
  CancellationSummaryQuery,
  DisputeListQuery,
  NoShowListQuery,
  OperatorCancellationQuery,
  RefundListQuery,
} from './cancellation-refund.validation';
import { CancellationRecorder, type CancellationPreview } from './cancellation.recorder';
import { RefundEligibilityService, type RefundEligibility } from './eligibility.service';
import { CancellationReasonService } from './reason.service';

/**
 * §25.1. Each audience has its own view, built field by field: a new column is private until someone
 * adds it here. Only administrators see notes, provider references and review details.
 */

type Paged<T> = { items: T[]; meta: TMeta };

const period = (from?: Date, to?: Date): Prisma.DateTimeFilter | undefined =>
  from || to ? { ...(from && { gte: from }), ...(to && { lte: to }) } : undefined;

const pageOf = ({ page, limit }: { page: number; limit: number }) => ({
  skip: (page - 1) * limit,
  take: limit,
});

const reasonOf = (cancellation: RideCancellation): string =>
  cancellation.correctedReason ?? cancellation.cancellationReason;

// ------------------------------------------------------------------------------ people of a Ride

const noShowView = (noShow: RideNoShow | null) =>
  noShow && {
    id: noShow.id,
    noShowType: noShow.noShowType,
    status: noShow.status,
    waitingStartedAt: noShow.waitingStartedAt,
    waitingEndedAt: noShow.waitingEndedAt,
    reviewedAt: noShow.reviewedAt,
  };

const participantView = (cancellation: RideCancellation, userId: string) => ({
  id: cancellation.id,
  rideId: cancellation.rideId,
  status: cancellation.status,
  cancellationSource: cancellation.cancellationSource,
  cancellationReason: CancellationReasonService.publicReason(reasonOf(cancellation)),
  // What someone wrote is shown back to that person only.
  cancellationDescription:
    cancellation.initiatedByUserId === userId ? cancellation.cancellationDescription : null,
  rideStatusAtCancellation: cancellation.rideStatusAtCancellation,
  requestedAt: cancellation.requestedAt,
  cancelledAt: cancellation.cancelledAt,
});

const disputeView = (dispute: RefundDispute) => ({
  id: dispute.id,
  rideId: dispute.rideId,
  cancellationId: dispute.cancellationId,
  refundId: dispute.refundId,
  disputeReason: dispute.disputeReason,
  description: dispute.description,
  status: dispute.status,
  reviewDecision: dispute.reviewDecision,
  resolvedAt: dispute.resolvedAt,
  createdAt: dispute.createdAt,
});

const ownDisputes = async (where: Prisma.RefundDisputeWhereInput) =>
  (await prisma.refundDispute.findMany({ where, orderBy: { createdAt: 'desc' } })).map(disputeView);

const customerFee = (fee: CancellationFee | null) =>
  fee?.feePayer === 'CUSTOMER'
    ? {
        amount: toFixedMoney(fee.feeAmount),
        adjustedAmount: toFixedMoney(fee.adjustedAmount),
        currency: fee.currency,
        status: fee.collectionStatus,
      }
    : null;

/** The Customer's view: the cancellation, or what cancelling now would mean. */
const forCustomer = async (
  userId: string,
  rideId: string,
): Promise<{
  cancellation: object | null;
  preview: CancellationPreview | null;
  refund: RefundEligibility | null;
}> => {
  const ride = await prisma.ride.findFirst({
    where: { id: rideId, isDeleted: false, customerProfile: { userId } },
  });
  if (!ride) throw CancellationRefundErrors.rideNotFound();
  const cancellation = await CancellationRecorder.current(rideId);
  if (!cancellation) {
    const open = !['IN_PROGRESS', 'EMERGENCY', 'COMPLETED'].includes(ride.status);
    return {
      cancellation: null,
      preview: open ? await CancellationRecorder.preview({ ride, source: 'CUSTOMER' }) : null,
      refund: null,
    };
  }
  const noShow = await prisma.rideNoShow.findUnique({ where: { cancellationId: cancellation.id } });
  return {
    cancellation: {
      ...participantView(cancellation, userId),
      cancellationFee: customerFee(cancellation.fee),
      refundApplicable: cancellation.refundApplicable,
      noShow: noShowView(noShow),
      disputes: await ownDisputes({ cancellationId: cancellation.id, submittedBy: userId }),
    },
    preview: null,
    refund: await RefundEligibilityService.evaluate(rideId),
  };
};

const compensationView = (instruction: CancellationAdjustmentInstruction) => ({
  reason: instruction.reason,
  amount: toFixedMoney(instruction.amount),
  currency: instruction.currency,
  status: instruction.status,
  deliveredAt: instruction.deliveredAt,
});

/** The Driver's view. A Driver who held the Ride before keeps access to it (§13.2). */
const forDriver = async (userId: string, driverId: string, rideId: string): Promise<object> => {
  const ride = await prisma.ride.findFirst({
    where: {
      id: rideId,
      isDeleted: false,
      OR: [
        { driverProfileId: driverId },
        { assignments: { some: { driverProfileId: driverId, status: { not: 'OFFERED' } } } },
      ],
    },
    select: { id: true },
  });
  if (!ride) throw CancellationRefundErrors.rideNotFound();
  const cancellation = await prisma.rideCancellation.findFirst({
    where: { rideId, status: { not: 'REJECTED' } },
    include: { adjustments: { where: { target: 'DRIVER_EARNING', beneficiaryId: driverId } } },
  });
  if (!cancellation) throw CancellationRefundErrors.cancellationNotFound();
  const noShows = await prisma.rideNoShow.findMany({
    where: { rideId, OR: [{ reportedBy: userId }, { reportedAgainst: driverId }] },
  });
  return {
    ...participantView(cancellation, userId),
    noShows: noShows.map(noShowView),
    earningAdjustments: cancellation.adjustments.map(compensationView),
    disputes: await ownDisputes({ cancellationId: cancellation.id, submittedBy: userId }),
  };
};

// ------------------------------------------------------------------------------ Operator and Fleet

const operatorWhere = (
  operatorId: string,
  { from, to, source, driverId }: Partial<OperatorCancellationQuery>,
): Prisma.RideCancellationWhereInput => ({
  status: 'COMPLETED',
  cancellationSource: source,
  cancelledAt: period(from, to),
  ride: { operatorId, ...(driverId && { driverProfileId: driverId }) },
});

/** Cancellations of the Operator's own Rides, without the Customer. */
const forOperator = async (
  operatorId: string,
  query: OperatorCancellationQuery,
): Promise<Paged<object>> => {
  const where = operatorWhere(operatorId, query);
  const [total, rows] = await prisma.$transaction([
    prisma.rideCancellation.count({ where }),
    prisma.rideCancellation.findMany({
      where,
      include: {
        ride: { select: { rideReference: true, driverProfileId: true } },
        adjustments: { where: { target: 'OPERATOR_REVENUE', beneficiaryId: operatorId } },
      },
      orderBy: { cancelledAt: 'desc' },
      ...pageOf(query),
    }),
  ]);
  return {
    items: rows.map((row) => ({
      id: row.id,
      rideId: row.rideId,
      rideReference: row.ride.rideReference,
      driverId: row.ride.driverProfileId,
      cancellationSource: row.cancellationSource,
      cancellationReason: CancellationReasonService.publicReason(reasonOf(row)),
      rideStatusAtCancellation: row.rideStatusAtCancellation,
      cancelledAt: row.cancelledAt,
      revenueAdjustments: row.adjustments.map(compensationView),
    })),
    meta: buildPaginationMeta(total, query.page, query.limit),
  };
};

/** Totals for the Operator and per Driver. */
const summaryForOperator = async (operatorId: string, query: CancellationSummaryQuery) => {
  const rows = await prisma.rideCancellation.findMany({
    where: operatorWhere(operatorId, query),
    select: {
      cancellationSource: true,
      ride: {
        select: {
          driverProfileId: true,
          noShows: { where: { status: { not: 'REJECTED' } }, select: { noShowType: true } },
        },
      },
    },
  });
  const bySource: Record<string, number> = { CUSTOMER: 0, DRIVER: 0, ADMIN: 0, SYSTEM: 0 };
  const drivers = new Map<string, Record<string, number>>();
  for (const { cancellationSource, ride } of rows) {
    bySource[cancellationSource] += 1;
    if (!ride.driverProfileId) continue;
    const entry = drivers.get(ride.driverProfileId) ?? {
      total: 0,
      byDriver: 0,
      customerNoShows: 0,
      driverNoShows: 0,
    };
    entry.total += 1;
    if (cancellationSource === 'DRIVER') entry.byDriver += 1;
    for (const { noShowType } of ride.noShows) {
      entry[noShowType === 'DRIVER_NO_SHOW' ? 'driverNoShows' : 'customerNoShows'] += 1;
    }
    drivers.set(ride.driverProfileId, entry);
  }
  return {
    total: rows.length,
    bySource,
    drivers: [...drivers].map(([driverId, counts]) => ({ driverId, ...counts })),
  };
};

/** The Ride of an Operator dispute. */
const assertOperatorRide = async (operatorId: string, rideId: string): Promise<void> => {
  const count = await prisma.ride.count({ where: { id: rideId, operatorId, isDeleted: false } });
  if (count === 0) throw CancellationRefundErrors.rideNotFound();
};

const assertDriverRide = async (driverId: string, rideId: string): Promise<void> => {
  const count = await prisma.ride.count({
    where: {
      id: rideId,
      OR: [
        { driverProfileId: driverId },
        { assignments: { some: { driverProfileId: driverId, status: { not: 'OFFERED' } } } },
      ],
    },
  });
  if (count === 0) throw CancellationRefundErrors.rideNotFound();
};

const assertCustomerRide = async (userId: string, rideId: string): Promise<void> => {
  const count = await prisma.ride.count({
    where: { id: rideId, isDeleted: false, customerProfile: { userId } },
  });
  if (count === 0) throw CancellationRefundErrors.rideNotFound();
};

// -------------------------------------------------------------------------------- Customer refunds

const REFUND_STEP: Record<string, string> = {
  REQUESTED: 'REQUESTED',
  APPROVED: 'APPROVED',
  REJECTED: 'REJECTED',
  SUBMITTED: 'PROCESSING',
  SUCCEEDED: 'SUCCEEDED',
  FAILED: 'FAILED',
  REQUIRES_REVIEW: 'UNDER_REVIEW',
  CANCELLED: 'CANCELLED',
};

const customerRefundView = (refund: Refund) => ({
  id: refund.id,
  refundReference: refund.refundReference,
  rideId: refund.rideId,
  refundAmount: toFixedMoney(refund.refundAmount),
  currency: refund.currency,
  refundMethod: refund.refundMethod,
  refundReason: refund.refundReason,
  refundStatus: refund.refundStatus,
  /** One word for the app: it also tells apart waiting for approval and refused. */
  state: refundNoticeState(refund),
  requestedAt: refund.requestedAt,
  processedAt: refund.processedAt,
});

const refundsOfCustomer = async (
  customerId: string,
  query: RefundListQuery,
): Promise<Paged<object>> => {
  const where: Prisma.RefundWhereInput = {
    customerId,
    refundStatus: query.status,
    requestedAt: period(query.from, query.to),
  };
  const [total, refunds] = await prisma.$transaction([
    prisma.refund.count({ where }),
    prisma.refund.findMany({ where, orderBy: { requestedAt: 'desc' }, ...pageOf(query) }),
  ]);
  return {
    items: refunds.map(customerRefundView),
    meta: buildPaginationMeta(total, query.page, query.limit),
  };
};

const timelineOf = (history: RefundHistory[]) =>
  history
    .filter((entry) => REFUND_STEP[entry.action])
    .map((entry) => ({ step: REFUND_STEP[entry.action], at: entry.createdAt }));

const refundOfCustomer = async (
  { userId, customerId }: { userId: string; customerId: string },
  refundId: string,
): Promise<object> => {
  const refund = await prisma.refund.findFirst({
    where: { id: refundId, customerId },
    include: { history: { orderBy: { createdAt: 'asc' } } },
  });
  if (!refund) throw CancellationRefundErrors.refundNotFound();
  return {
    ...customerRefundView(refund),
    description: refund.initiatedBy === userId ? refund.description : null,
    timeline: timelineOf(refund.history),
    disputes: await ownDisputes({ refundId, submittedBy: userId }),
  };
};

// ---------------------------------------------------------------------------------- administrators

const rideSummary = {
  select: {
    id: true,
    rideReference: true,
    status: true,
    customerId: true,
    driverProfileId: true,
    operatorId: true,
  },
} as const;

const cancellations = async (query: CancellationListQuery): Promise<Paged<object>> => {
  const { from, to, source, status, feeStatus, reason, rideId, driverId, operatorId } = query;
  const where: Prisma.RideCancellationWhereInput = {
    cancellationSource: source,
    status,
    feeStatus,
    rideId,
    createdAt: period(from, to),
    ...(reason && { OR: [{ cancellationReason: reason }, { correctedReason: reason }] }),
    ...((driverId || operatorId) && { ride: { driverProfileId: driverId, operatorId } }),
  };
  const [total, items] = await prisma.$transaction([
    prisma.rideCancellation.count({ where }),
    prisma.rideCancellation.findMany({
      where,
      include: { ride: rideSummary, fee: true },
      omit: { policySnapshot: true },
      orderBy: { createdAt: 'desc' },
      ...pageOf(query),
    }),
  ]);
  return { items, meta: buildPaginationMeta(total, query.page, query.limit) };
};

const cancellation = async (cancellationId: string) => {
  const found = await prisma.rideCancellation.findUnique({
    where: { id: cancellationId },
    include: {
      ride: rideSummary,
      fee: true,
      noShow: true,
      adjustments: true,
      disputes: true,
      history: { orderBy: { createdAt: 'asc' } },
    },
  });
  if (!found) throw CancellationRefundErrors.cancellationNotFound();
  const refunds = await prisma.refund.findMany({
    where: { rideId: found.rideId },
    orderBy: { createdAt: 'desc' },
  });
  return {
    ...found,
    refunds,
    refundEligibility: await RefundEligibilityService.evaluate(found.rideId, false),
  };
};

const refunds = async (query: AdminRefundListQuery): Promise<Paged<object>> => {
  const { from, to, status, page, limit, ...filters } = query;
  const where: Prisma.RefundWhereInput = {
    ...filters,
    refundStatus: status,
    requestedAt: period(from, to),
  };
  const [total, items] = await prisma.$transaction([
    prisma.refund.count({ where }),
    prisma.refund.findMany({ where, orderBy: { requestedAt: 'desc' }, ...pageOf(query) }),
  ]);
  return { items, meta: buildPaginationMeta(total, page, limit) };
};

const refund = async (refundId: string) => {
  const found = await prisma.refund.findUnique({
    where: { id: refundId },
    include: {
      ride: rideSummary,
      attempts: { orderBy: { attemptNumber: 'asc' } },
      history: { orderBy: { createdAt: 'asc' } },
      disputes: true,
    },
  });
  if (!found) throw CancellationRefundErrors.refundNotFound();
  const approval = found.approvalRequestId
    ? await prisma.makerCheckerRequest.findUnique({
        where: { id: found.approvalRequestId },
        select: { id: true, status: true, payloadHash: true, expiresAt: true },
      })
    : null;
  return { ...found, approval };
};

const noShows = async (query: NoShowListQuery): Promise<Paged<object>> => {
  const { from, to, noShowType, status, rideId } = query;
  const where: Prisma.RideNoShowWhereInput = {
    noShowType,
    status,
    rideId,
    createdAt: period(from, to),
  };
  const [total, items] = await prisma.$transaction([
    prisma.rideNoShow.count({ where }),
    prisma.rideNoShow.findMany({
      where,
      include: { ride: rideSummary },
      orderBy: { createdAt: 'desc' },
      ...pageOf(query),
    }),
  ]);
  return { items, meta: buildPaginationMeta(total, query.page, query.limit) };
};

const disputes = async (query: DisputeListQuery): Promise<Paged<object>> => {
  const { from, to, status, disputeReason, rideId } = query;
  const where: Prisma.RefundDisputeWhereInput = {
    status,
    disputeReason,
    rideId,
    createdAt: period(from, to),
  };
  const [total, items] = await prisma.$transaction([
    prisma.refundDispute.count({ where }),
    prisma.refundDispute.findMany({ where, orderBy: { createdAt: 'desc' }, ...pageOf(query) }),
  ]);
  return { items, meta: buildPaginationMeta(total, query.page, query.limit) };
};

export const CancellationRefundQueryService = {
  forCustomer,
  forDriver,
  forOperator,
  summaryForOperator,
  assertOperatorRide,
  assertDriverRide,
  assertCustomerRide,
  refundsOfCustomer,
  refundOfCustomer,
  customerRefundView,
  noShowView,
  disputeView,
  cancellations,
  cancellation,
  refunds,
  refund,
  noShows,
  disputes,
};
