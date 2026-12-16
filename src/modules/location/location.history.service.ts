import { createHash } from 'node:crypto';
import prisma from '../../config/db';
import { redis } from '../../utils/redis';
import { enqueueLocationHistoryRetry } from '../../queues/location-history.queue';
import { LocationCacheKeys } from './location.constant';
import { LocationMetrics, logLocation } from './location.observability';
import type { LocationRuntimeConfig } from './location.config';
import type { NormalizedLocationUpdate } from './location.types';

export interface HistoryRecordInput {
  driverId: string;
  rideId: string | null;
  update: NormalizedLocationUpdate;
  receivedAt: Date;
}

export const buildHistoryDedupeKey = (input: HistoryRecordInput): string =>
  createHash('sha256')
    .update(
      [
        input.driverId,
        input.rideId ?? '',
        input.update.recordedAt.toISOString(),
        input.update.sequence ?? '',
        input.update.latitude.toFixed(7),
        input.update.longitude.toFixed(7),
        input.update.source,
      ].join('|'),
    )
    .digest('hex');

const shouldPersistByStrategy = async (
  input: HistoryRecordInput,
  config: LocationRuntimeConfig,
): Promise<boolean> => {
  const strategy = config.historyStorageStrategy;
  if (strategy === 'OFF') return false;
  if (strategy === 'RIDE_ONLY') return input.rideId !== null;
  if (strategy === 'ALL_VALID') return true;

  // SAMPLED: at most one record per configured interval per Driver. If Redis is unavailable, fall
  // back to persisting rather than silently losing the sample.
  try {
    const result = await redis.set(
      LocationCacheKeys.historySample(input.driverId),
      String(Date.now()),
      'EX',
      Math.max(1, config.historySampleIntervalSeconds),
      'NX',
    );
    return result === 'OK';
  } catch {
    return true;
  }
};

export const LocationHistoryService = {
  async persist(input: HistoryRecordInput): Promise<boolean> {
    const dedupeKey = buildHistoryDedupeKey(input);
    try {
      const result = await prisma.driverLocationHistory.createMany({
        data: [
          {
            driverProfileId: input.driverId,
            rideId: input.rideId,
            latitude: input.update.latitude,
            longitude: input.update.longitude,
            accuracy: input.update.accuracy,
            altitude: input.update.altitude,
            heading: input.update.heading,
            speed: input.update.speed,
            recordedAt: input.update.recordedAt,
            receivedAt: input.receivedAt,
            sequence: input.update.sequence,
            source: input.update.source,
            deviceId: input.update.deviceId,
            sessionId: input.update.sessionId,
            dedupeKey,
          },
        ],
        skipDuplicates: true,
      });
      if (result.count > 0) LocationMetrics.increment('historyRecordsWritten', result.count);
      return result.count > 0;
    } catch (err) {
      LocationMetrics.increment('historyWriteFailures');
      logLocation('error', {
        operation: 'history:persist',
        driverId: input.driverId,
        rideId: input.rideId,
        code: 'LOCATION_HISTORY_WRITE_FAILED',
        metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
      });
      // Recoverable retry via the existing BullMQ infrastructure; the retry worker calls persist
      // again with the same dedupe key, so a duplicate can never be written.
      try {
        await enqueueLocationHistoryRetry({
          driverId: input.driverId,
          rideId: input.rideId,
          latitude: input.update.latitude,
          longitude: input.update.longitude,
          accuracy: input.update.accuracy,
          altitude: input.update.altitude,
          heading: input.update.heading,
          speed: input.update.speed,
          recordedAt: input.update.recordedAt.toISOString(),
          receivedAt: input.receivedAt.toISOString(),
          sequence: input.update.sequence,
          source: input.update.source,
          deviceId: input.update.deviceId,
          sessionId: input.update.sessionId,
        });
      } catch {
        // The metric/log already records the failure; a later reconciliation can retry.
      }
      return false;
    }
  },

  async recordIfNeeded(input: HistoryRecordInput, config: LocationRuntimeConfig): Promise<boolean> {
    const allowed = await shouldPersistByStrategy(input, config);
    if (!allowed) return false;
    return this.persist(input);
  },

  async cleanupExpired(options: {
    now?: Date;
    retentionDays: number;
    batchSize?: number;
  }): Promise<number> {
    const now = options.now ?? new Date();
    const cutoff = new Date(now.getTime() - options.retentionDays * 86_400_000);
    const batchSize = Math.max(1, Math.min(10_000, options.batchSize ?? 1_000));
    let total = 0;
    for (;;) {
      const rows = await prisma.driverLocationHistory.findMany({
        where: { receivedAt: { lt: cutoff } },
        orderBy: { receivedAt: 'asc' },
        take: batchSize,
        select: { id: true },
      });
      if (rows.length === 0) break;
      const deleted = await prisma.driverLocationHistory.deleteMany({
        where: { id: { in: rows.map((row) => row.id) }, receivedAt: { lt: cutoff } },
      });
      total += deleted.count;
      LocationMetrics.increment('historyRecordsDeleted', deleted.count);
      if (rows.length < batchSize) break;
    }
    return total;
  },

  async getDriverHistory(driverProfileId: string, options: { take?: number } = {}) {
    return prisma.driverLocationHistory.findMany({
      where: { driverProfileId },
      orderBy: { recordedAt: 'desc' },
      take: options.take ?? 50,
    });
  },

  dedupeKeyForJob(job: {
    driverId: string;
    rideId: string | null;
    latitude: number;
    longitude: number;
    accuracy: number;
    recordedAt: string;
    receivedAt: string;
    sequence: number | null;
    source: string;
  }): string {
    return buildHistoryDedupeKey({
      driverId: job.driverId,
      rideId: job.rideId,
      receivedAt: new Date(job.receivedAt),
      update: {
        latitude: job.latitude,
        longitude: job.longitude,
        accuracy: job.accuracy,
        altitude: null,
        heading: null,
        speed: null,
        recordedAt: new Date(job.recordedAt),
        sequence: job.sequence,
        source: job.source as never,
        deviceId: null,
        sessionId: null,
      },
    });
  },

  async historyForDriver(
    driverProfileId: string,
    query: {
      page: number;
      limit: number;
      rideId?: string;
      fromDate?: string;
      toDate?: string;
    },
  ) {
    const where = {
      driverProfileId,
      ...(query.rideId ? { rideId: query.rideId } : {}),
      ...(query.fromDate || query.toDate
        ? {
            recordedAt: {
              ...(query.fromDate ? { gte: new Date(query.fromDate) } : {}),
              ...(query.toDate ? { lte: new Date(query.toDate) } : {}),
            },
          }
        : {}),
    };
    const [rows, total] = await prisma.$transaction([
      prisma.driverLocationHistory.findMany({
        where,
        orderBy: [{ recordedAt: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      prisma.driverLocationHistory.count({ where }),
    ]);
    return { rows, total };
  },
};
