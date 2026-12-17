import { asDriverId } from '../../types/identity';
import prisma from '../../config/db';
import { DriverAvailabilityService, redis } from '../../utils/redis';
import { NotificationService } from '../notification/notification.service';
import { DispatchLocationIntegration } from '../dispatch/dispatch.location.integration';
import { loadLocationConfig, locationMaintenanceConfig } from './location.config';
import { LocationCacheKeys, TRACKING_ROOM_PREFIXES } from './location.constant';
import { LocationCacheService } from './location.cache.service';
import { LocationStateService } from './location.state.service';
import { LocationHistoryService } from './location.history.service';
import { LocationTrackingService } from './location.tracking.service';
import { publishLocationEvent } from './location.events';
import { LocationMetrics, logLocation } from './location.observability';

export interface LocationMaintenanceResult {
  staleDriversMarked: number;
  sessionsClosed: number;
  cacheEntriesRebuilt: number;
  trackingKeysRebuilt: number;
  orphanedTrackingKeysRemoved: number;
  historyRecordsDeleted: number;
  redisAvailable: boolean;
  workerErrors: number;
}

export const runLocationMaintenance = async (
  options: { now?: Date; limit?: number } = {},
): Promise<LocationMaintenanceResult> => {
  const now = options.now ?? new Date();
  const limit = Math.max(1, options.limit ?? 500);
  const config = await loadLocationConfig();
  let workerErrors = 0;
  let staleDriversMarked = 0;
  let sessionsClosed = 0;
  let cacheEntriesRebuilt = 0;
  let trackingKeysRebuilt = 0;
  let orphanedTrackingKeysRemoved = 0;
  let historyRecordsDeleted = 0;
  let redisAvailable = true;

  const emitStaleSocket = (driverId: string, staleAt: Date): void => {
    const io = NotificationService.getIo();
    if (!io) return;
    try {
      io.to(TRACKING_ROOM_PREFIXES.driver(driverId)).emit('driver:location:status', {
        driverId,
        trackingEnabled: true,
        trackingStatus: 'OFFLINE',
        online: false,
        activeRideId: null,
        activeTrackingSessionId: null,
        freshness: 'STALE',
        stale: true,
        lastUpdatedAt: staleAt.toISOString(),
        updateIntervalSeconds: null,
      });
    } catch {
      // Socket status is best effort; the outbox event and metrics are authoritative.
    }
  };

  // 1. Stale location detection — never extends freshness, notifies Part 14 so stale Drivers are
  // excluded from dispatch discovery.
  try {
    const cutoff = new Date(now.getTime() - config.updateMaxAgeSeconds * 1_000);
    const staleCandidates = await LocationStateService.findStaleCandidates(cutoff, limit);
    for (const candidate of staleCandidates) {
      try {
        const changed = await LocationStateService.markStale(candidate.driverProfileId, now);
        if (!changed) continue;
        staleDriversMarked += 1;
        LocationMetrics.increment('staleDriversMarked');
        const driverId = asDriverId(candidate.driverProfileId);
        await DispatchLocationIntegration.onDriverLocationStale(driverId).catch((err: unknown) => {
          LocationMetrics.increment('geoIntegrationFailures');
          logLocation('warn', {
            operation: 'maintenance:part14-stale',
            driverId: candidate.driverProfileId,
            rideId: candidate.rideId,
            code: 'LOCATION_GEO_INTEGRATION_FAILED',
            metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
          });
        });
        await LocationCacheService.markStale(candidate.driverProfileId, 'FRESHNESS_EXPIRED').catch(
          () => undefined,
        );
        await publishLocationEvent({
          eventName: 'driver.location.stale',
          aggregateType: 'DRIVER',
          aggregateId: candidate.driverProfileId,
          payload: {
            driverId: candidate.driverProfileId,
            rideId: candidate.rideId,
            staleAt: now.toISOString(),
            receivedAt: candidate.receivedAt.toISOString(),
          },
        });
        emitStaleSocket(candidate.driverProfileId, now);
      } catch (err) {
        workerErrors += 1;
        LocationMetrics.increment('backgroundJobFailures');
        logLocation('error', {
          operation: 'maintenance:mark-stale',
          driverId: candidate.driverProfileId,
          code: 'LOCATION_MAINTENANCE_ERROR',
          metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
        });
      }
    }
  } catch (err) {
    workerErrors += 1;
    LocationMetrics.increment('backgroundJobFailures');
    logLocation('error', {
      operation: 'maintenance:stale-scan',
      code: 'LOCATION_MAINTENANCE_ERROR',
      metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
    });
  }

  // 2. Tracking session cleanup: close sessions for terminal/mismatched Rides and revoke access.
  try {
    const activeSessions = await prisma.rideTrackingSession.findMany({
      where: { status: 'ACTIVE' },
      orderBy: { startedAt: 'asc' },
      take: limit,
      select: { id: true, rideId: true },
    });
    for (const session of activeSessions) {
      try {
        const current = await LocationTrackingService.syncSessionForRideId(session.rideId);
        if (!current || current.id !== session.id) sessionsClosed += 1;
      } catch (err) {
        workerErrors += 1;
        LocationMetrics.increment('trackingSessionFailures');
        logLocation('warn', {
          operation: 'maintenance:tracking-session',
          rideId: session.rideId,
          sessionId: session.id,
          code: 'TRACKING_SESSION_CLEANUP_FAILED',
          metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
        });
      }
    }
  } catch (err) {
    workerErrors += 1;
    LocationMetrics.increment('backgroundJobFailures');
    logLocation('error', {
      operation: 'maintenance:session-cleanup',
      code: 'LOCATION_MAINTENANCE_ERROR',
      metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
    });
  }

  // 3. Redis reconciliation. A Redis outage is detected and reported; nothing is falsely extended.
  try {
    await redis.ping();
  } catch (err) {
    redisAvailable = false;
    workerErrors += 1;
    LocationMetrics.increment('reconciliationFailures');
    logLocation('warn', {
      operation: 'maintenance:redis-ping',
      code: 'LOCATION_REDIS_UNAVAILABLE',
      metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
    });
  }

  if (redisAvailable) {
    try {
      const freshStates = await prisma.driverLocationState.findMany({
        where: { freshness: 'FRESH' },
        orderBy: { receivedAt: 'asc' },
        take: limit,
        include: { driverProfile: { select: { isAvailable: true, isDeleted: true } } },
      });
      for (const state of freshStates) {
        try {
          const freshUntilMs = state.receivedAt.getTime() + config.updateMaxAgeSeconds * 1_000;
          const remainingMs = freshUntilMs - now.getTime();
          if (remainingMs <= 0) {
            const changed = await LocationStateService.markStale(state.driverProfileId, now);
            if (changed) {
              staleDriversMarked += 1;
              LocationMetrics.increment('staleDriversMarked');
              await DispatchLocationIntegration.onDriverLocationStale(
                asDriverId(state.driverProfileId),
              ).catch(() => undefined);
              await publishLocationEvent({
                eventName: 'driver.location.stale',
                aggregateType: 'DRIVER',
                aggregateId: state.driverProfileId,
                payload: {
                  driverId: state.driverProfileId,
                  rideId: state.rideId,
                  staleAt: now.toISOString(),
                  receivedAt: state.receivedAt.toISOString(),
                },
              });
            }
            continue;
          }
          const remainingTtlSeconds = Math.max(
            1,
            Math.min(
              config.cacheTtlSeconds,
              Math.ceil(remainingMs / 1_000),
            ),
          );
          const cached = await LocationCacheService.readLatest(state.driverProfileId, config);
          const cachedMatchesState =
            cached.location !== null &&
            cached.location.receivedAt === state.receivedAt.toISOString() &&
            (cached.location.sequence ?? null) === state.sequence &&
            cached.location.latitude === state.latitude &&
            cached.location.longitude === state.longitude;
          if (!cached.location || !cached.fresh || !cachedMatchesState) {
            const remainingConfig = {
              ...config,
              cacheTtlSeconds: Math.max(1, remainingTtlSeconds),
            };
            const result = await LocationCacheService.writeLatest(
              state.driverProfileId,
              {
                latitude: state.latitude,
                longitude: state.longitude,
                accuracy: state.accuracy,
                altitude: state.altitude,
                heading: state.heading,
                speed: state.speed,
                recordedAt: state.recordedAt,
                sequence: state.sequence,
                source: state.source,
                deviceId: state.deviceId,
                sessionId: state.sessionId,
              },
              {
                config: remainingConfig,
                receivedAt: state.receivedAt,
                rideId: state.rideId,
                accuracyAccepted: true,
              },
            );
            if (result.cacheUpdated) {
              cacheEntriesRebuilt += 1;
              LocationMetrics.increment('cacheEntriesRebuilt');
            }
          }
          const online =
            !state.driverProfile.isDeleted &&
            (state.driverProfile.isAvailable ||
              (await DriverAvailabilityService.isAvailable(
                asDriverId(state.driverProfileId),
              ).catch(() => false)));
          if (online) {
            await DispatchLocationIntegration.reconcileOnlinePresence(
              asDriverId(state.driverProfileId),
              state.longitude,
              state.latitude,
              remainingTtlSeconds,
            ).catch(() => undefined);
          } else {
            // Active-Ride tracking may keep a fresh location while the Driver is offline for new
            // dispatch; reconciliation must never re-index an offline Driver in Part 14 GEO.
            await DispatchLocationIntegration.onDriverLocationStale(
              asDriverId(state.driverProfileId),
            ).catch(() => undefined);
          }
        } catch (err) {
          workerErrors += 1;
          LocationMetrics.increment('reconciliationFailures');
          logLocation('warn', {
            operation: 'maintenance:reconcile-state',
            driverId: state.driverProfileId,
            code: 'LOCATION_RECONCILIATION_FAILED',
            metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
          });
        }
      }

      const activeSessions = await prisma.rideTrackingSession.findMany({
        where: { status: 'ACTIVE' },
        take: limit,
        select: { rideId: true },
      });
      for (const session of activeSessions) {
        try {
          const exists = await redis.exists(LocationCacheKeys.rideTracking(session.rideId));
          if (exists === 0) {
            const current = await LocationTrackingService.syncSessionForRideId(session.rideId);
            if (current) trackingKeysRebuilt += 1;
          }
        } catch (err) {
          workerErrors += 1;
          LocationMetrics.increment('reconciliationFailures');
          logLocation('warn', {
            operation: 'maintenance:reconcile-tracking',
            rideId: session.rideId,
            code: 'LOCATION_RECONCILIATION_FAILED',
            metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
          });
        }
      }

      orphanedTrackingKeysRemoved = await LocationTrackingService.cleanupOrphanedRideKeys();
      // Ensure stale metadata never lingers on a cache entry that DB marked stale.
      const staleStates = await prisma.driverLocationState.findMany({
        where: { freshness: 'STALE' },
        take: limit,
        select: { driverProfileId: true },
      });
      for (const state of staleStates) {
        await LocationCacheService.markStale(state.driverProfileId, 'FRESHNESS_EXPIRED').catch(
          () => undefined,
        );
        await DispatchLocationIntegration.onDriverLocationStale(
          asDriverId(state.driverProfileId),
        ).catch(() => undefined);
      }
    } catch (err) {
      workerErrors += 1;
      redisAvailable = false;
      LocationMetrics.increment('reconciliationFailures');
      logLocation('error', {
        operation: 'maintenance:reconcile',
        code: 'LOCATION_RECONCILIATION_FAILED',
        metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
      });
    }
  }

  // 4. Retention cleanup (Part 27 DataRetentionPolicy seam). Runs even when Redis is down.
  try {
    historyRecordsDeleted = await LocationHistoryService.cleanupExpired({
      now,
      retentionDays: locationMaintenanceConfig.historyRetentionDays,
      batchSize: locationMaintenanceConfig.historyCleanupBatchSize,
    });
  } catch (err) {
    workerErrors += 1;
    LocationMetrics.increment('backgroundJobFailures');
    logLocation('error', {
      operation: 'maintenance:history-retention',
      code: 'LOCATION_HISTORY_RETENTION_FAILED',
      metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
    });
  }

  return {
    staleDriversMarked,
    sessionsClosed,
    cacheEntriesRebuilt,
    trackingKeysRebuilt,
    orphanedTrackingKeysRemoved,
    historyRecordsDeleted,
    redisAvailable,
    workerErrors,
  };
};
