import type { DispatchSession, Ride } from '@prisma/client';
import prisma from '../../config/db';
import { redis, DispatchKeys, type NearbyDriverResult } from '../../utils/redis';
import { asDriverId } from '../../types/identity';
import { isPointInPolygon, parsePolygon } from '../../utils/geo.utils';
import { PricingService } from '../ride/pricing.service';
import { rideRuntimeConfig } from '../ride/ride.config';
import { ACTIVE_DRIVER_RIDE_STATUSES } from '../ride/ride.constant';
import { EligibilityService } from '../driver/eligibility.service';
import { DriverIdentity } from '../driver/driver.identity';
import { DispatchEligibilityService } from './dispatch.service';
import { searchDispatchCandidates } from './dispatch.redis';
import { getRouteData } from '../../utils/map.service';
import { dispatchRuntimeConfig } from './dispatch.config';
import { DispatchErrors } from './dispatch.errors';
import { DispatchMetrics, logDispatch } from './dispatch.observability';
import { computeRadiusForRound } from './dispatch.session.service';

export interface DispatchCandidate {
  driverProfileId: string;
  driverUserId: string;
  distanceKm: number;
  etaSeconds: number | null;
  lat: number | null;
  lng: number | null;
}

type DiscoveryRide = Pick<
  Ride,
  | 'id'
  | 'pickupLatitude'
  | 'pickupLongitude'
  | 'vehicleType'
  | 'vehicleClass'
  | 'passengerCount'
>;

const assertServiceArea = async (ride: DiscoveryRide): Promise<boolean> => {
  if (!rideRuntimeConfig.serviceAreaEnforced) return true;
  const zones = await prisma.zone.findMany({
    where: { isActive: true },
    select: { polygon: true },
  });
  if (zones.length === 0) return false;
  return zones.some((zone) => {
    const polygon = parsePolygon(zone.polygon);
    return (
      polygon.length >= 3 &&
      isPointInPolygon(ride.pickupLatitude, ride.pickupLongitude, polygon)
    );
  });
};

/**
 * Part 14 §7 — Redis GEO discovery + authoritative database/eligibility filtering + deterministic
 * pickup-distance ranking. Redis only proposes nearby online Driver IDs (`DriverProfile.id`, ADR-002); every eligibility and
 * compatibility decision is verified against PostgreSQL.
 */
export const discoverCandidatesForRide = async (input: {
  ride: DiscoveryRide;
  session: Pick<DispatchSession, 'id' | 'rideId' | 'searchRound' | 'currentRadiusKm' | 'previousDriverProfileId'>;
  now?: Date;
}): Promise<DispatchCandidate[]> => {
  const now = input.now ?? new Date();

  if (!(await assertServiceArea(input.ride))) {
    return [];
  }

  const radiusKm =
    input.session.currentRadiusKm > 0
      ? input.session.currentRadiusKm
      : computeRadiusForRound(Math.max(1, input.session.searchRound));

  let nearby: NearbyDriverResult[];
  try {
    nearby = await searchDispatchCandidates(
      input.ride.pickupLongitude,
      input.ride.pickupLatitude,
      radiusKm,
    );
  } catch (err) {
    DispatchMetrics.increment('redisFailures');
    logDispatch('error', {
      operation: 'discovery:geo',
      rideId: input.ride.id,
      sessionId: input.session.id,
      code: 'DISPATCH_REDIS_UNAVAILABLE',
      metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
    });
    throw DispatchErrors.redisUnavailable();
  }

  if (nearby.length === 0) return [];

  const nearbyDriverIds = nearby.map((entry) => entry.driverId);
  const nearbyByDriver = new Map(nearby.map((entry) => [entry.driverId, entry]));

  try {
    const activeRideKeys = await redis.mget(
      nearbyDriverIds.map((driverId) => DispatchKeys.driverActiveRide(driverId)),
    );
    activeRideKeys.forEach((value, index) => {
      if (value !== null) {
        nearbyByDriver.delete(nearbyDriverIds[index]);
      }
    });
  } catch (err) {
    DispatchMetrics.increment('redisFailures');
    logDispatch('warn', {
      operation: 'discovery:active-ride',
      rideId: input.ride.id,
      sessionId: input.session.id,
      code: 'DISPATCH_REDIS_UNAVAILABLE',
      metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
    });
    throw DispatchErrors.redisUnavailable();
  }

  const candidateDriverIds = [...nearbyByDriver.keys()];
  if (candidateDriverIds.length === 0) return [];

  // The eligibility service identifies a Driver by account. A Driver with no account has no login
  // and is never a dispatch candidate (ADR-002); it simply has no entry here.
  const userIdByDriver = await DriverIdentity.userIdsForDrivers(candidateDriverIds);
  const candidateUserIds = candidateDriverIds
    .map((driverId) => userIdByDriver.get(driverId))
    .filter((userId): userId is NonNullable<typeof userId> => userId !== undefined);
  if (candidateUserIds.length === 0) return [];

  const profiles = await prisma.driverProfile.findMany({
    where: {
      id: {
        in: candidateDriverIds,
        ...(input.session.previousDriverProfileId
          ? { not: input.session.previousDriverProfileId }
          : {}),
      },
      isDeleted: false,
      isAvailable: true,
      user: { status: 'ACTIVE', role: 'DRIVER', isDeleted: false },
      rides: {
        none: {
          status: { in: [...ACTIVE_DRIVER_RIDE_STATUSES] },
          isDeleted: false,
        },
      },
      AND: [
        {
          rideOffers: {
            none: {
              status: { in: ['PENDING', 'SENT'] },
              OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
            },
          },
        },
        {
          rideOffers: {
            none: {
              rideId: input.ride.id,
              status: {
                in: ['PENDING', 'SENT', 'ACCEPTED', 'REJECTED', 'TIMED_OUT', 'FAILED'],
              },
            },
          },
        },
        {
          dispatchAttempts: {
            none: { dispatchSessionId: input.session.id },
          },
        },
      ],
    },
    select: {
      id: true,
      userId: true,
      currentLatitude: true,
      currentLongitude: true,
      vehicleAssignments: {
        where: { status: 'ACTIVE' },
        take: 1,
        select: {
          vehicle: {
            select: {
              vehicleClass: true,
              vehicleType: true,
              capacity: true,
              approvalStatus: true,
            },
          },
        },
      },
    },
  });

  if (profiles.length === 0) return [];

  const compatibleProfiles = profiles.filter((profile) => {
    const vehicle = profile.vehicleAssignments[0]?.vehicle;
    if (!vehicle) return false;
    if (vehicle.approvalStatus !== 'APPROVED') return false;
    if (vehicle.vehicleType !== input.ride.vehicleType) return false;
    if (vehicle.vehicleClass !== input.ride.vehicleClass) return false;
    if (vehicle.capacity < input.ride.passengerCount) return false;
    return true;
  });

  if (compatibleProfiles.length === 0) return [];

  const eligibleUserIds = await EligibilityService.filterEligible(
    compatibleProfiles.map((profile) => profile.userId),
    'DISPATCH_DISCOVERY',
    { vehicleType: input.ride.vehicleType },
  );
  const eligibleSet = new Set(eligibleUserIds);

  const filteredOut = compatibleProfiles.filter((profile) => !eligibleSet.has(profile.userId));
  if (filteredOut.length > 0) {
    DispatchMetrics.increment('staleLocationExclusions', filteredOut.length);
  }

  // Part 10/14 shared boundary: idempotently clean Redis presence for any candidate Redis proposed
  // that failed database/eligibility/compatibility filtering, so stale entries cannot resurface.
  await DispatchEligibilityService.reconcileRedis(candidateUserIds, eligibleUserIds);
  DispatchMetrics.increment(
    'staleLocationExclusions',
    Math.max(0, candidateUserIds.length - eligibleUserIds.length),
  );

  const eligibleProfiles = compatibleProfiles.filter((profile) => eligibleSet.has(profile.userId));
  let candidates: DispatchCandidate[] = eligibleProfiles.map((profile) => {
    const nearbyEntry = nearbyByDriver.get(asDriverId(profile.id));
    const distanceKm = Number.isFinite(nearbyEntry?.distanceKm ?? Number.NaN)
      ? (nearbyEntry?.distanceKm as number)
      : profile.currentLatitude !== null && profile.currentLongitude !== null
        ? PricingService.haversineKm(
            input.ride.pickupLatitude,
            input.ride.pickupLongitude,
            profile.currentLatitude,
            profile.currentLongitude,
          )
        : Number.POSITIVE_INFINITY;
    return {
      driverProfileId: profile.id,
      driverUserId: profile.userId,
      distanceKm,
      etaSeconds: null,
      lat: nearbyEntry?.lat ?? profile.currentLatitude ?? null,
      lng: nearbyEntry?.lng ?? profile.currentLongitude ?? null,
    };
  });

  if (dispatchRuntimeConfig.rankingMode === 'DISTANCE_ETA') {
    candidates = await Promise.all(
      candidates.slice(0, 20).map(async (candidate) => {
        if (candidate.lat === null || candidate.lng === null) return candidate;
        try {
          const route = await getRouteData(
            candidate.lat,
            candidate.lng,
            input.ride.pickupLatitude,
            input.ride.pickupLongitude,
          );
          return { ...candidate, etaSeconds: route.durationSeconds };
        } catch {
          return candidate;
        }
      }),
    );
  }

  candidates.sort((a, b) => {
    if (a.distanceKm !== b.distanceKm) return a.distanceKm - b.distanceKm;
    if (a.etaSeconds !== null && b.etaSeconds !== null && a.etaSeconds !== b.etaSeconds) {
      return a.etaSeconds - b.etaSeconds;
    }
    return a.driverProfileId.localeCompare(b.driverProfileId);
  });

  return candidates;
};
