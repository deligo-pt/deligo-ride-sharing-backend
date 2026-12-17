import { redis } from '../../utils/redis';
import { LocationCacheKeys } from './location.constant';
import type {
  CachedLocationPayload,
  LocationFreshnessMeta,
  NormalizedLocationUpdate,
} from './location.types';
import type { LocationRuntimeConfig } from './location.config';

/**
 * Atomic compare-and-set so concurrent updates (HTTP + Socket.IO, or two API instances) can never
 * overwrite a newer validated location with an older one. Lexicographic comparison uses the epoch
 * milliseconds stored alongside the public timestamp fields.
 */
const WRITE_LATEST_LUA = `
local existing = redis.call('GET', KEYS[1])
if existing then
  local ok, cur = pcall(cjson.decode, existing)
  if ok and cur then
    local incomingTs = tonumber(ARGV[1])
    local incomingRecv = tonumber(ARGV[2])
    local currentTs = tonumber(cur.deviceTimestampMs or 0)
    local currentRecv = tonumber(cur.receivedAtMs or 0)
    if currentTs > incomingTs or (currentTs == incomingTs and currentRecv > incomingRecv) then
      return 0
    end
  end
end
redis.call('SET', KEYS[1], ARGV[3], 'EX', tonumber(ARGV[5]))
redis.call('SET', KEYS[2], ARGV[4], 'EX', tonumber(ARGV[5]))
return 1
`;

export interface CachedLocationRead {
  location: CachedLocationPayload | null;
  meta: LocationFreshnessMeta | null;
  fresh: boolean;
}

const safeParse = <T>(raw: string | null): T | null => {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
};

export const LocationCacheService = {
  async writeLatest(
    driverId: string,
    update: NormalizedLocationUpdate,
    options: {
      config: LocationRuntimeConfig;
      receivedAt?: Date;
      rideId?: string | null;
      accuracyAccepted?: boolean;
    },
  ): Promise<{ cacheUpdated: boolean; meta: LocationFreshnessMeta; payload: CachedLocationPayload }> {
    const receivedAt = options.receivedAt ?? new Date();
    const ttlSeconds = Math.max(1, Math.ceil(options.config.cacheTtlSeconds));
    const freshUntil = new Date(
      Math.min(
        receivedAt.getTime() + options.config.updateMaxAgeSeconds * 1000,
        receivedAt.getTime() + ttlSeconds * 1000,
      ),
    );

    const payload: CachedLocationPayload = {
      driverId,
      latitude: update.latitude,
      longitude: update.longitude,
      lat: update.latitude,
      lng: update.longitude,
      accuracy: update.accuracy,
      altitude: update.altitude,
      heading: update.heading,
      speed: update.speed,
      deviceTimestamp: update.recordedAt.toISOString(),
      receivedAt: receivedAt.toISOString(),
      updatedAt: receivedAt.toISOString(),
      deviceTimestampMs: update.recordedAt.getTime(),
      receivedAtMs: receivedAt.getTime(),
      sequence: update.sequence,
      source: update.source,
      rideId: options.rideId ?? null,
      accuracyAccepted: options.accuracyAccepted ?? true,
    };
    const meta: LocationFreshnessMeta = {
      status: 'FRESH',
      receivedAt: receivedAt.toISOString(),
      freshUntil: freshUntil.toISOString(),
      storedAt: new Date().toISOString(),
      sequence: update.sequence,
      accuracyAccepted: options.accuracyAccepted ?? true,
      rideId: options.rideId ?? null,
    };

    const result = await redis.eval(
      WRITE_LATEST_LUA,
      2,
      LocationCacheKeys.latest(driverId),
      LocationCacheKeys.meta(driverId),
      String(payload.deviceTimestampMs),
      String(payload.receivedAtMs),
      JSON.stringify(payload),
      JSON.stringify(meta),
      String(ttlSeconds),
    );
    return { cacheUpdated: Number(result) === 1, meta, payload };
  },

  async readLatest(
    driverId: string,
    config?: Pick<LocationRuntimeConfig, 'updateMaxAgeSeconds' | 'cacheTtlSeconds'>,
  ): Promise<CachedLocationRead> {
    const [rawLocation, rawMeta] = await redis.mget(
      LocationCacheKeys.latest(driverId),
      LocationCacheKeys.meta(driverId),
    );
    const location = safeParse<CachedLocationPayload>(rawLocation);
    const meta = safeParse<LocationFreshnessMeta>(rawMeta);
    if (!location) return { location: null, meta, fresh: false };

    const receivedAtMs =
      typeof location.receivedAtMs === 'number'
        ? location.receivedAtMs
        : Date.parse(location.receivedAt ?? location.updatedAt ?? '');
    const maxAgeMs = config ? config.updateMaxAgeSeconds * 1000 : null;
    const ageOk =
      Number.isFinite(receivedAtMs) &&
      (maxAgeMs === null ? true : Date.now() - receivedAtMs <= maxAgeMs);
    const metaOk =
      meta !== null && meta.status === 'FRESH' && Date.parse(meta.freshUntil) > Date.now();
    return { location, meta, fresh: Boolean(ageOk && metaOk) };
  },

  async markStale(driverId: string, reason: string): Promise<void> {
    const [, rawMeta] = await redis.mget(LocationCacheKeys.latest(driverId), LocationCacheKeys.meta(driverId));
    const meta = safeParse<LocationFreshnessMeta>(rawMeta);
    const now = new Date().toISOString();
    const staleMeta: LocationFreshnessMeta = {
      status: 'STALE',
      receivedAt: meta?.receivedAt ?? now,
      freshUntil: meta?.freshUntil ?? now,
      storedAt: meta?.storedAt ?? now,
      sequence: meta?.sequence ?? null,
      accuracyAccepted: meta?.accuracyAccepted ?? false,
      rideId: meta?.rideId ?? null,
    };
    const ttl = await redis.pttl(LocationCacheKeys.latest(driverId));
    const seconds = ttl > 0 ? Math.ceil(ttl / 1000) : 1;
    await redis.set(LocationCacheKeys.meta(driverId), JSON.stringify({ ...staleMeta, reason }), 'EX', seconds);
  },

  async clearRideTracking(rideId: string): Promise<void> {
    await redis.del(
      LocationCacheKeys.rideTracking(rideId),
      LocationCacheKeys.rideParticipants(rideId),
      LocationCacheKeys.rideLocation(rideId),
    );
  },

  async getRideTrackingRaw(rideId: string): Promise<string | null> {
    return redis.get(LocationCacheKeys.rideTracking(rideId));
  },
};
