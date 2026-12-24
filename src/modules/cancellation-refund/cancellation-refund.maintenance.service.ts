import { Prisma } from '@prisma/client';
import prisma from '../../config/db';
import { config } from '../../config';
import { MAINTENANCE_LOCK } from './cancellation-refund.constant';
import { announceRefundNow } from './cancellation-refund.notification';
import { CancellationRecorder } from './cancellation.recorder';
import { DisputeService } from './dispute.service';
import { AdjustmentInstructionService } from './instruction.service';
import { NoShowService } from './no-show.service';
import { RefundApprovalService } from './refund.approval';
import { RefundService } from './refund.service';
import { EndedRideSettlementService } from './settlement.service';

/**
 * §26. Repairs what a stopped process or a lost event left behind. Every step reads the owning
 * module's record before it repeats anything. Expired searches, dispatch cleanup and expired
 * authorizations stay with the jobs of Parts 13, 14 and 17.
 */

export interface CancellationRefundMaintenanceResult {
  ridesSettled: number;
  requestsClosed: number;
  approvalsRequested: number;
  refundsExecuted: number;
  refundsReconciled: number;
  feesReconciled: number;
  instructionsDelivered: number;
  waitingPeriodsRecorded: number;
  driverNoShowsDetected: number;
  disputesEscalated: number;
  noticesSent: number;
}

const { batchSize, lookbackDays, stuckMinutes } = config.cancellationRefund;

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
        '[cancellation-refund] maintenance item failed',
        err instanceof Error ? err.message : 'unknown',
      );
    }
  }
  return done;
};

const minutesAgo = (minutes: number): Date => new Date(Date.now() - minutes * 60_000);

/** Customer requests that found no approver, or whose approval request expired. */
const requestMissingApprovals = async (): Promise<number> => {
  const refunds = await prisma.refund.findMany({
    where: {
      refundStatus: 'PENDING',
      approvalStatus: 'AWAITING_APPROVAL',
      approvalRequestId: null,
      updatedAt: { lt: minutesAgo(1) },
    },
    distinct: ['requestReference'],
    orderBy: { createdAt: 'asc' },
    take: batchSize,
    select: { requestReference: true },
  });
  return countDone(refunds, ({ requestReference }) =>
    RefundApprovalService.submitForCustomer(requestReference),
  );
};

/** Approved, but never handed to Part 17 or Part 18. */
const executeApproved = async (): Promise<number> => {
  const refunds = await prisma.refund.findMany({
    where: {
      refundStatus: 'PENDING',
      approvalStatus: { in: ['APPROVED', 'NOT_REQUIRED'] },
      updatedAt: { lt: minutesAgo(1) },
    },
    orderBy: { updatedAt: 'asc' },
    take: batchSize,
    select: { id: true },
  });
  return countDone(
    refunds,
    async ({ id }) => (await RefundService.execute(id)).refundStatus !== 'PENDING',
  );
};

/** Part 17 asks the provider; a result it already has is only copied. Never sent a second time. */
const reconcileOpen = async (): Promise<number> => {
  const refunds = await prisma.refund.findMany({
    where: {
      refundStatus: { in: ['PROCESSING', 'REQUIRES_REVIEW'] },
      updatedAt: { lt: minutesAgo(1) },
    },
    orderBy: { updatedAt: 'asc' },
    take: batchSize,
  });
  return countDone(refunds, async (refund) => {
    let current = await RefundService.synchronise(refund.id);
    if (current.refundStatus === 'PROCESSING' && refund.updatedAt < minutesAgo(stuckMinutes)) {
      current = await RefundService.markUncertain(refund.id);
    }
    return current.refundStatus !== refund.refundStatus;
  });
};

const reconcileFees = async (): Promise<number> => {
  const fees = await prisma.cancellationFee.findMany({
    where: { collectionStatus: 'PENDING', createdAt: { lt: minutesAgo(1) } },
    orderBy: { updatedAt: 'asc' },
    take: batchSize,
    select: { id: true, rideId: true },
  });
  return countDone(fees, async ({ id, rideId }) => {
    await EndedRideSettlementService.finalizeFee(rideId);
    const fee = await prisma.cancellationFee.findUniqueOrThrow({ where: { id } });
    return fee.collectionStatus !== 'PENDING';
  });
};

const deliverInstructions = async (): Promise<number> => {
  const instructions = await prisma.cancellationAdjustmentInstruction.findMany({
    where: { status: 'PENDING' },
    orderBy: [{ attempts: 'asc' }, { createdAt: 'asc' }],
    take: batchSize,
    select: { id: true },
  });
  return countDone(instructions, ({ id }) => AdjustmentInstructionService.deliver(id));
};

/** Arrivals whose event was lost (§16.2). */
const recordWaitingPeriods = async (): Promise<number> => {
  const rides = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT r."id" FROM "rides" r
     WHERE r."status" = 'DRIVER_ARRIVED' AND r."arrivedAt" IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM "cancellation_history" h
                        WHERE h."rideId" = r."id" AND h."action" = 'WAITING_PERIOD_STARTED'
                          AND h."createdAt" >= r."arrivedAt")
     ORDER BY r."arrivedAt" LIMIT ${batchSize}`);
  return countDone(rides, ({ id }) => NoShowService.recordWaitingStarted(id));
};

const detectDriverNoShows = async (): Promise<number> => {
  if (!config.cancellationRefund.driverNoShowDetectionEnabled) return 0;
  const policies = await prisma.cancellationPolicy.aggregate({
    where: { scenario: 'DRIVER_NO_SHOW', isActive: true, waitingPeriodSeconds: { not: null } },
    _min: { waitingPeriodSeconds: true },
  });
  const shortest = policies._min.waitingPeriodSeconds;
  if (shortest === null) return 0;
  const rides = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT r."id" FROM "rides" r
     WHERE r."status" IN ('DRIVER_ASSIGNED', 'DRIVER_ARRIVING') AND r."driverProfileId" IS NOT NULL
       AND r."assignedAt" < ${new Date(Date.now() - shortest * 1_000)}
       AND NOT EXISTS (SELECT 1 FROM "ride_no_shows" n
                        WHERE n."rideId" = r."id" AND n."noShowType" = 'DRIVER_NO_SHOW'
                          AND n."reportedAgainst" = r."driverProfileId")
     ORDER BY r."assignedAt" LIMIT ${batchSize}`);
  return countDone(rides, ({ id }) =>
    NoShowService.detectDriver(id).catch((err: unknown) => {
      // The policy of this Ride waits longer, or none applies to it.
      if (String((err as { code?: string }).code).startsWith('NO_SHOW_')) return false;
      throw err;
    }),
  );
};

/** Status notices lost because a process stopped right after the change was committed. */
const sendMissedNotices = async (): Promise<number> => {
  const refunds = await prisma.refund.findMany({
    where: {
      updatedAt: {
        lt: minutesAgo(1),
        gte: minutesAgo(lookbackDays * 1_440),
      },
      OR: [
        { notifiedStatus: null, refundStatus: { not: 'PENDING' } },
        { notifiedStatus: null, approvalStatus: 'AWAITING_APPROVAL' },
        ...(['PROCESSING', 'SUCCEEDED', 'FAILED', 'REQUIRES_REVIEW'] as const).map((status) => ({
          refundStatus: status,
          notifiedStatus: { not: status },
        })),
        {
          refundStatus: 'CANCELLED',
          approvalStatus: { not: 'REJECTED' },
          notifiedStatus: { not: 'CANCELLED' },
        },
        { approvalStatus: 'REJECTED', notifiedStatus: { not: 'REJECTED' } },
      ],
    },
    orderBy: { updatedAt: 'asc' },
    take: batchSize,
    select: { id: true },
  });
  return countDone(refunds, ({ id }) => announceRefundNow(id));
};

const run = async (): Promise<CancellationRefundMaintenanceResult | null> =>
  prisma.$transaction(
    async (tx) => {
      const [lease] = await tx.$queryRaw<Array<{ locked: boolean }>>`
        SELECT pg_try_advisory_xact_lock(hashtext(${MAINTENANCE_LOCK})) AS "locked"`;
      if (!lease?.locked) return null;
      return {
        ridesSettled: (await EndedRideSettlementService.settleEndedRides()).length,
        requestsClosed: await CancellationRecorder.closeOvertaken(batchSize),
        approvalsRequested: await requestMissingApprovals(),
        refundsExecuted: await executeApproved(),
        refundsReconciled: await reconcileOpen(),
        feesReconciled: await reconcileFees(),
        instructionsDelivered: await deliverInstructions(),
        waitingPeriodsRecorded: await recordWaitingPeriods(),
        driverNoShowsDetected: await detectDriverNoShows(),
        disputesEscalated: await DisputeService.escalateOverdue(),
        noticesSent: await sendMissedNotices(),
      };
    },
    { timeout: 600_000, maxWait: 5_000 },
  );

export const CancellationRefundMaintenanceService = {
  run,
  requestMissingApprovals,
  executeApproved,
  reconcileOpen,
  reconcileFees,
  deliverInstructions,
  recordWaitingPeriods,
  detectDriverNoShows,
  sendMissedNotices,
};
