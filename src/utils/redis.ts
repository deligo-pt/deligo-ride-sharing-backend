import Redis from 'ioredis';
import { config } from '../config';

const redis = new Redis(config.redis.url, {
  lazyConnect: false,
  maxRetriesPerRequest: 3,
});

redis.on('connect', () => {
  console.info('✅ Redis connected');
});

redis.on('error', (err: Error) => {
  console.error('❌ Redis connection error:', err.message);
});

const ACTIVE_DRIVERS_KEY = 'active_drivers';
const DRIVER_AVAILABILITY_KEY_PREFIX = 'dispatch:driver:available';
const DRIVER_HEARTBEAT_KEY_PREFIX = 'dispatch:driver:heartbeat';
const DRIVER_LOCATION_KEY_PREFIX = 'driver:location';
const DRIVER_ACTIVE_RIDE_KEY_PREFIX = 'driver:active-ride';
const DISPATCH_RIDE_KEY_PREFIX = 'dispatch:ride';
const DISPATCH_OFFER_KEY_PREFIX = 'dispatch:offer';
const DISPATCH_DRIVER_OFFER_KEY_PREFIX = 'dispatch:driver-offer';
const DISPATCH_LOCK_KEY_PREFIX = 'dispatch:lock';

/**
 * Existing Part 10 convention is preserved (`active_drivers` GEO set + `dispatch:driver:*` keys);
 * the Part 14 logical key names are mapped onto it rather than creating a second presence scheme.
 */
export const DispatchKeys = {
  geoSet: ACTIVE_DRIVERS_KEY,
  driverAvailability: (driverId: string) => `${DRIVER_AVAILABILITY_KEY_PREFIX}:${driverId}`,
  driverHeartbeat: (driverId: string) => `${DRIVER_HEARTBEAT_KEY_PREFIX}:${driverId}`,
  driverLocation: (driverId: string) => `${DRIVER_LOCATION_KEY_PREFIX}:${driverId}`,
  driverActiveRide: (driverId: string) => `${DRIVER_ACTIVE_RIDE_KEY_PREFIX}:${driverId}`,
  ride: (rideId: string) => `${DISPATCH_RIDE_KEY_PREFIX}:${rideId}`,
  offer: (offerId: string) => `${DISPATCH_OFFER_KEY_PREFIX}:${offerId}`,
  driverOffer: (driverId: string) => `${DISPATCH_DRIVER_OFFER_KEY_PREFIX}:${driverId}`,
  lock: (rideId: string) => `${DISPATCH_LOCK_KEY_PREFIX}:${rideId}`,
} as const;

/** Exists only while a Driver keeps reporting a location. A geo entry without it is dead. */
export const driverHeartbeatKey = (driverId: string): string =>
  DispatchKeys.driverHeartbeat(driverId);

/** Explicit Redis availability record for a Driver (write-once-on-go-online, removed on offline). */
export const driverAvailabilityKey = (driverId: string): string =>
  DispatchKeys.driverAvailability(driverId);

export const driverLocationKey = (driverId: string): string =>
  DispatchKeys.driverLocation(driverId);

export interface DriverLocationRecord {
  lat: number;
  lng: number;
  updatedAt: string;
}

export interface NearbyDriverResult {
  driverId: string;
  distanceKm: number;
  lng: number | null;
  lat: number | null;
}

const locationFreshnessSeconds = (): number => Math.max(1, config.dispatch.locationFreshnessSeconds);
const availabilitySeconds = (): number => Math.max(1, config.dispatch.locationFreshnessSeconds);

export const LocationService = {
  async updateDriverLocation(
    driverId: string,
    lng: number,
    lat: number,
    options: { ttlSeconds?: number } = {},
  ): Promise<void> {
    const ttl = options.ttlSeconds ?? locationFreshnessSeconds();
    const now = new Date().toISOString();
    // Heartbeat and timestamped location first: a search between the writes must not treat the
    // Driver as stale.
    await redis.set(driverHeartbeatKey(driverId), now, 'EX', ttl);
    await redis.set(
      driverLocationKey(driverId),
      JSON.stringify({ lat, lng, updatedAt: now } satisfies DriverLocationRecord),
      'EX',
      ttl,
    );
    await redis.geoadd(ACTIVE_DRIVERS_KEY, lng, lat, driverId);
    await redis.expire(ACTIVE_DRIVERS_KEY, ttl);
  },

  async searchNearbyDrivers(
    lng: number,
    lat: number,
    radiusInKm: number = 5,
  ): Promise<NearbyDriverResult[]> {
    const results = (await redis.geosearch(
      ACTIVE_DRIVERS_KEY,
      'FROMLONLAT',
      lng,
      lat,
      'BYRADIUS',
      radiusInKm,
      'km',
      'ASC',
      'WITHDIST',
      'WITHCOORD',
    )) as Array<[string, string, [string, string]] | string>;

    const parsed: NearbyDriverResult[] = results.map((entry) => {
      if (Array.isArray(entry)) {
        const [driverId, distance, coord] = entry;
        return {
          driverId,
          distanceKm: Number(distance),
          lng: coord?.[0] !== undefined ? Number(coord[0]) : null,
          lat: coord?.[1] !== undefined ? Number(coord[1]) : null,
        };
      }
      return { driverId: entry, distanceKm: Number.NaN, lng: null, lat: null };
    });

    if (parsed.length === 0) return [];

    const heartbeats = await redis.mget(parsed.map((entry) => driverHeartbeatKey(entry.driverId)));
    const locations = await redis.mget(parsed.map((entry) => driverLocationKey(entry.driverId)));

    const stale: string[] = [];
    const fresh: NearbyDriverResult[] = [];
    parsed.forEach((entry, index) => {
      if (heartbeats[index] === null || locations[index] === null) {
        stale.push(entry.driverId);
        return;
      }
      fresh.push(entry);
    });
    if (stale.length > 0) await redis.zrem(ACTIVE_DRIVERS_KEY, ...stale);
    return fresh;
  },

  async findNearbyDrivers(lng: number, lat: number, radiusInKm: number = 5): Promise<string[]> {
    const nearby = await this.searchNearbyDrivers(lng, lat, radiusInKm);
    return nearby.map((entry) => entry.driverId);
  },

  /** Returns the timestamped location only when its freshness record is still alive. */
  async getDriverLocation(driverId: string): Promise<DriverLocationRecord | null> {
    const [heartbeat, raw] = await Promise.all([
      redis.get(driverHeartbeatKey(driverId)),
      redis.get(driverLocationKey(driverId)),
    ]);
    if (heartbeat === null || raw === null) return null;
    try {
      const parsed = JSON.parse(raw) as Partial<DriverLocationRecord>;
      if (
        typeof parsed.lat !== 'number' ||
        typeof parsed.lng !== 'number' ||
        typeof parsed.updatedAt !== 'string'
      ) {
        return null;
      }
      return { lat: parsed.lat, lng: parsed.lng, updatedAt: parsed.updatedAt };
    } catch {
      return null;
    }
  },

  /** Removes a Driver from the location/dispatch geo set. Idempotent: returns 0 if absent. */
  async removeDriver(driverId: string): Promise<number> {
    await redis.del(
      driverHeartbeatKey(driverId),
      driverLocationKey(driverId),
      DispatchKeys.driverActiveRide(driverId),
    );
    return redis.zrem(ACTIVE_DRIVERS_KEY, driverId);
  },

  async hasDriver(driverId: string): Promise<boolean> {
    const score = await redis.zscore(ACTIVE_DRIVERS_KEY, driverId);
    return score !== null;
  },

  /** Cleans GEO entries whose heartbeat/location TTL expired. Returns number of stale entries removed. */
  async cleanupStalePresence(): Promise<number> {
    const members = await redis.zrange(ACTIVE_DRIVERS_KEY, 0, -1);
    if (members.length === 0) return 0;
    const [heartbeats, locations] = await Promise.all([
      redis.mget(members.map(driverHeartbeatKey)),
      redis.mget(members.map(driverLocationKey)),
    ]);
    const stale = members.filter(
      (_, index) => heartbeats[index] === null || locations[index] === null,
    );
    if (stale.length > 0) await redis.zrem(ACTIVE_DRIVERS_KEY, ...stale);
    return stale.length;
  },
};

export const DriverAvailabilityService = {
  async markAvailable(driverId: string): Promise<void> {
    await redis.set(driverAvailabilityKey(driverId), '1', 'EX', availabilitySeconds());
  },

  async removeAvailability(driverId: string): Promise<number> {
    return redis.del(driverAvailabilityKey(driverId));
  },

  async isAvailable(driverId: string): Promise<boolean> {
    return (await redis.exists(driverAvailabilityKey(driverId))) === 1;
  },

  async hasFreshLocation(driverId: string): Promise<boolean> {
    const [heartbeat, location] = await Promise.all([
      redis.exists(driverHeartbeatKey(driverId)),
      redis.exists(driverLocationKey(driverId)),
    ]);
    return heartbeat === 1 && location === 1;
  },
};

export interface DispatchStateRemoval {
  removedLocation: boolean;
  removedAvailability: boolean;
  removedOfferCount?: number;
}

/**
 * Idempotently removes every Redis record that could make a Driver dispatchable (the
 * location/dispatch geo entry, timestamped location, heartbeat, availability and offer markers).
 * Safe to call repeatedly and for Drivers who are already absent: both operations are no-ops when
 * the record is missing.
 */
export const DispatchRedis = {
  async clear(driverId: string): Promise<DispatchStateRemoval> {
    const driverOfferKey = DispatchKeys.driverOffer(driverId);
    const offerIds = await redis.smembers(driverOfferKey).catch(() => [] as string[]);
    const [removedLocation, removedAvailability] = await Promise.all([
      LocationService.removeDriver(driverId),
      DriverAvailabilityService.removeAvailability(driverId),
      redis.del(driverOfferKey),
      offerIds.length > 0
        ? redis.del(...offerIds.map((offerId) => DispatchKeys.offer(offerId)))
        : Promise.resolve(0),
    ]);
    return {
      removedLocation: removedLocation > 0,
      removedAvailability: removedAvailability > 0,
      removedOfferCount: offerIds.length,
    };
  },

  async setActiveRide(driverId: string, rideId: string, ttlSeconds: number): Promise<void> {
    await redis.set(DispatchKeys.driverActiveRide(driverId), rideId, 'EX', Math.max(1, ttlSeconds));
  },

  async clearActiveRide(driverId: string): Promise<void> {
    await redis.del(DispatchKeys.driverActiveRide(driverId));
  },

  async setRideSession(rideId: string, sessionId: string, ttlSeconds: number): Promise<void> {
    await redis.set(DispatchKeys.ride(rideId), sessionId, 'EX', Math.max(1, ttlSeconds));
  },

  async clearRideSession(rideId: string): Promise<void> {
    await redis.del(DispatchKeys.ride(rideId));
  },

  async setOffer(
    offerId: string,
    driverProfileId: string,
    value: { rideId: string; expiresAt: string },
    ttlSeconds: number,
  ): Promise<void> {
    const ttl = Math.max(1, ttlSeconds);
    await Promise.all([
      redis.set(DispatchKeys.offer(offerId), JSON.stringify({ driverProfileId, ...value }), 'EX', ttl),
      redis.sadd(DispatchKeys.driverOffer(driverProfileId), offerId),
      redis.expire(DispatchKeys.driverOffer(driverProfileId), ttl),
    ]);
  },

  async clearOffer(offerId: string, driverProfileId?: string): Promise<void> {
    const tasks: Promise<unknown>[] = [redis.del(DispatchKeys.offer(offerId))];
    if (driverProfileId) {
      tasks.push(redis.srem(DispatchKeys.driverOffer(driverProfileId), offerId));
    }
    await Promise.all(tasks);
  },

  /** Best-effort orchestration lock; assignment safety still lives in PostgreSQL constraints. */
  async acquireLock(rideId: string, token: string, ttlMs: number): Promise<boolean> {
    const result = await redis.set(
      DispatchKeys.lock(rideId),
      token,
      'PX',
      Math.max(100, ttlMs),
      'NX',
    );
    return result === 'OK';
  },

  async releaseLock(rideId: string, token: string): Promise<void> {
    const script = `
      if redis.call("get", KEYS[1]) == ARGV[1] then
        return redis.call("del", KEYS[1])
      else
        return 0
      end
    `;
    await redis.eval(script, 1, DispatchKeys.lock(rideId), token).catch(() => undefined);
  },
};

export default redis;

export { redis };
