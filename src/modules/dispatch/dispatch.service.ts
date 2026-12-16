import type { VehicleType } from '@prisma/client';
import prisma from '../../config/db';
import { EligibilityService } from '../driver/eligibility.service';
import type { CanonicalEligibilityReason } from '../eligibility/eligibility.reason';
import { clearDriverDispatchState } from './dispatch.redis';
import { recordDispatchAudit } from './dispatch.audit';
import { loadDispatchConfig } from './dispatch.config';

export interface DispatchRejection {
  userId: string;
  status: string;
  reasons: CanonicalEligibilityReason[];
  error?: string;
}

export interface DispatchGateResult {
  eligibleUserIds: string[];
  rejected: DispatchRejection[];
}

export interface DispatchGateOptions {
  vehicleType?: VehicleType;
  rideId?: string;
}

const gateCandidates = async (
  candidateUserIds: readonly string[],
  options: DispatchGateOptions = {},
): Promise<DispatchGateResult> => {
  const unique = [...new Set(candidateUserIds)];
  const eligibleUserIds: string[] = [];
  const rejected: DispatchRejection[] = [];

  for (const userId of unique) {
    const validation = await EligibilityService.validateDriverForDispatch(userId, {
      vehicleType: options.vehicleType,
    });

    const qualified = validation.result?.qualified ?? validation.status === 'ELIGIBLE';
    if (qualified) {
      eligibleUserIds.push(userId);
      continue;
    }

    rejected.push({
      userId,
      status: validation.status,
      reasons: validation.reasons,
      error: validation.error,
    });

    const removal = await clearDriverDispatchState(userId).catch((err: unknown) => {
      console.error('[Dispatch] Could not clear Redis for a rejected candidate:', err);
      return { removedLocation: false, removedAvailability: false };
    });

    if (validation.result?.driverProfileId) {
      await recordDispatchAudit({
        driverProfileId: validation.result.driverProfileId,
        action: 'PRE_DISPATCH_REJECTED',
        reason: `Driver rejected by the pre-dispatch eligibility gate (${validation.status})`,
        metadata: {
          status: validation.status,
          reasonCodes: validation.reasons.map((reason) => reason.code),
          rideId: options.rideId ?? null,
          error: validation.error ?? null,
          redis: {
            locationRemoved: removal.removedLocation,
            availabilityRemoved: removal.removedAvailability,
          },
        },
      });
    }
  }

  return { eligibleUserIds, rejected };
};

const reconcileRedis = async (
  candidateUserIds: readonly string[],
  eligibleUserIds: readonly string[],
): Promise<void> => {
  const eligible = new Set(eligibleUserIds);
  const stale = [...new Set(candidateUserIds)].filter((userId) => !eligible.has(userId));
  if (stale.length === 0) return;

  await Promise.all(
    stale.map(async (userId) => {
      try {
        await clearDriverDispatchState(userId);
      } catch (err) {
        console.error('[Dispatch] Could not reconcile stale Redis candidate:', err);
      }
    }),
  );
};

const recordOffers = async (rideId: string, driverUserIds: readonly string[]): Promise<void> => {
  const dispatchConfig = await loadDispatchConfig();
  if (driverUserIds.length === 0) return;

  const ride = await prisma.ride.findUnique({
    where: { id: rideId },
    select: { status: true, isDeleted: true },
  });
  if (!ride || ride.isDeleted || !['REQUESTED', 'SEARCHING'].includes(ride.status)) {
    return;
  }

  const profiles = await prisma.driverProfile.findMany({
    where: { userId: { in: [...driverUserIds] } },
    select: { id: true },
  });
  const driverProfileIds = profiles.map((profile) => profile.id);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + dispatchConfig.offerTimeoutSeconds * 1_000);
  await prisma.rideOffer.createMany({
    data: driverProfileIds.map((driverProfileId) => ({
      rideId,
      driverProfileId,
      status: 'SENT' as const,
      sentAt: now,
      expiresAt,
      deliveryStatus: 'DELIVERED' as const,
      deliveredAt: now,
    })),
    skipDuplicates: true,
  });
  await prisma.rideOffer.updateMany({
    where: {
      rideId,
      driverProfileId: { in: driverProfileIds },
      status: { in: ['WITHDRAWN', 'PENDING'] },
    },
    data: {
      status: 'SENT',
      sentAt: now,
      expiresAt,
      withdrawnAt: null,
      respondedAt: null,
      rejectionReason: null,
    },
  });
};

export const DispatchEligibilityService = {
  gateCandidates,
  recordOffers,
  reconcileRedis,
};
