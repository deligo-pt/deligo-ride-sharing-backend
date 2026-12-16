import Redis from 'ioredis';
import { config } from '../config';
import type { DriverId, UserId } from '../types/identity';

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

/**
 * Driver dispatch keys (ADR-002, M1).
 *
 * Every driver-keyed record below is identified by `DriverId` (`DriverProfile.id`). Before M1 the
 * presence keys were identified by the Driver's `User.id`. The "legacy" helpers further down read
 * and delete those old keys so a rolling deploy never strands a Driver; they are removed one TTL
 * after the last old instance has stopped.
 *
 * Part 14 additions (location record, active ride, offers, ride session, orchestration lock) are
 * keyed the same way: offers have always been keyed by `driverProfileId`.
 */
const ACTIVE_DRIVERS_KEY = 'dispatch:drivers:geo';
const DRIVER_AVAILABILITY_KEY_PREFIX = 'dispatch:driver:available';
const DRIVER_HEARTBEAT_KEY_PREFIX = 'dispatch:driver:heartbeat';
const DRIVER_LOCATION_KEY_PREFIX = 'driver:location';
const DRIVER_ACTIVE_RIDE_KEY_PREFIX = 'driver:active-ride';
const DISPATCH_RIDE_KEY_PREFIX = 'dispatch:ride';
const DISPATCH_OFFER_KEY_PREFIX = 'dispatch:offer';
const DISPATCH_DRIVER_OFFER_KEY_PREFIX = 'dispatch:driver-offer';
const DISPATCH_LOCK_KEY_PREFIX = 'dispatch:lock';

/** The geo set Drivers are indexed in. Members are `DriverId`s. */
export const ACTIVE_DRIVERS_GEO_KEY = ACTIVE_DRIVERS_KEY;

/**
 * Part 14 logical key names mapped onto the Part 10 convention (geo set + `dispatch:driver:*` keys)
 * instead of creating a second presence scheme.
 */
export const DispatchKeys = {
  geoSet: ACTIVE_DRIVERS_KEY,
  driverAvailability: (driverId: DriverId) => `${DRIVER_AVAILABILITY_KEY_PREFIX}:${driverId}`,
  driverHeartbeat: (driverId: DriverId) => `${DRIVER_HEARTBEAT_KEY_PREFIX}:${driverId}`,
  driverLocation: (driverId: DriverId) => `${DRIVER_LOCATION_KEY_PREFIX}:${driverId}`,
  driverActiveRide: (driverId: DriverId) => `${DRIVER_ACTIVE_RIDE_KEY_PREFIX}:${driverId}`,
  ride: (rideId: string) => `${DISPATCH_RIDE_KEY_PREFIX}:${rideId}`,
  offer: (offerId: string) => `${DISPATCH_OFFER_KEY_PREFIX}:${offerId}`,
  /** Offers are keyed by `DriverProfile.id` (the value stored in `RideOffer.driverProfileId`). */
  driverOffer: (driverProfileId: string) =>
    `${DISPATCH_DRIVER_OFFER_KEY_PREFIX}:${driverProfileId}`,
  lock: (rideId: string) => `${DISPATCH_LOCK_KEY_PREFIX}:${rideId}`,
} as const;

/** Exists only while a Driver keeps reporting a location. A geo entry without it is dead. */
export const driverHeartbeatKey = (driverId: DriverId): string =>
  DispatchKeys.driverHeartbeat(driverId);

/** Explicit Redis availability record for a Driver (write-once-on-go-online, removed on offline). */
export const driverAvailabilityKey = (driverId: DriverId): string =>
  DispatchKeys.driverAvailability(driverId);

export const driverLocationKey = (driverId: DriverId): string =>
  DispatchKeys.driverLocation(driverId);

export interface DriverLocationRecord {
  lat: number;
  lng: number;
  updatedAt: string;
}

export interface NearbyDriverResult {
  driverId: DriverId;
  distanceKm: number;
  lng: number | null;
  lat: number | null;
}

const locationFreshnessSeconds = (): number =>
  Math.max(1, config.dispatch.locationFreshnessSeconds);
const availabilitySeconds = (): number => Math.max(1, config.dispatch.locationFreshnessSeconds);

/** Parses one `GEOSEARCH ... WITHDIST WITHCOORD` row; a bare member (older reply shape) is tolerated. */
const parseGeoEntry = (
  entry: [string, string, [string, string]] | string,
): { member: string; distanceKm: number; lng: number | null; lat: number | null } => {
  if (Array.isArray(entry)) {
    const [member, distance, coord] = entry;
    return {
      member,
      distanceKm: Number(distance),
      lng: coord?.[0] !== undefined ? Number(coord[0]) : null,
      lat: coord?.[1] !== undefined ? Number(coord[1]) : null,
    };
  }
  return { member: entry, distanceKm: Number.NaN, lng: null, lat: null };
};

export const LocationService = {
  async updateDriverLocation(
    driverId: DriverId,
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
      const { member, distanceKm, lng: eLng, lat: eLat } = parseGeoEntry(entry);
      return { driverId: member as DriverId, distanceKm, lng: eLng, lat: eLat };
    });

    if (parsed.length === 0) return [];

    // The key TTL above covers the whole set, so a single crashed Driver would otherwise stay
    // listed for as long as anyone else keeps reporting. Each Driver has to be alive on their own.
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

  async findNearbyDrivers(lng: number, lat: number, radiusInKm: number = 5): Promise<DriverId[]> {
    const nearby = await this.searchNearbyDrivers(lng, lat, radiusInKm);
    return nearby.map((entry) => entry.driverId);
  },

  /** Returns the timestamped location only when its freshness record is still alive. */
  async getDriverLocation(driverId: DriverId): Promise<DriverLocationRecord | null> {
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
  async removeDriver(driverId: DriverId): Promise<number> {
    await redis.del(
      driverHeartbeatKey(driverId),
      driverLocationKey(driverId),
      DispatchKeys.driverActiveRide(driverId),
    );
    return redis.zrem(ACTIVE_DRIVERS_KEY, driverId);
  },

  async hasDriver(driverId: DriverId): Promise<boolean> {
    const score = await redis.zscore(ACTIVE_DRIVERS_KEY, driverId);
    return score !== null;
  },

  /** Cleans GEO entries whose heartbeat/location TTL expired. Returns number of stale entries removed. */
  async cleanupStalePresence(): Promise<number> {
    const members = (await redis.zrange(ACTIVE_DRIVERS_KEY, 0, -1)) as DriverId[];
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
  async markAvailable(driverId: DriverId): Promise<void> {
    await redis.set(driverAvailabilityKey(driverId), '1', 'EX', availabilitySeconds());
  },

  async removeAvailability(driverId: DriverId): Promise<number> {
    return redis.del(driverAvailabilityKey(driverId));
  },

  async isAvailable(driverId: DriverId): Promise<boolean> {
    return (await redis.exists(driverAvailabilityKey(driverId))) === 1;
  },

  async hasFreshLocation(driverId: DriverId): Promise<boolean> {
    const [heartbeat, location] = await Promise.all([
      redis.exists(driverHeartbeatKey(driverId)),
      redis.exists(driverLocationKey(driverId)),
    ]);
    return heartbeat === 1 && location === 1;
  },
};

/**
 * Pre-M1 keys, identified by the Driver's `User.id`. Read-only compatibility for a rolling deploy:
 * an old instance keeps writing these for at most one TTL after the new code starts. Nothing here
 * writes a legacy key. A legacy Driver is live only when both the heartbeat and the timestamped
 * location exist, the same freshness rule as the current keys.
 */
const LEGACY_ACTIVE_DRIVERS_KEY = 'active_drivers';

export interface LegacyNearbyResult {
  userId: UserId;
  distanceKm: number;
  lng: number | null;
  lat: number | null;
}

export const LegacyDispatchKeys = {
  geoKey: LEGACY_ACTIVE_DRIVERS_KEY,
  heartbeatKey: (userId: UserId | string): string => `${DRIVER_HEARTBEAT_KEY_PREFIX}:${userId}`,
  availabilityKey: (userId: UserId | string): string =>
    `${DRIVER_AVAILABILITY_KEY_PREFIX}:${userId}`,
  locationKey: (userId: UserId | string): string => `${DRIVER_LOCATION_KEY_PREFIX}:${userId}`,
  activeRideKey: (userId: UserId | string): string => `${DRIVER_ACTIVE_RIDE_KEY_PREFIX}:${userId}`,

  /** Live legacy candidates: `User.id`s in the old geo set that still have a fresh heartbeat/location. */
  async findNearbyUsers(
    lng: number,
    lat: number,
    radiusInKm: number,
  ): Promise<LegacyNearbyResult[]> {
    const results = (await redis.geosearch(
      LEGACY_ACTIVE_DRIVERS_KEY,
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
    if (results.length === 0) return [];

    const parsed = results.map(parseGeoEntry);
    const [heartbeats, locations] = await Promise.all([
      redis.mget(parsed.map((entry) => LegacyDispatchKeys.heartbeatKey(entry.member))),
      redis.mget(parsed.map((entry) => LegacyDispatchKeys.locationKey(entry.member))),
    ]);
    const stale: string[] = [];
    const fresh: LegacyNearbyResult[] = [];
    parsed.forEach((entry, index) => {
      if (heartbeats[index] === null || locations[index] === null) {
        stale.push(entry.member);
        return;
      }
      fresh.push({
        userId: entry.member as UserId,
        distanceKm: entry.distanceKm,
        lng: entry.lng,
        lat: entry.lat,
      });
    });
    if (stale.length > 0) await redis.zrem(LEGACY_ACTIVE_DRIVERS_KEY, ...stale);
    return fresh;
  },

  /** Whether the old format holds a fresh heartbeat and location for the account. */
  async hasFreshLocation(userId: UserId | string): Promise<boolean> {
    const [heartbeat, location] = await Promise.all([
      redis.exists(LegacyDispatchKeys.heartbeatKey(userId)),
      redis.exists(LegacyDispatchKeys.locationKey(userId)),
    ]);
    return heartbeat === 1 && location === 1;
  },

  async isAvailable(userId: UserId | string): Promise<boolean> {
    return (await redis.exists(LegacyDispatchKeys.availabilityKey(userId))) === 1;
  },

  /** Removes every legacy record of a Driver. Returns which kinds existed. */
  async clear(userId: UserId | string): Promise<{ location: boolean; availability: boolean }> {
    const [location, , , , availability] = await Promise.all([
      redis.zrem(LEGACY_ACTIVE_DRIVERS_KEY, userId),
      redis.del(LegacyDispatchKeys.heartbeatKey(userId)),
      redis.del(LegacyDispatchKeys.locationKey(userId)),
      redis.del(LegacyDispatchKeys.activeRideKey(userId)),
      redis.del(LegacyDispatchKeys.availabilityKey(userId)),
    ]);
    return { location: location > 0, availability: availability > 0 };
  },

  async has(userId: UserId | string): Promise<boolean> {
    const [score, availability] = await Promise.all([
      redis.zscore(LEGACY_ACTIVE_DRIVERS_KEY, userId),
      redis.exists(LegacyDispatchKeys.availabilityKey(userId)),
    ]);
    return score !== null || availability === 1;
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
 * Safe to call repeatedly and for Drivers who are already absent: each operation is a no-op when
 * the record is missing.
 *
 * `legacyUserId` is the Driver's `User.id`. When given, the pre-M1 keys are removed too, so a Driver
 * restricted during the rollout window cannot resurface through an old-format entry.
 */
export const DispatchRedis = {
  async clear(
    driverId: DriverId | null,
    legacyUserId?: UserId | string,
  ): Promise<DispatchStateRemoval> {
    const current = driverId ? await DispatchRedis.clearCurrent(driverId) : null;
    const legacy = legacyUserId
      ? await LegacyDispatchKeys.clear(legacyUserId)
      : { location: false, availability: false };
    return {
      removedLocation: (current?.removedLocation ?? false) || legacy.location,
      removedAvailability: (current?.removedAvailability ?? false) || legacy.availability,
      removedOfferCount: current?.removedOfferCount ?? 0,
    };
  },

  async clearCurrent(driverId: DriverId): Promise<Required<DispatchStateRemoval>> {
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

  async setActiveRide(driverId: DriverId, rideId: string, ttlSeconds: number): Promise<void> {
    await redis.set(DispatchKeys.driverActiveRide(driverId), rideId, 'EX', Math.max(1, ttlSeconds));
  },

  async clearActiveRide(driverId: DriverId): Promise<void> {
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
      redis.set(
        DispatchKeys.offer(offerId),
        JSON.stringify({ driverProfileId, ...value }),
        'EX',
        ttl,
      ),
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
