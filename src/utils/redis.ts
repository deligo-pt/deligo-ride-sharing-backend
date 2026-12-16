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
 * Every key below is identified by `DriverId` (`DriverProfile.id`). Before M1 the same keys were
 * identified by the Driver's `User.id`. The "legacy" helpers further down read and delete those old
 * keys so a rolling deploy never strands a Driver; they are removed one TTL after the last old
 * instance has stopped (see `LEGACY_DISPATCH_KEYS` in dispatch.constant.ts).
 */
const ACTIVE_DRIVERS_KEY = 'dispatch:drivers:geo';
const DRIVER_TTL_SECONDS = 300; // 5 minutes
const DRIVER_AVAILABILITY_KEY_PREFIX = 'dispatch:driver:available';
const DRIVER_HEARTBEAT_KEY_PREFIX = 'dispatch:driver:heartbeat';

/** The geo set Drivers are indexed in. Members are `DriverId`s. */
export const ACTIVE_DRIVERS_GEO_KEY = ACTIVE_DRIVERS_KEY;

/** Exists only while a Driver keeps reporting a location. A geo entry without it is dead. */
export const driverHeartbeatKey = (driverId: DriverId): string =>
  `${DRIVER_HEARTBEAT_KEY_PREFIX}:${driverId}`;

/** Explicit Redis availability record for a Driver (write-once-on-go-online, removed on offline). */
export const driverAvailabilityKey = (driverId: DriverId): string =>
  `${DRIVER_AVAILABILITY_KEY_PREFIX}:${driverId}`;

export const LocationService = {
  async updateDriverLocation(driverId: DriverId, lng: number, lat: number): Promise<void> {
    // Heartbeat first: a search between the two writes must not treat the Driver as stale.
    await redis.set(driverHeartbeatKey(driverId), '1', 'EX', DRIVER_TTL_SECONDS);
    await redis.geoadd(ACTIVE_DRIVERS_KEY, lng, lat, driverId);
    await redis.expire(ACTIVE_DRIVERS_KEY, DRIVER_TTL_SECONDS);
  },

  async findNearbyDrivers(lng: number, lat: number, radiusInKm: number = 5): Promise<DriverId[]> {
    const results = await redis.geosearch(
      ACTIVE_DRIVERS_KEY,
      'FROMLONLAT',
      lng,
      lat,
      'BYRADIUS',
      radiusInKm,
      'km',
      'ASC',
    );

    const nearby = results as DriverId[];
    if (nearby.length === 0) return nearby;

    // The key TTL above covers the whole set, so a single crashed Driver would otherwise stay
    // listed for as long as anyone else keeps reporting. Each Driver has to be alive on their own.
    const heartbeats = await redis.mget(nearby.map(driverHeartbeatKey));
    const stale = nearby.filter((_, index) => heartbeats[index] === null);
    if (stale.length > 0) await redis.zrem(ACTIVE_DRIVERS_KEY, ...stale);
    return nearby.filter((_, index) => heartbeats[index] !== null);
  },

  /** Removes a Driver from the location/dispatch geo set. Idempotent: returns 0 if absent. */
  async removeDriver(driverId: DriverId): Promise<number> {
    await redis.del(driverHeartbeatKey(driverId));
    return redis.zrem(ACTIVE_DRIVERS_KEY, driverId);
  },

  async hasDriver(driverId: DriverId): Promise<boolean> {
    const score = await redis.zscore(ACTIVE_DRIVERS_KEY, driverId);
    return score !== null;
  },
};

export const DriverAvailabilityService = {
  async markAvailable(driverId: DriverId): Promise<void> {
    await redis.set(driverAvailabilityKey(driverId), '1', 'EX', DRIVER_TTL_SECONDS);
  },

  async removeAvailability(driverId: DriverId): Promise<number> {
    return redis.del(driverAvailabilityKey(driverId));
  },

  async isAvailable(driverId: DriverId): Promise<boolean> {
    return (await redis.exists(driverAvailabilityKey(driverId))) === 1;
  },
};

/**
 * Pre-M1 keys, identified by the Driver's `User.id`. Read-only compatibility for a rolling deploy:
 * an old instance keeps writing these for at most one TTL after the new code starts. Nothing here
 * writes a legacy key.
 */
const LEGACY_ACTIVE_DRIVERS_KEY = 'active_drivers';

export const LegacyDispatchKeys = {
  geoKey: LEGACY_ACTIVE_DRIVERS_KEY,
  heartbeatKey: (userId: UserId | string): string => `${DRIVER_HEARTBEAT_KEY_PREFIX}:${userId}`,
  availabilityKey: (userId: UserId | string): string =>
    `${DRIVER_AVAILABILITY_KEY_PREFIX}:${userId}`,

  /** Live legacy candidates: `User.id`s that are in the old geo set and still have a heartbeat. */
  async findNearbyUsers(lng: number, lat: number, radiusInKm: number): Promise<UserId[]> {
    const nearby = (await redis.geosearch(
      LEGACY_ACTIVE_DRIVERS_KEY,
      'FROMLONLAT',
      lng,
      lat,
      'BYRADIUS',
      radiusInKm,
      'km',
      'ASC',
    )) as UserId[];
    if (nearby.length === 0) return nearby;

    const heartbeats = await redis.mget(nearby.map((id) => LegacyDispatchKeys.heartbeatKey(id)));
    const stale = nearby.filter((_, index) => heartbeats[index] === null);
    if (stale.length > 0) await redis.zrem(LEGACY_ACTIVE_DRIVERS_KEY, ...stale);
    return nearby.filter((_, index) => heartbeats[index] !== null);
  },

  /** Removes every legacy record of a Driver. Returns which kinds existed. */
  async clear(userId: UserId | string): Promise<{ location: boolean; availability: boolean }> {
    const [location, , availability] = await Promise.all([
      redis.zrem(LEGACY_ACTIVE_DRIVERS_KEY, userId),
      redis.del(LegacyDispatchKeys.heartbeatKey(userId)),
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
}

/**
 * Idempotently removes every Redis record that could make a Driver dispatchable (the
 * location/dispatch geo entry and the explicit availability record). Safe to call repeatedly and
 * for Drivers who are already absent: both operations are no-ops when the record is missing.
 *
 * `legacyUserId` is the Driver's `User.id`. When given, the pre-M1 keys are removed too, so a Driver
 * restricted during the rollout window cannot resurface through an old-format entry.
 */
export const DispatchRedis = {
  async clear(
    driverId: DriverId | null,
    legacyUserId?: UserId | string,
  ): Promise<DispatchStateRemoval> {
    const [current, legacy] = await Promise.all([
      driverId
        ? Promise.all([
            LocationService.removeDriver(driverId),
            DriverAvailabilityService.removeAvailability(driverId),
          ])
        : Promise.resolve([0, 0] as const),
      legacyUserId
        ? LegacyDispatchKeys.clear(legacyUserId)
        : Promise.resolve({ location: false, availability: false }),
    ]);
    return {
      removedLocation: current[0] > 0 || legacy.location,
      removedAvailability: current[1] > 0 || legacy.availability,
    };
  },
};

export default redis;

export { redis };
