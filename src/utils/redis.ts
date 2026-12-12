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
const DRIVER_TTL_SECONDS = 300; // 5 minutes
const DRIVER_AVAILABILITY_KEY_PREFIX = 'dispatch:driver:available';
const DRIVER_HEARTBEAT_KEY_PREFIX = 'dispatch:driver:heartbeat';

/** Exists only while a Driver keeps reporting a location. A geo entry without it is dead. */
export const driverHeartbeatKey = (driverId: string): string =>
  `${DRIVER_HEARTBEAT_KEY_PREFIX}:${driverId}`;

/** Explicit Redis availability record for a Driver (write-once-on-go-online, removed on offline). */
export const driverAvailabilityKey = (driverId: string): string =>
  `${DRIVER_AVAILABILITY_KEY_PREFIX}:${driverId}`;

export const LocationService = {
  async updateDriverLocation(driverId: string, lng: number, lat: number): Promise<void> {
    // Heartbeat first: a search between the two writes must not treat the Driver as stale.
    await redis.set(driverHeartbeatKey(driverId), '1', 'EX', DRIVER_TTL_SECONDS);
    await redis.geoadd(ACTIVE_DRIVERS_KEY, lng, lat, driverId);
    await redis.expire(ACTIVE_DRIVERS_KEY, DRIVER_TTL_SECONDS);
  },

  async findNearbyDrivers(lng: number, lat: number, radiusInKm: number = 5): Promise<string[]> {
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

    const nearby = results as string[];
    if (nearby.length === 0) return nearby;

    // The key TTL above covers the whole set, so a single crashed Driver would otherwise stay
    // listed for as long as anyone else keeps reporting. Each Driver has to be alive on their own.
    const heartbeats = await redis.mget(nearby.map(driverHeartbeatKey));
    const stale = nearby.filter((_, index) => heartbeats[index] === null);
    if (stale.length > 0) await redis.zrem(ACTIVE_DRIVERS_KEY, ...stale);
    return nearby.filter((_, index) => heartbeats[index] !== null);
  },

  /** Removes a Driver from the location/dispatch geo set. Idempotent: returns 0 if absent. */
  async removeDriver(driverId: string): Promise<number> {
    await redis.del(driverHeartbeatKey(driverId));
    return redis.zrem(ACTIVE_DRIVERS_KEY, driverId);
  },

  async hasDriver(driverId: string): Promise<boolean> {
    const score = await redis.zscore(ACTIVE_DRIVERS_KEY, driverId);
    return score !== null;
  },
};

export const DriverAvailabilityService = {
  async markAvailable(driverId: string): Promise<void> {
    await redis.set(driverAvailabilityKey(driverId), '1', 'EX', DRIVER_TTL_SECONDS);
  },

  async removeAvailability(driverId: string): Promise<number> {
    return redis.del(driverAvailabilityKey(driverId));
  },

  async isAvailable(driverId: string): Promise<boolean> {
    return (await redis.exists(driverAvailabilityKey(driverId))) === 1;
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
 */
export const DispatchRedis = {
  async clear(driverId: string): Promise<DispatchStateRemoval> {
    const [removedLocation, removedAvailability] = await Promise.all([
      LocationService.removeDriver(driverId),
      DriverAvailabilityService.removeAvailability(driverId),
    ]);
    return {
      removedLocation: removedLocation > 0,
      removedAvailability: removedAvailability > 0,
    };
  },
};

export default redis;

export { redis };
