import type {
  CancellationFee,
  CancellationFeeStatus,
  CancellationPolicy,
  CancellationPolicyScenario,
  CancellationSource,
  Prisma,
  Ride,
  RideCancellation,
} from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { config } from '../../config';
import { ZERO, toFixedMoney } from '../../utils/money';
import { SYSTEM_ACTOR, type FinanceActor } from '../earning/earning.state';
import {
  CANCELLATION_CURRENCY,
  ENDED_WITHOUT_TRIP,
  OTHER_REASON,
  PERMISSION,
  type SystemReason,
} from './cancellation-refund.constant';
import { CancellationRefundErrors } from './cancellation-refund.errors';
import { notifyAdmins, notifyUsers } from './cancellation-refund.notification';
import {
  publishCancellationRecorded,
  recordCancellationHistory,
} from './cancellation-refund.state';
import { calculateCancellationFee } from './fee.calculator';
import { CancellationPolicyService } from './policy.service';

/**
 * §14. Part 13 ends the Ride and calls this in the same transaction, so a cancelled Ride and its
 * business record never disagree. Nothing here changes the Ride itself.
 */

export interface CancellationRequest {
  ride: Ride;
  source: CancellationSource;
  scenario?: CancellationPolicyScenario;
  actor: FinanceActor;
  reasonCode: string;
  description?: string | null;
  internalNote?: string | null;
  at?: Date;
}

export interface RecordInput extends CancellationRequest {
  /** The pending cancellation an administrator has just approved. */
  approved?: { cancellationId: string; authorizedBy: string };
  /** The Maker-Checker request behind an exceptional termination (ADR-015). */
  approvalReference?: string | null;
  /** The Ride status the transition started from. */
  previousStatus: Ride['status'];
  correlationId?: string | null;
}

export interface RecordedCancellation {
  cancellation: RideCancellation;
  fee: CancellationFee | null;
}

const contextOf = (request: CancellationRequest, at: Date) => ({
  source: request.source,
  scenario: request.scenario ?? ('CANCELLATION' as const),
  ride: request.ride,
  at,
});

const LIVE: Prisma.RideCancellationWhereInput = { status: { not: 'REJECTED' } };

/** The cancellation that counts for a Ride: the recorded one, or the one waiting for review. */
const current = (
  rideId: string,
  db: TransactionClient = prisma,
): Promise<(RideCancellation & { fee: CancellationFee | null }) | null> =>
  db.rideCancellation.findFirst({ where: { rideId, ...LIVE }, include: { fee: true } });

/**
 * Applies the policy before Part 13 is asked. Returns the pending record when an administrator has
 * to agree first, and null when the Ride may be cancelled now.
 */
const authorize = async (request: CancellationRequest): Promise<RideCancellation | null> => {
  let created = false;
  const waiting = await prisma.$transaction(async (tx) => {
    const at = request.at ?? new Date();
    const policy = await CancellationPolicyService.resolve(tx, contextOf(request, at));
    if (policy && !policy.cancellationAllowed) throw CancellationRefundErrors.notAllowedByPolicy();
    if (!policy?.requiresApproval) return null;

    await tx.$queryRaw`SELECT 1 FROM "rides" WHERE "id" = ${request.ride.id} FOR UPDATE`;
    const existing = await current(request.ride.id, tx);
    if (existing) return existing.status === 'PENDING_APPROVAL' ? existing : null;
    const pending = await tx.rideCancellation.create({
      data: {
        ...personFields(request, at),
        status: 'PENDING_APPROVAL',
        rideStatusAtCancellation: request.ride.status,
        cancellationPolicyId: policy.id,
        policyVersion: policy.version,
        policySnapshot: CancellationPolicyService.snapshot(policy),
        refundApplicable: policy.refundApplicable,
      },
    });
    await recordCancellationHistory(tx, {
      rideId: request.ride.id,
      cancellationId: pending.id,
      action: 'CANCELLATION_REQUESTED',
      newStatus: 'PENDING_APPROVAL',
      actor: request.actor,
      reason: request.reasonCode,
      metadata: { policyId: policy.id, policyVersion: policy.version },
    });
    created = true;
    return pending;
  });
  if (waiting && created) announceRequest(waiting);
  return waiting;
};

/** §24. Once per request: a repeat finds the pending record. */
const announceRequest = ({ id, rideId, initiatedByUserId }: RideCancellation): void => {
  const title = 'Cancellation request received';
  const data = { rideId, cancellationId: id };
  const text = 'Your request to cancel the ride is being reviewed. The ride goes on until then.';
  notifyUsers([initiatedByUserId], title, text, data);
  notifyAdmins(PERMISSION.CANCELLATION_REVIEW, title, 'A cancellation waits for a decision.', data);
};

export interface CancellationPreview {
  allowed: boolean;
  requiresApproval: boolean;
  cancellationFee: string;
  currency: string;
  refundApplicable: boolean;
}

/** §13.4: what cancelling now would mean. It records and changes nothing. */
const preview = async (
  request: Pick<CancellationRequest, 'ride' | 'source'>,
): Promise<CancellationPreview> => {
  const at = new Date();
  const policy = await CancellationPolicyService.resolve(prisma, {
    ...request,
    scenario: 'CANCELLATION',
    at,
  });
  const fee = policy ? draftFee(policy, request.ride, null, at) : null;
  return {
    allowed: policy?.cancellationAllowed ?? true,
    requiresApproval: policy?.requiresApproval ?? false,
    cancellationFee: toFixedMoney(policy?.feePayer === 'CUSTOMER' && fee ? fee.amount : ZERO),
    currency: CANCELLATION_CURRENCY,
    refundApplicable: policy?.refundApplicable ?? true,
  };
};

/** Closes requests whose Ride went on: a trip that started can no longer be cancelled this way. */
const closeOvertaken = async (limit: number, rideId?: string): Promise<number> => {
  const overtaken = await prisma.rideCancellation.findMany({
    where: {
      rideId,
      status: 'PENDING_APPROVAL',
      ride: { status: { in: ['IN_PROGRESS', 'COMPLETED', ...ENDED_WITHOUT_TRIP] } },
    },
    take: limit,
  });
  for (const pending of overtaken) await prisma.$transaction((tx) => supersede(tx, pending));
  return overtaken.length;
};

const personFields = (request: CancellationRequest, at: Date) => ({
  rideId: request.ride.id,
  initiatedByUserId: request.actor.userId,
  initiatedByRole: request.actor.role,
  cancellationSource: request.source,
  cancellationReason: request.reasonCode,
  cancellationDescription: request.description ?? null,
  internalNote: request.internalNote ?? null,
  requestedAt: at,
});

interface FeeDraft {
  amount: Prisma.Decimal;
  status: CancellationFeeStatus;
  breakdown: Prisma.InputJsonObject;
}

const draftFee = (
  policy: CancellationPolicy,
  ride: Ride,
  fare: { id: string; finalPayableAmount: Prisma.Decimal } | null,
  at: Date,
): FeeDraft => {
  if (!config.cancellationRefund.feesEnabled) {
    return { amount: ZERO, status: 'NOT_APPLICABLE', breakdown: { feesEnabled: false } };
  }
  const result = calculateCancellationFee({ policy, ride, fare, at });
  if (result.missingInput) {
    return { amount: ZERO, status: 'REQUIRES_REVIEW', breakdown: result.breakdown };
  }
  if (result.amount.isZero()) {
    return { amount: ZERO, status: 'NOT_APPLICABLE', breakdown: result.breakdown };
  }
  // Only a Customer's fee can be taken from the payment. A Driver is never charged automatically.
  const status = policy.feePayer === 'CUSTOMER' ? 'PENDING' : 'REQUIRES_REVIEW';
  return { amount: result.amount, status, breakdown: result.breakdown };
};

const allocationSnapshot = (
  policy: CancellationPolicy,
  amount: Prisma.Decimal,
): Prisma.InputJsonObject => ({
  chargedTo: policy.feePayer,
  amount: toFixedMoney(amount),
  decided: policy.allocation !== null,
  percentages: policy.allocation ?? {},
});

/** Closes a request that was overtaken by another cancellation of the same Ride. */
const supersede = async (tx: TransactionClient, pending: RideCancellation): Promise<void> => {
  await tx.rideCancellation.update({ where: { id: pending.id }, data: { status: 'REJECTED' } });
  await recordCancellationHistory(tx, {
    rideId: pending.rideId,
    cancellationId: pending.id,
    action: 'CANCELLATION_SUPERSEDED',
    previousStatus: 'PENDING_APPROVAL',
    newStatus: 'REJECTED',
    actor: SYSTEM_ACTOR,
  });
};

/** One record and at most one fee per Ride, however often it is called. */
const recordInTx = async (
  tx: TransactionClient,
  input: RecordInput,
): Promise<RecordedCancellation> => {
  const { ride, approved } = input;
  const existing = await current(ride.id, tx);
  if (existing?.status === 'COMPLETED') {
    return { cancellation: existing, fee: existing.fee };
  }
  if (existing && existing.id !== approved?.cancellationId) await supersede(tx, existing);

  const at = input.at ?? new Date();
  // An approved request keeps the policy and the moment it was made under: waiting for the
  // administrator costs nothing.
  const judgedAt = approved && existing ? existing.requestedAt : at;
  const policy =
    approved && existing?.cancellationPolicyId
      ? await tx.cancellationPolicy.findUnique({ where: { id: existing.cancellationPolicyId } })
      : await CancellationPolicyService.resolve(tx, {
          ...contextOf(input, at),
          ride: { ...ride, status: input.previousStatus },
        });
  const fare = await tx.rideFare.findUnique({
    where: { rideId: ride.id },
    select: { id: true, finalPayableAmount: true },
  });
  const transition = await tx.rideStatusHistory.findFirst({
    where: { rideId: ride.id },
    orderBy: { createdAt: 'desc' },
    select: { id: true },
  });
  const fee = policy ? draftFee(policy, ride, fare, judgedAt) : null;
  const outcome = {
    status: 'COMPLETED' as const,
    rideStatusAtCancellation: input.previousStatus,
    rideTransitionId: transition?.id ?? null,
    approvalReference: input.approvalReference ?? null,
    authorizedByUserId: approved?.authorizedBy ?? null,
    cancellationPolicyId: policy?.id ?? null,
    policyVersion: policy?.version ?? null,
    policySnapshot: policy ? CancellationPolicyService.snapshot(policy) : undefined,
    refundApplicable: policy?.refundApplicable ?? true,
    cancellationFee: fee?.amount ?? ZERO,
    feeCurrency: CANCELLATION_CURRENCY,
    feeStatus: fee?.status ?? ('NOT_APPLICABLE' as const),
    authorizedAt: at,
    cancelledAt: at,
  };
  const cancellation = approved
    ? await tx.rideCancellation.update({ where: { id: approved.cancellationId }, data: outcome })
    : await tx.rideCancellation.create({ data: { ...personFields(input, at), ...outcome } });

  const recordedFee =
    policy && fee && fee.status !== 'NOT_APPLICABLE'
      ? await tx.cancellationFee.create({
          data: {
            rideId: ride.id,
            cancellationId: cancellation.id,
            policyId: policy.id,
            policyVersion: policy.version,
            feeAmount: fee.amount,
            adjustedAmount: fee.amount,
            currency: CANCELLATION_CURRENCY,
            feePayer: policy.feePayer,
            calculationType: policy.feeCalculationType,
            calculationBreakdown: fee.breakdown,
            allocationSnapshot: allocationSnapshot(policy, fee.amount),
            collectionStatus: fee.status,
            idempotencyKey: `cancellation-fee:${ride.id}`,
            calculatedAt: at,
          },
        })
      : null;

  await recordCancellationHistory(tx, {
    rideId: ride.id,
    cancellationId: cancellation.id,
    action: 'CANCELLATION_RECORDED',
    previousStatus: approved ? 'PENDING_APPROVAL' : null,
    newStatus: 'COMPLETED',
    actor: input.actor,
    reason: input.reasonCode,
    metadata: {
      policyId: policy?.id ?? null,
      policyVersion: policy?.version ?? null,
      rideTransitionId: transition?.id ?? null,
      fee: fee ? { status: fee.status, ...fee.breakdown } : null,
    },
  });
  await publishCancellationRecorded(tx, ride, cancellation, recordedFee, input.correlationId);
  return { cancellation, fee: recordedFee };
};

/** §4.4: an ending decided by the platform. */
const recordSystemInTx = (
  tx: TransactionClient,
  input: {
    ride: Ride;
    previousStatus: Ride['status'];
    reasonCode: SystemReason;
    description?: string | null;
    correlationId?: string | null;
    at?: Date;
  },
): Promise<RecordedCancellation> =>
  recordInTx(tx, { ...input, source: 'SYSTEM', actor: SYSTEM_ACTOR });

const SOURCE_OF_ROLE: Record<string, CancellationSource> = {
  CUSTOMER: 'CUSTOMER',
  DRIVER: 'DRIVER',
  ADMIN: 'ADMIN',
  SUPER_ADMIN: 'ADMIN',
};

/** Recovers the record of an ended Ride, for example one that ended before Part 21 was deployed. */
const ensureRecorded = async (rideId: string): Promise<RecordedCancellation | null> =>
  prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM "rides" WHERE "id" = ${rideId} FOR UPDATE`;
    const ride = await tx.ride.findUnique({ where: { id: rideId } });
    if (!ride || !ENDED_WITHOUT_TRIP.includes(ride.status)) return null;
    const existing = await current(rideId, tx);
    if (existing?.status === 'COMPLETED') return { cancellation: existing, fee: existing.fee };
    const transition = await tx.rideStatusHistory.findFirst({
      where: { rideId, newStatus: ride.status },
      orderBy: { createdAt: 'desc' },
      select: { previousStatus: true },
    });
    const previousStatus = transition?.previousStatus ?? ride.status;
    const at = ride.cancelledAt ?? ride.noDriverFoundAt ?? ride.expiredAt ?? ride.updatedAt;
    const source = SOURCE_OF_ROLE[ride.cancelledByRole ?? ''] ?? 'SYSTEM';
    if (source === 'SYSTEM') {
      const reasonCode =
        ride.status === 'NO_DRIVER_FOUND'
          ? 'NO_DRIVER_FOUND'
          : ride.status === 'EXPIRED'
            ? 'REQUEST_EXPIRED'
            : 'OPERATIONAL_TIMEOUT';
      return recordSystemInTx(tx, { ride, previousStatus, reasonCode, at });
    }
    return recordInTx(tx, {
      ride,
      previousStatus,
      source,
      actor: { userId: ride.cancelledById, role: ride.cancelledByRole! },
      reasonCode: OTHER_REASON,
      description: ride.cancellationReason,
      internalNote: ride.cancellationNote,
      at,
    });
  });

export const CancellationRecorder = {
  authorize,
  recordInTx,
  recordSystemInTx,
  ensureRecorded,
  current,
  preview,
  closeOvertaken,
};
