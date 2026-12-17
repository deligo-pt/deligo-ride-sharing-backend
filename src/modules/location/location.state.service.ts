import prisma, { type TransactionClient } from '../../config/db';
import type { NormalizedLocationUpdate } from './location.types';

export type StateUpdateRejectionReason = 'DUPLICATE_UPDATE' | 'OUT_OF_ORDER_UPDATE' | 'SEQUENCE_CONFLICT';

export interface StateUpdateRejection {
  accepted: false;
  reason: StateUpdateRejectionReason;
  existingReceivedAt: Date | null;
  existingRecordedAt: Date | null;
}

export interface StateUpdateSuccess {
  accepted: true;
  previousReceivedAt: Date | null;
  previousRecordedAt: Date | null;
}

export type StateUpdateResult = StateUpdateSuccess | StateUpdateRejection;

const coordinateSame = (lat1: number, lng1: number, lat2: number, lng2: number): boolean =>
  Math.abs(lat1 - lat2) < 1e-7 && Math.abs(lng1 - lng2) < 1e-7;

/**
 * Ordering/duplicate rules (§7.2, §7.3, §7.5). The timestamp must never regress. A sequence number
 * is a counter the Driver app keeps per tracking session, so it is compared only between updates of
 * the same `sessionId`: an app that restarts or is reinstalled counts from the start again. A newer
 * update without a `sessionId` is ordered by its timestamp alone. Equal timestamp + equal
 * sequence/coordinate is a duplicate; equal timestamp with conflicting coordinates/sequence is
 * rejected.
 */
export const classifyIncomingOrder = (
  existing: {
    recordedAt: Date;
    receivedAt: Date;
    sequence: number | null;
    sessionId: string | null;
    latitude: number;
    longitude: number;
  },
  incoming: NormalizedLocationUpdate,
): StateUpdateRejectionReason | null => {
  const incomingTs = incoming.recordedAt.getTime();
  const existingTs = existing.recordedAt.getTime();

  if (incomingTs < existingTs) return 'OUT_OF_ORDER_UPDATE';

  if (incomingTs === existingTs) {
    // Two updates without a sessionId still use the sequence to break a timestamp tie.
    if (
      incoming.sessionId === existing.sessionId &&
      incoming.sequence !== null &&
      existing.sequence !== null
    ) {
      if (incoming.sequence < existing.sequence) return 'SEQUENCE_CONFLICT';
      if (incoming.sequence === existing.sequence) {
        return coordinateSame(incoming.latitude, incoming.longitude, existing.latitude, existing.longitude)
          ? 'DUPLICATE_UPDATE'
          : 'SEQUENCE_CONFLICT';
      }
    } else if (
      coordinateSame(incoming.latitude, incoming.longitude, existing.latitude, existing.longitude)
    ) {
      return 'DUPLICATE_UPDATE';
    } else {
      return 'OUT_OF_ORDER_UPDATE';
    }
  }

  if (
    incoming.sessionId !== null &&
    incoming.sessionId === existing.sessionId &&
    incoming.sequence !== null &&
    existing.sequence !== null &&
    incoming.sequence < existing.sequence
  ) {
    return 'SEQUENCE_CONFLICT';
  }

  return null;
};

export const LocationStateService = {
  async getState(driverProfileId: string) {
    return prisma.driverLocationState.findUnique({ where: { driverProfileId } });
  },

  /**
   * Serializes latest-location updates per Driver with a transaction advisory lock and applies the
   * ordering guard. A rejected update can never replace a newer valid location.
   */
  async persistValidatedLocation(
    driverProfileId: string,
    update: NormalizedLocationUpdate,
    options: { receivedAt: Date; rideId: string | null },
  ): Promise<StateUpdateResult> {
    return prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`location:driver:${driverProfileId}`}))`;
      const existing = await tx.driverLocationState.findUnique({
        where: { driverProfileId },
        select: {
          recordedAt: true,
          receivedAt: true,
          sequence: true,
          sessionId: true,
          latitude: true,
          longitude: true,
        },
      });

      if (existing) {
        const rejection = classifyIncomingOrder(existing, update);
        if (rejection) {
          return {
            accepted: false as const,
            reason: rejection,
            existingReceivedAt: existing.receivedAt,
            existingRecordedAt: existing.recordedAt,
          };
        }
      }

      await tx.driverLocationState.upsert({
        where: { driverProfileId },
        create: {
          driverProfileId,
          rideId: options.rideId,
          latitude: update.latitude,
          longitude: update.longitude,
          accuracy: update.accuracy,
          altitude: update.altitude,
          heading: update.heading,
          speed: update.speed,
          recordedAt: update.recordedAt,
          receivedAt: options.receivedAt,
          sequence: update.sequence,
          source: update.source,
          freshness: 'FRESH',
          deviceId: update.deviceId,
          sessionId: update.sessionId,
          staleAt: null,
        },
        update: {
          rideId: options.rideId,
          latitude: update.latitude,
          longitude: update.longitude,
          accuracy: update.accuracy,
          altitude: update.altitude,
          heading: update.heading,
          speed: update.speed,
          recordedAt: update.recordedAt,
          receivedAt: options.receivedAt,
          sequence: update.sequence,
          source: update.source,
          freshness: 'FRESH',
          deviceId: update.deviceId,
          sessionId: update.sessionId,
          staleAt: null,
        },
      });

      await tx.driverProfile.update({
        where: { id: driverProfileId },
        data: {
          currentLatitude: update.latitude,
          currentLongitude: update.longitude,
        },
      });

      return {
        accepted: true as const,
        previousReceivedAt: existing?.receivedAt ?? null,
        previousRecordedAt: existing?.recordedAt ?? null,
      };
    });
  },

  async markStale(driverProfileId: string, staleAt: Date): Promise<boolean> {
    const updated = await prisma.driverLocationState.updateMany({
      where: { driverProfileId, freshness: 'FRESH' },
      data: { freshness: 'STALE', staleAt },
    });
    return updated.count > 0;
  },

  async findStaleCandidates(cutoff: Date, limit = 500) {
    return prisma.driverLocationState.findMany({
      where: { freshness: 'FRESH', receivedAt: { lt: cutoff } },
      orderBy: { receivedAt: 'asc' },
      take: limit,
      select: {
        driverProfileId: true,
        receivedAt: true,
        rideId: true,
        sequence: true,
      },
    });
  },

  async markAllStaleWithoutDriver(): Promise<void> {
    // Reserved for future reconciliation; kept intentionally empty.
  },
};

export type TransactionDb = TransactionClient;
