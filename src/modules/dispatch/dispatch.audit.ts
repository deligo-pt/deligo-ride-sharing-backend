import type { DriverEligibilityAuditAction, DriverEligibilityStatus, Prisma } from '@prisma/client';
import prisma from '../../config/db';
import { clearDriverDispatchState } from './dispatch.redis';
import { isRestorationTransition, isRestrictionTransition } from './dispatch.constant';

/**
 * Part 10 — Dispatch Integration audit log.
 *
 * The dispatch audit is a thin, append-only companion to the Part 9 management audit. It records
 * the dispatch-specific actions the spec asks for — dispatch restriction, Redis invalidation,
 * pre-dispatch rejection and eligibility restoration — without rewriting DriverEligibilityHistory
 * (which stays the standing-state change log).
 */

interface DispatchAuditInput {
  driverProfileId: string;
  action: DriverEligibilityAuditAction;
  reason: string;
  metadata?: Prisma.InputJsonValue;
}

/** Writes one dispatch audit row. Never throws: audit bookkeeping must not break dispatch. */
export const recordDispatchAudit = async (input: DispatchAuditInput): Promise<void> => {
  try {
    await prisma.driverEligibilityAudit.create({
      data: {
        driverProfileId: input.driverProfileId,
        action: input.action,
        actorRole: 'SYSTEM',
        reason: input.reason,
        metadata: input.metadata ?? undefined,
      },
    });
  } catch (err) {
    console.error('[Dispatch] Could not record dispatch audit:', err);
  }
};

export interface DispatchEligibilitySyncArgs {
  driverUserId: string;
  driverProfileId: string | null;
  previousStatus: DriverEligibilityStatus | null;
  status: DriverEligibilityStatus;
  reasonCodes: string[];
  trigger: string;
  calculatedAt: Date;
}

/**
 * Keeps Redis and the dispatch audit in step with a standing-eligibility transition, after the
 * `driver_eligibility` cache has been updated by `EligibilityService.observe`.
 *
 * - ELIGIBLE → non-dispatchable: remove the Driver's Redis availability/location records
 *   (idempotently) and record `DISPATCH_RESTRICTED` with the reason codes that caused it.
 * - non-dispatchable → ELIGIBLE: record `ELIGIBILITY_RESTORED`. This NEVER puts the Driver back
 *   online — restoration only clears the restriction.
 *
 * Never throws to the caller: this is bookkeeping and must not break dispatch or the upstream
 * business action that triggered the recalculation.
 */
export const syncEligibilityDispatchState = async (
  args: DispatchEligibilitySyncArgs,
): Promise<void> => {
  if (args.driverProfileId === null) return;

  if (isRestrictionTransition(args.previousStatus, args.status)) {
    try {
      const removal = await clearDriverDispatchState(args.driverUserId);
      await recordDispatchAudit({
        driverProfileId: args.driverProfileId,
        action: 'DISPATCH_RESTRICTED',
        reason: `Driver eligibility changed from ${args.previousStatus ?? 'unknown'} to ${args.status}`,
        metadata: {
          previousStatus: args.previousStatus,
          status: args.status,
          reasonCodes: args.reasonCodes,
          trigger: args.trigger,
          calculatedAt: args.calculatedAt.toISOString(),
          redis: {
            locationRemoved: removal.removedLocation,
            availabilityRemoved: removal.removedAvailability,
          },
        },
      });
    } catch (err) {
      console.error('[Dispatch] Could not restrict a Driver in Redis after an eligibility change:', err);
    }
    return;
  }

  if (isRestorationTransition(args.previousStatus, args.status)) {
    await recordDispatchAudit({
      driverProfileId: args.driverProfileId,
      action: 'ELIGIBILITY_RESTORED',
      reason: `Driver eligibility restored from ${args.previousStatus} to ${args.status}`,
      metadata: {
        previousStatus: args.previousStatus,
        status: args.status,
        trigger: args.trigger,
        calculatedAt: args.calculatedAt.toISOString(),
        // Restoration never auto-onlines: the Driver must go online through the normal flow.
        autoOnline: false,
      },
    });
  }
};
