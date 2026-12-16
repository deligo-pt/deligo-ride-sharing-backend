import type { VehicleType } from '@prisma/client';
import prisma from '../../config/db';
import { EligibilityService } from '../driver/eligibility.service';
import type { CanonicalEligibilityReason } from '../eligibility/eligibility.reason';
import { clearDriverDispatchState } from './dispatch.redis';
import { recordDispatchAudit } from './dispatch.audit';
import { dispatchRuntimeConfig } from './dispatch.config';

/**
 * Part 10 — Dispatch Integration service.
 *
 * The centralized `EligibilityService` is the source of truth for whether a Driver may be
 * dispatched. This service adds the dispatch-specific enforcement the spec requires:
 *
 *  - a final, fail-closed live eligibility validation immediately before a ride request is sent;
 *  - idempotent Redis cleanup + audit for any candidate that is no longer ELIGIBLE;
 *  - idempotent Redis cleanup for stale search candidates that failed the discovery filter.
 */

export interface DispatchRejection {
  userId: string;
  status: string;
  reasons: CanonicalEligibilityReason[];
  error?: string;
}

export interface DispatchGateResult {
  /** Candidates that passed the final live eligibility validation and may receive the request. */
  eligibleUserIds: string[];
  /** Candidates that failed the final validation; their Redis records were removed and audited. */
  rejected: DispatchRejection[];
}

export interface DispatchGateOptions {
  /** The vehicle type this ride asks for (optional for availability/general search). */
  vehicleType?: VehicleType;
  /** The ride id, recorded in the rejection audit metadata for traceability. */
  rideId?: string;
}

/**
 * Pre-delivery final validation. Runs a fresh, fail-closed eligibility check against the
 * centralized service for every candidate, immediately before the ride request is sent. A
 * candidate that is no longer ELIGIBLE is removed from Redis (idempotently), recorded in the audit
 * log, and skipped so dispatch continues to the next eligible candidate.
 */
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

    // Standing eligibility is the gate: a Driver must be ELIGIBLE right now, not merely have been
    // eligible when the search ran. `qualified` ignores context-only reasons (active ride, vehicle
    // type mismatch) which the discovery filter has already handled.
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

    // Idempotent removal so a stale Redis record can never make this Driver dispatchable again.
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

/**
 * Idempotently removes Redis records for candidates that were proposed by Redis but excluded by the
 * dispatch search filter (ineligible or offline). Called from the search/discovery path so stale
 * entries are cleaned as soon as they are observed, not only when a ride is actually dispatched.
 */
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

/**
 * Records who a ride was sent to. Call it before notifying: ride acceptance is refused without it.
 */
const recordOffers = async (rideId: string, driverUserIds: readonly string[]): Promise<void> => {
  if (driverUserIds.length === 0) return;

  // Never create an offer for a ride that has already been assigned or cancelled. The acceptance
  // path re-checks the status, but this keeps the offer table itself truthful.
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
  const expiresAt = new Date(now.getTime() + dispatchRuntimeConfig.offerTimeoutSeconds * 1_000);
  // Legacy Part 10 compatibility helper. Part 14 owns the durable offer lifecycle; this helper
  // keeps older callers/tests able to record an immediately-sent, time-limited offer.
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
  // A re-dispatch after a recoverable withdrawal must make the offer acceptable again.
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
