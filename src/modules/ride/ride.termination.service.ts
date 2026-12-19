import { randomUUID } from 'node:crypto';
import type { MakerCheckerRequest, RideStatus } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { AppError } from '../../utils/errors';
import { approvalError } from '../approvals/approval.errors';
import { ApprovalGate } from '../approvals/approval.gate';
import { registerApprovalExecutor } from '../approvals/approval.registry';
import type { ApprovalExecutor, SubmittedApproval } from '../approvals/approval.types';
import { MakerCheckerService } from '../approvals/maker-checker.service';
import { ConfigProvider } from '../settings/config.provider';
import {
  afterRideCancelled,
  cancelRideInTx,
  loadRideForCancellation,
} from './ride.cancellation.service';
import { canonicalRideStatus } from './ride.constant';
import { RideErrors } from './ride.errors';
import {
  afterRideCompleted,
  completeRideInTx,
  validateCompletionTelemetry,
  type CompletionRide,
} from './ride.operation.service';

/**
 * ADR-015: the only way a ride in progress ends without its Driver. An administrator asks, a second
 * one approves, and the ride is cancelled or completed in the approval transaction. Suspension of
 * anyone never starts this (ADR-005).
 */

export const EXCEPTIONAL_TERMINATION_FLAG = 'rides.in_progress_cancellation.enabled';
const MAKER_CODE = 'admin:ride:terminate';

export type TerminationOutcome = 'CANCELLED' | 'COMPLETED';

interface TerminationPayload {
  rideId: string;
  outcome: TerminationOutcome;
  finalDistanceKm?: number;
  finalDurationMinutes?: number;
}

const active = (status: RideStatus): boolean =>
  ['IN_PROGRESS', 'EMERGENCY'].includes(canonicalRideStatus(status));

const enabled = (): Promise<boolean> =>
  ConfigProvider.getBoolean(EXCEPTIONAL_TERMINATION_FLAG, { consistency: 'STRONG' });

const subjectVersionOf = (ride: { status: RideStatus; version: number }): string =>
  `${ride.version}:${ride.status}`;

const request = async (
  actor: {
    userId: string;
    sessionId: string;
    requestId?: string | null;
    stepUp?: { scope: string; verifiedAt: Date } | null;
  },
  rideId: string,
  input: Omit<TerminationPayload, 'rideId'> & { reason: string },
  idempotencyKey?: string | null,
): Promise<SubmittedApproval> => {
  if (!(await enabled())) {
    throw new AppError(
      'The exceptional termination of rides in progress is not enabled.',
      409,
      'RIDE_EXCEPTIONAL_TERMINATION_DISABLED',
    );
  }
  const gate = ApprovalGate.evaluate({ actionType: 'RIDE_EXCEPTIONAL_TERMINATION' });
  if (input.outcome === 'COMPLETED') {
    // Implausible telemetry is refused now, not when the second administrator approves.
    const current = await prisma.ride.findFirst({ where: { id: rideId, isDeleted: false } });
    if (current && active(current.status)) {
      await validateCompletionTelemetry(current, {
        finalDistanceKm: input.finalDistanceKm,
        finalDurationMinutes: input.finalDurationMinutes,
      });
    }
  }
  return prisma.$transaction(async (tx) => {
    const ride = await tx.ride.findFirst({
      where: { id: rideId, isDeleted: false },
      select: { id: true, status: true, version: true },
    });
    if (!ride) throw RideErrors.notFound(rideId);
    if (!active(ride.status)) throw RideErrors.invalidStatus(ride.status, 'terminate');

    const payload: TerminationPayload = {
      rideId,
      outcome: input.outcome,
      finalDistanceKm: input.finalDistanceKm,
      finalDurationMinutes: input.finalDurationMinutes,
    };
    return MakerCheckerService.submit(tx, {
      actionType: 'RIDE_EXCEPTIONAL_TERMINATION',
      subjectType: 'Ride',
      subjectId: rideId,
      subjectVersion: subjectVersionOf(ride),
      payload: JSON.parse(JSON.stringify(payload)) as Record<string, unknown>,
      gate,
      reason: input.reason,
      requestedBy: {
        userId: actor.userId,
        source: 'ADMIN',
        sessionId: actor.sessionId,
        stepUp: actor.stepUp,
      },
      idempotencyKey,
      requestId: actor.requestId,
      correlationId: randomUUID(),
    });
  });
};

const payloadOf = (approval: MakerCheckerRequest): TerminationPayload =>
  approval.payload as unknown as TerminationPayload;

const stillTerminable = async (
  tx: TransactionClient,
  approval: MakerCheckerRequest,
): Promise<void> => {
  const ride = await tx.ride.findUnique({
    where: { id: approval.subjectId },
    select: { status: true, version: true, isDeleted: true },
  });
  const unchanged = ride && !ride.isDeleted && subjectVersionOf(ride) === approval.subjectVersion;
  if (!unchanged || !(await enabled())) throw approvalError('ADMIN_APPROVAL_STALE');
};

export const rideTerminationExecutor: ApprovalExecutor = {
  actionType: 'RIDE_EXCEPTIONAL_TERMINATION',
  checkerRule: 'admin:ride:terminate-approve',
  makerPermissionCode: MAKER_CODE,
  stepUpScopes: ['ACCOUNT_SECURITY_CHANGE'],
  checkStillValid: stillTerminable,

  async onApproved(tx, approval, decider) {
    const { rideId, outcome, finalDistanceKm, finalDurationMinutes } = payloadOf(approval);
    const actor = { id: decider.userId, role: decider.role };
    const metadata = {
      exceptional: true,
      approvalId: approval.id,
      requestedByUserId: approval.requestedByUserId,
    };

    if (outcome === 'CANCELLED') {
      const ride = await loadRideForCancellation(rideId);
      const cancellation = {
        rideId,
        actor,
        actorType: 'ADMIN' as const,
        reason: approval.requestReason,
        correlationId: approval.correlationId,
      };
      const result = await cancelRideInTx(tx, ride, cancellation, metadata);
      return {
        executionRef: { rideId, outcome },
        afterCommit: () => afterRideCancelled(ride, cancellation, result),
      };
    }

    const ride: CompletionRide = await tx.ride.findUniqueOrThrow({
      where: { id: rideId },
      include: {
        customerProfile: { select: { id: true, userId: true } },
        driverProfile: { select: { id: true, userId: true } },
      },
    });
    const completed = await completeRideInTx(
      tx,
      ride,
      { finalDistanceKm, finalDurationMinutes },
      {
        actor,
        source: 'ADMIN_API',
        reason: approval.requestReason,
        correlationId: approval.correlationId,
        exceptional: metadata,
        // The approval transaction is already open, so the route cannot be prefetched here.
        routing: { allowInTransaction: true },
      },
    );
    return {
      executionRef: { rideId, outcome },
      afterCommit: () => afterRideCompleted(ride, completed, approval.correlationId, actor),
    };
  },
};
registerApprovalExecutor(rideTerminationExecutor);

export const RideTerminationService = { request };
