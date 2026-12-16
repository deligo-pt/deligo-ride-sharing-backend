import type { DriverEligibilityAuditAction, DriverEligibilityStatus, Prisma } from '@prisma/client';
import prisma from '../../config/db';
import { clearDriverDispatchState } from './dispatch.redis';
import { isRestorationTransition, isRestrictionTransition } from './dispatch.constant';

interface DispatchAuditInput {
  driverProfileId: string;
  action: DriverEligibilityAuditAction;
  reason: string;
  metadata?: Prisma.InputJsonValue;
}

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
      console.error(
        '[Dispatch] Could not restrict a Driver in Redis after an eligibility change:',
        err,
      );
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
        autoOnline: false,
      },
    });
  }
};
