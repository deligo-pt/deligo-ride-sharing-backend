import type { Prisma, Ride, RideStatus, UserRole } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { isAdminRole } from '../../utils/roles';
import { ForbiddenError } from '../../utils/errors';
import {
  canonicalRideStatus,
  RIDE_TRANSITIONS,
  STATUS_TIMESTAMP_MAP,
  TERMINAL_RIDE_STATUSES,
} from './ride.constant';
import { RideErrors } from './ride.errors';
import { RideMetrics, logRide } from './ride.observability';

/**
 * Part 13 §5 — THE centralized Ride lifecycle.
 *
 * Every status change goes through `transitionRide`. It enforces, in one place:
 *  - the transition matrix (`RIDE_TRANSITIONS`);
 *  - terminal status protection (COMPLETED / CANCELLED / NO_DRIVER_FOUND / EXPIRED);
 *  - role authorization for the requested action;
 *  - optimistic concurrency (status + version guarded UPDATE);
 *  - an immutable RideStatusHistory row written in the same transaction.
 *
 * `ACCEPTED` is accepted as the pre-Part-13 spelling of `DRIVER_ASSIGNED`; new code writes the
 * canonical value.
 */

export type RideSystemRole = 'SYSTEM' | 'DISPATCH';

export interface RideTransitionActor {
  id: string | null;
  /** A real UserRole, or SYSTEM/DISPATCH for automated writers. */
  role: UserRole | RideSystemRole;
}

export type RideTransitionAction =
  | 'CREATE'
  | 'ACTIVATE'
  | 'START_SEARCH'
  | 'RELEASE_DRIVER'
  | 'ASSIGN_DRIVER'
  | 'NO_DRIVER_FOUND'
  | 'EXPIRE'
  | 'DRIVER_ARRIVING'
  | 'DRIVER_ARRIVED'
  | 'START'
  | 'COMPLETE'
  | 'CANCEL'
  | 'ESCALATE_EMERGENCY'
  | 'RESTORE_FROM_EMERGENCY'
  | 'CORRECT';

/** The target status each action owns. These two are given their target by the caller. */
const ACTION_TARGET: Record<
  Exclude<RideTransitionAction, 'CORRECT' | 'RESTORE_FROM_EMERGENCY'>,
  RideStatus
> = {
  CREATE: 'REQUESTED',
  // A scheduled ride is activated into the pre-search REQUESTED state; assignment then moves it
  // through SEARCHING -> DRIVER_ASSIGNED as usual.
  ACTIVATE: 'REQUESTED',
  START_SEARCH: 'SEARCHING',
  RELEASE_DRIVER: 'SEARCHING',
  ASSIGN_DRIVER: 'DRIVER_ASSIGNED',
  NO_DRIVER_FOUND: 'NO_DRIVER_FOUND',
  EXPIRE: 'EXPIRED',
  DRIVER_ARRIVING: 'DRIVER_ARRIVING',
  DRIVER_ARRIVED: 'DRIVER_ARRIVED',
  START: 'IN_PROGRESS',
  COMPLETE: 'COMPLETED',
  CANCEL: 'CANCELLED',
  ESCALATE_EMERGENCY: 'EMERGENCY',
};

/** Who may perform each action. Automated actions never accept a human role. */
const ACTION_ROLES: Record<RideTransitionAction, readonly (UserRole | RideSystemRole)[]> = {
  CREATE: ['CUSTOMER', 'SYSTEM', 'ADMIN', 'SUPER_ADMIN'],
  ACTIVATE: ['SYSTEM', 'ADMIN', 'SUPER_ADMIN'],
  START_SEARCH: ['SYSTEM', 'DISPATCH', 'ADMIN', 'SUPER_ADMIN'],
  // Explicit, authorized pre-pickup release for a new dispatch round (including configured
  // Driver-cancellation reassignment). Normal Driver acceptance cannot use this action and
  // IN_PROGRESS is never transitionable here.
  RELEASE_DRIVER: ['DRIVER', 'SYSTEM', 'DISPATCH', 'ADMIN', 'SUPER_ADMIN'],
  // A Driver may assign only themself, and only by accepting an offer (enforced by the
  // assignment service); ADMIN/SYSTEM/DISPATCH assign or reassign operationally.
  ASSIGN_DRIVER: ['DRIVER', 'SYSTEM', 'DISPATCH', 'ADMIN', 'SUPER_ADMIN'],
  NO_DRIVER_FOUND: ['SYSTEM', 'DISPATCH', 'ADMIN', 'SUPER_ADMIN'],
  EXPIRE: ['SYSTEM', 'DISPATCH', 'ADMIN', 'SUPER_ADMIN'],
  DRIVER_ARRIVING: ['DRIVER', 'SYSTEM'],
  DRIVER_ARRIVED: ['DRIVER', 'SYSTEM'],
  START: ['DRIVER', 'SYSTEM'],
  COMPLETE: ['DRIVER', 'SYSTEM'],
  CANCEL: ['CUSTOMER', 'DRIVER', 'ADMIN', 'SUPER_ADMIN', 'SYSTEM'],
  ESCALATE_EMERGENCY: ['CUSTOMER', 'DRIVER', 'SYSTEM', 'ADMIN', 'SUPER_ADMIN'],
  RESTORE_FROM_EMERGENCY: ['SYSTEM', 'ADMIN', 'SUPER_ADMIN'],
  CORRECT: ['ADMIN', 'SUPER_ADMIN'],
};

export interface RideLifecycleState {
  id: string;
  status: RideStatus;
  version: number;
}

export interface TransitionRideInput {
  tx: TransactionClient;
  ride: RideLifecycleState;
  action: RideTransitionAction;
  to?: RideStatus;
  actor: RideTransitionActor;
  source: Prisma.RideStatusHistoryCreateInput['actionSource'];
  reason?: string | null;
  note?: string | null;
  metadata?: Prisma.InputJsonValue;
  /** Extra columns updated atomically with the status (scalars, including foreign keys). */
  data?: Prisma.RideUncheckedUpdateManyInput;
  correlationId?: string | null;
  /** A repeated call that finds the ride already at the target succeeds without a new history row. */
  idempotent?: boolean;
  /** Admin-only: allow cancellation from IN_PROGRESS (explicitly authorized exceptional workflow). */
  exceptional?: boolean;
  /** Admin-only: allow an explicitly authorized correction of a terminal status. */
  allowTerminalCorrection?: boolean;
}

export interface TransitionRideResult {
  ride: Ride;
  changed: boolean;
  previousStatus: RideStatus;
  newStatus: RideStatus;
}

const isTerminal = (status: RideStatus): boolean =>
  (TERMINAL_RIDE_STATUSES as readonly RideStatus[]).includes(status);

const actorAllowed = (
  action: RideTransitionAction,
  actor: RideTransitionActor,
  exceptional: boolean,
): boolean => {
  // ADR-015: an approved exceptional termination completes a ride in an administrator's name.
  if (exceptional && action === 'COMPLETE' && isAdminRole(actor.role)) return true;
  const allowed = ACTION_ROLES[action];
  if ((allowed as readonly string[]).includes(actor.role)) return true;
  // SUPER_ADMIN implies ADMIN for administrative actions.
  return actor.role === 'SUPER_ADMIN' && (allowed as readonly string[]).includes('ADMIN');
};

const assertActorAllowed = (
  action: RideTransitionAction,
  actor: RideTransitionActor,
  exceptional = false,
): void => {
  if (!actorAllowed(action, actor, exceptional)) {
    throw new ForbiddenError(`Your role cannot perform the ${action} action on a ride.`);
  }
};

const assertTransitionAllowed = (
  from: RideStatus,
  to: RideStatus,
  action: RideTransitionAction,
  exceptional: boolean,
): void => {
  const canonicalFrom = canonicalRideStatus(from);
  const canonicalTo = canonicalRideStatus(to);

  // The matrix lists only how a ride leaves EMERGENCY for good. Returning to where it was is open
  // to this one action, so no assignment or release can use EMERGENCY as a way round.
  if (action === 'RESTORE_FROM_EMERGENCY') {
    if (canonicalFrom === 'EMERGENCY' && !isTerminal(canonicalTo)) return;
    throw RideErrors.invalidTransition(from, to);
  }

  if (canonicalFrom === canonicalTo) return;

  if (isTerminal(canonicalFrom)) {
    // Terminal statuses are handled by the caller (it may allow an explicit correction).
    return;
  }

  const permitted = (RIDE_TRANSITIONS[from] ?? []).some(
    (candidate) => canonicalRideStatus(candidate) === canonicalTo,
  );

  if (permitted) return;

  // The only matrix bypass in Part 13: an Admin cancelling an IN_PROGRESS/EMERGENCY ride through
  // the exceptional workflow. It is recorded with its approval reference and audited.
  if (
    action === 'CANCEL' &&
    exceptional &&
    (canonicalFrom === 'IN_PROGRESS' || canonicalFrom === 'EMERGENCY') &&
    canonicalTo === 'CANCELLED'
  ) {
    return;
  }

  throw RideErrors.invalidTransition(from, to);
};

export const assertRideTransition = (
  from: RideStatus,
  to: RideStatus,
  options: { action?: RideTransitionAction; exceptional?: boolean } = {},
): void =>
  assertTransitionAllowed(from, to, options.action ?? 'CORRECT', options.exceptional ?? false);

export const canTransitionRide = (from: RideStatus, to: RideStatus): boolean => {
  if (canonicalRideStatus(from) === canonicalRideStatus(to)) return true;
  if (isTerminal(canonicalRideStatus(from))) return false;
  return (RIDE_TRANSITIONS[from] ?? []).some(
    (candidate) => canonicalRideStatus(candidate) === canonicalRideStatus(to),
  );
};

/**
 * The single write path for Ride status. `tx` must already be a transaction: the guarded UPDATE,
 * the history insert and the caller's extra writes commit together or not at all.
 */
export const transitionRide = async (input: TransitionRideInput): Promise<TransitionRideResult> => {
  const { tx, ride, action, actor, source } = input;
  const to =
    input.to ??
    (action === 'CORRECT' || action === 'RESTORE_FROM_EMERGENCY'
      ? undefined
      : ACTION_TARGET[action]);
  if (!to) {
    throw new Error(`A ${action} transition must name its target status.`);
  }

  const previousStatus = ride.status;
  const canonicalFrom = canonicalRideStatus(previousStatus);
  const canonicalTo = canonicalRideStatus(to);

  assertActorAllowed(action, actor, input.exceptional === true);

  if (canonicalFrom === canonicalTo) {
    if (input.idempotent) {
      const current = await tx.ride.findUniqueOrThrow({ where: { id: ride.id } });
      return { ride: current, changed: false, previousStatus, newStatus: to };
    }
    // A real assignment may legitimately go DRIVER_ASSIGNED -> DRIVER_ASSIGNED on reassignment.
    if (action !== 'ASSIGN_DRIVER') throw RideErrors.invalidTransition(previousStatus, to);
    if (!isAdminRole(actor.role) && actor.role !== 'SYSTEM' && actor.role !== 'DISPATCH') {
      throw RideErrors.invalidTransition(previousStatus, to);
    }
  }

  if (isTerminal(canonicalFrom) && canonicalFrom !== canonicalTo) {
    const mayCorrect =
      input.allowTerminalCorrection === true &&
      action === 'CORRECT' &&
      (actor.role === 'ADMIN' || actor.role === 'SUPER_ADMIN');
    if (!mayCorrect) {
      throw canonicalFrom === 'COMPLETED'
        ? RideErrors.alreadyCompleted()
        : RideErrors.invalidTransition(previousStatus, to);
    }
  }

  assertTransitionAllowed(previousStatus, to, action, input.exceptional === true);

  // Returning from EMERGENCY must not restamp when the ride originally reached that status.
  const timestampField =
    action === 'RESTORE_FROM_EMERGENCY'
      ? undefined
      : STATUS_TIMESTAMP_MAP[to as keyof typeof STATUS_TIMESTAMP_MAP];
  const data: Prisma.RideUncheckedUpdateManyInput = {
    status: to,
    version: { increment: 1 },
    ...(timestampField ? { [timestampField]: new Date() } : {}),
    ...(input.data ?? {}),
  };

  const updated = await tx.ride.updateMany({
    where: {
      id: ride.id,
      status: previousStatus,
      version: ride.version,
      isDeleted: false,
    },
    data,
  });

  if (updated.count === 0) {
    const current = await tx.ride.findUnique({ where: { id: ride.id } });
    if (!current || current.isDeleted) throw RideErrors.notFound(ride.id);
    if (input.idempotent && canonicalRideStatus(current.status) === canonicalTo) {
      return { ride: current, changed: false, previousStatus, newStatus: current.status };
    }
    RideMetrics.increment('transitionConflicts');
    logRide('warn', {
      operation: `transition:${action}`,
      rideId: ride.id,
      rideReference: current.rideReference,
      correlationId: input.correlationId,
      actorId: actor.id,
      actorRole: actor.role,
      previousStatus,
      newStatus: to,
      code: 'RIDE_OPERATION_CONFLICT',
    });
    throw RideErrors.conflict();
  }

  await tx.rideStatusHistory.create({
    data: {
      rideId: ride.id,
      previousStatus,
      newStatus: to,
      actorId: actor.id,
      actorRole: actor.role === 'SYSTEM' || actor.role === 'DISPATCH' ? null : actor.role,
      actionSource: source,
      action,
      reason: input.reason ?? null,
      metadata: input.metadata,
    },
  });

  const currentRide = await tx.ride.findUniqueOrThrow({ where: { id: ride.id } });

  if (to === 'SEARCHING') RideMetrics.increment('searching');
  if (to === 'DRIVER_ASSIGNED') RideMetrics.increment('assigned');
  if (to === 'IN_PROGRESS' && action === 'START') RideMetrics.increment('started');
  if (to === 'COMPLETED') RideMetrics.increment('completed');
  if (to === 'CANCELLED') RideMetrics.increment('cancelled');
  if (to === 'NO_DRIVER_FOUND') RideMetrics.increment('noDriverFound');
  if (to === 'EXPIRED') RideMetrics.increment('expired');

  logRide('info', {
    operation: `transition:${action}`,
    rideId: ride.id,
    rideReference: currentRide.rideReference,
    correlationId: input.correlationId,
    actorId: actor.id,
    actorRole: actor.role,
    previousStatus,
    newStatus: to,
  });

  return { ride: currentRide, changed: true, previousStatus, newStatus: to };
};

/** The initial REQUESTED row, written in the same transaction as the Ride itself. */
export const recordRideCreated = async (
  tx: TransactionClient,
  ride: RideLifecycleState & { rideReference: string },
  actor: RideTransitionActor,
  source: Prisma.RideStatusHistoryCreateInput['actionSource'],
  metadata?: Prisma.InputJsonValue,
): Promise<void> => {
  await tx.rideStatusHistory.create({
    data: {
      rideId: ride.id,
      previousStatus: null,
      newStatus: ride.status,
      actorId: actor.id,
      actorRole: actor.role === 'SYSTEM' || actor.role === 'DISPATCH' ? null : actor.role,
      actionSource: source,
      action: 'CREATE',
      metadata,
    },
  });
  RideMetrics.increment('created');
  logRide('info', {
    operation: 'create',
    rideId: ride.id,
    rideReference: ride.rideReference,
    actorId: actor.id,
    actorRole: actor.role,
    newStatus: ride.status,
  });
};

export const getRideHistory = async (rideId: string) => {
  const ride = await prisma.ride.findFirst({
    where: { id: rideId, isDeleted: false },
    select: { id: true },
  });
  if (!ride) throw RideErrors.notFound(rideId);

  return prisma.rideStatusHistory.findMany({
    where: { rideId },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      previousStatus: true,
      newStatus: true,
      actorId: true,
      actorRole: true,
      actionSource: true,
      action: true,
      reason: true,
      metadata: true,
      createdAt: true,
    },
  });
};
