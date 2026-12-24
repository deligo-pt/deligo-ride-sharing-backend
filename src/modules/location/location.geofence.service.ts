import type { GeofenceStatus } from '@prisma/client';
import prisma from '../../config/db';
import { redis } from '../../utils/redis';
import { haversineDistanceMeters } from '../../utils/geo.utils';
import { loadLocationConfig } from './location.config';
import { LocationCacheKeys } from './location.constant';
import { LocationErrors } from './location.errors';
import { publishLocationEvent } from './location.events';
import { LocationMetrics } from './location.observability';
import type { GeofenceInput } from './location.types';

export interface GeofenceVerificationResult {
  verified: boolean;
  distanceMeters: number | null;
  radiusMeters: number;
  locationFresh: boolean;
  accuracyAccepted: boolean;
  verifiedAt: string;
}

export interface GeofenceVerificationDetail extends GeofenceVerificationResult {
  /** False when only a point sent with the request was checked. That alone is not evidence. */
  tracked: boolean;
  reason:
    | 'VERIFIED'
    | 'LOCATION_UNAVAILABLE'
    | 'LOCATION_STALE'
    | 'ACCURACY_NOT_ACCEPTED'
    | 'OUTSIDE_GEOFENCE';
}

const validCoordinates = (lat: number, lng: number): boolean =>
  Number.isFinite(lat) &&
  Number.isFinite(lng) &&
  lat >= -90 &&
  lat <= 90 &&
  lng >= -180 &&
  lng <= 180;

/**
 * Part 15 §13 — geofence distance and pickup-arrival verification.
 *
 * The distance is always calculated by the backend from the Driver's latest validated location.
 * Part 15 returns a verification result only; it never changes Ride status.
 */
export const LocationGeofenceService = {
  async verifyPickupArrivalDetailed(input: {
    driverProfileId: string;
    pickupLatitude: number;
    pickupLongitude: number;
    rideId?: string | null;
    /**
     * Legacy compatibility for Part 13 callers that submit `{ lat, lng }` during arrival. It is
     * used only when no validated latest state exists; once a Driver has a validated location
     * state, a client-supplied point can never override or bypass freshness/accuracy checks.
     */
    fallbackLocation?: { lat: number; lng: number; accuracy?: number } | null;
  }): Promise<GeofenceVerificationDetail> {
    if (!validCoordinates(input.pickupLatitude, input.pickupLongitude)) {
      throw LocationErrors.invalidPickup();
    }
    const config = await loadLocationConfig();
    const verifiedAt = new Date().toISOString();
    const radiusMeters = config.arrivalDistanceMeters;
    const stored = await prisma.driverLocationState.findUnique({
      where: { driverProfileId: input.driverProfileId },
      select: {
        latitude: true,
        longitude: true,
        accuracy: true,
        freshness: true,
        receivedAt: true,
      },
    });
    const fallback =
      input.fallbackLocation && validCoordinates(input.fallbackLocation.lat, input.fallbackLocation.lng)
        ? input.fallbackLocation
        : null;
    const state =
      stored ??
      (fallback
        ? {
            latitude: fallback.lat,
            longitude: fallback.lng,
            accuracy: fallback.accuracy ?? config.accuracyMaxMeters,
            freshness: 'FRESH' as const,
            receivedAt: new Date(),
          }
        : null);

    if (!state) {
      LocationMetrics.increment('geofenceVerificationFailures');
      return {
        verified: false,
        distanceMeters: null,
        radiusMeters,
        locationFresh: false,
        accuracyAccepted: false,
        verifiedAt,
        tracked: false,
        reason: 'LOCATION_UNAVAILABLE',
      };
    }

    const ageMs = Date.now() - state.receivedAt.getTime();
    const locationFresh =
      state.freshness === 'FRESH' && ageMs <= config.updateMaxAgeSeconds * 1_000;
    const accuracyAccepted = state.accuracy > 0 && state.accuracy <= config.accuracyMaxMeters;
    const storedDistanceMeters = haversineDistanceMeters(
      state.latitude,
      state.longitude,
      input.pickupLatitude,
      input.pickupLongitude,
    );
    // When a legacy arrival body carries its own point alongside a validated latest state, the
    // backend still checks that claimed point against the pickup radius. Neither the stored state
    // nor the client point can override the other: both must be inside the geofence to verify.
    const fallbackDistanceMeters =
      stored && fallback
        ? haversineDistanceMeters(
            fallback.lat,
            fallback.lng,
            input.pickupLatitude,
            input.pickupLongitude,
          )
        : 0;
    const distanceMeters = Math.round(Math.max(storedDistanceMeters, fallbackDistanceMeters) * 100) / 100;

    let reason: GeofenceVerificationDetail['reason'] = 'VERIFIED';
    if (!locationFresh) reason = 'LOCATION_STALE';
    else if (!accuracyAccepted) reason = 'ACCURACY_NOT_ACCEPTED';
    else if (distanceMeters > radiusMeters) reason = 'OUTSIDE_GEOFENCE';

    const verified = reason === 'VERIFIED';
    if (!verified) LocationMetrics.increment('geofenceVerificationFailures');

    return {
      verified,
      distanceMeters,
      radiusMeters,
      locationFresh,
      accuracyAccepted,
      verifiedAt,
      tracked: stored !== null,
      reason,
    };
  },

  /** Returns only the documented §13.3 response shape. */
  async verifyPickupArrival(input: {
    driverProfileId: string;
    pickupLatitude: number;
    pickupLongitude: number;
    rideId?: string | null;
    fallbackLocation?: { lat: number; lng: number; accuracy?: number } | null;
  }): Promise<GeofenceVerificationResult> {
    const detailed = await this.verifyPickupArrivalDetailed(input);
    const { reason: _reason, tracked: _tracked, ...result } = detailed;
    void _reason;
    void _tracked;
    return result;
  },

  /**
   * Evaluates configured geofences for an accepted update and emits entered/exited internal events.
   * Never changes Ride status.
   */
  async evaluateGeofences(input: {
    driverId: string;
    rideId?: string | null;
    latitude: number;
    longitude: number;
  }): Promise<{ entered: string[]; exited: string[] }> {
    const geofences = await prisma.geofence.findMany({
      where: { status: 'ACTIVE' },
      select: { id: true, centerLatitude: true, centerLongitude: true, radiusMeters: true },
    });
    if (geofences.length === 0) return { entered: [], exited: [] };

    const nowInside = new Set<string>();
    for (const fence of geofences) {
      const distance = haversineDistanceMeters(
        input.latitude,
        input.longitude,
        fence.centerLatitude,
        fence.centerLongitude,
      );
      if (distance <= fence.radiusMeters) nowInside.add(fence.id);
    }

    let previouslyInside = new Set<string>();
    try {
      const previous = await redis.smembers(LocationCacheKeys.geofenceState(input.driverId));
      previouslyInside = new Set(previous);
      const pipeline = redis.multi();
      pipeline.del(LocationCacheKeys.geofenceState(input.driverId));
      if (nowInside.size > 0) {
        pipeline.sadd(LocationCacheKeys.geofenceState(input.driverId), ...nowInside);
        pipeline.expire(LocationCacheKeys.geofenceState(input.driverId), 3_600);
      }
      await pipeline.exec();
    } catch {
      // Geofence state cache is optional; event evaluation still completes.
    }

    const entered = [...nowInside].filter((id) => !previouslyInside.has(id));
    const exited = [...previouslyInside].filter((id) => !nowInside.has(id));

    for (const geofenceId of entered) {
      await publishLocationEvent({
        eventName: 'location.geofence.entered',
        aggregateType: 'GEOFENCE',
        aggregateId: geofenceId,
        payload: {
          geofenceId,
          driverId: input.driverId,
          rideId: input.rideId ?? null,
        },
      });
    }
    for (const geofenceId of exited) {
      await publishLocationEvent({
        eventName: 'location.geofence.exited',
        aggregateType: 'GEOFENCE',
        aggregateId: geofenceId,
        payload: {
          geofenceId,
          driverId: input.driverId,
          rideId: input.rideId ?? null,
        },
      });
    }
    if (entered.length + exited.length > 0) {
      LocationMetrics.increment('geofenceEvents', entered.length + exited.length);
    }
    return { entered, exited };
  },

  async listGeofences(options: { status?: GeofenceStatus; page?: number; limit?: number } = {}) {
    const page = options.page ?? 1;
    const limit = options.limit ?? 50;
    const where = options.status ? { status: options.status } : {};
    const [rows, total] = await prisma.$transaction([
      prisma.geofence.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.geofence.count({ where }),
    ]);
    return { rows, total };
  },

  async createGeofence(input: GeofenceInput) {
    if (
      !validCoordinates(input.centerLatitude, input.centerLongitude) ||
      !Number.isFinite(input.radiusMeters) ||
      input.radiusMeters <= 0
    ) {
      throw LocationErrors.invalidGeofence();
    }
    return prisma.geofence.create({
      data: {
        name: input.name,
        centerLatitude: input.centerLatitude,
        centerLongitude: input.centerLongitude,
        radiusMeters: input.radiusMeters,
        type: input.type ?? 'OPERATIONAL_AREA',
        status: input.status ?? 'ACTIVE',
        serviceArea: input.serviceArea ?? null,
        metadata: (input.metadata ?? null) as never,
      },
    });
  },

  async updateGeofence(geofenceId: string, input: Partial<GeofenceInput>) {
    const existing = await prisma.geofence.findUnique({ where: { id: geofenceId } });
    if (!existing) throw LocationErrors.geofenceNotFound();
    const centerLat = input.centerLatitude ?? existing.centerLatitude;
    const centerLng = input.centerLongitude ?? existing.centerLongitude;
    const radius = input.radiusMeters ?? existing.radiusMeters;
    if (!validCoordinates(centerLat, centerLng) || !Number.isFinite(radius) || radius <= 0) {
      throw LocationErrors.invalidGeofence();
    }
    return prisma.geofence.update({
      where: { id: geofenceId },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.centerLatitude !== undefined ? { centerLatitude: centerLat } : {}),
        ...(input.centerLongitude !== undefined ? { centerLongitude: centerLng } : {}),
        ...(input.radiusMeters !== undefined ? { radiusMeters: radius } : {}),
        ...(input.type !== undefined ? { type: input.type } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(input.serviceArea !== undefined ? { serviceArea: input.serviceArea } : {}),
        ...(input.metadata !== undefined ? { metadata: input.metadata as never } : {}),
      },
    });
  },
};
