import {
  ACTIVE_DRIVERS_GEO_KEY,
  DispatchKeys,
  driverHeartbeatKey,
  locationFreshnessSeconds,
  redis,
  type DriverLocationRecord,
} from '../../utils/redis';
import type { DriverId } from '../../types/identity';

/**
 * Part 14 — the boundary Part 15 uses to hand validated coordinates to the dispatch system.
 *
 * Part 15 owns validation, latest-location storage and freshness. Part 14 owns the online Driver
 * GEO index (`dispatch:drivers:geo`), its heartbeat and Driver availability. These helpers never set
 * the availability flag and never create another GEO set.
 */
export const DispatchLocationIntegration = {
  /**
   * Updates the Part 14 online GEO membership for a validated, fresh location. A Driver who is not
   * operationally online is not indexed for dispatch discovery, even while active-ride tracking
   * continues in Part 15.
   */
  async onValidatedDriverLocation(
    driverId: DriverId,
    lng: number,
    lat: number,
    ttlSeconds: number,
  ): Promise<boolean> {
    const ttl = Math.max(1, Math.floor(ttlSeconds));
    const now = new Date().toISOString();
    // Callers (Part 15 ingestion/maintenance) decide when the Driver is online; this boundary
    // refreshes only the online GEO member and freshness heartbeat so Part 15 never duplicates
    // availability state. Part 14's own availability/eligibility filtering remains authoritative.
    await redis.set(driverHeartbeatKey(driverId), now, 'EX', ttl);
    await redis.geoadd(ACTIVE_DRIVERS_GEO_KEY, lng, lat, driverId);
    // The GEO set is shared by every online Driver, so it always gets the full freshness window.
    // `ttl` is this Driver's own remaining freshness and applies to their heartbeat only.
    await redis.expire(ACTIVE_DRIVERS_GEO_KEY, await locationFreshnessSeconds());
    return true;
  },

  /**
   * Removes stale location presence from dispatch discovery. Availability is deliberately left to
   * Part 14's own lifecycle; only the GEO member and freshness heartbeat are cleared so the stale
   * Driver cannot be matched.
   */
  async onDriverLocationStale(driverId: DriverId): Promise<void> {
    await redis.zrem(ACTIVE_DRIVERS_GEO_KEY, driverId);
    await redis.del(driverHeartbeatKey(driverId));
  },

  /**
   * Rebuilds the GEO entry during reconciliation without extending freshness. Only online Drivers
   * with remaining freshness are indexed, and their heartbeat keeps only that remaining TTL.
   */
  async reconcileOnlinePresence(
    driverId: DriverId,
    lng: number,
    lat: number,
    remainingTtlSeconds: number,
  ): Promise<boolean> {
    if (remainingTtlSeconds <= 0) return false;
    return this.onValidatedDriverLocation(driverId, lng, lat, remainingTtlSeconds);
  },

  /** Removes dispatch presence when a Driver goes offline (called by Part 14/15 offline path). */
  async clearDriverGeoPresence(driverId: DriverId): Promise<void> {
    await redis.zrem(ACTIVE_DRIVERS_GEO_KEY, driverId);
    await redis.del(driverHeartbeatKey(driverId));
  },

  /** Read compatibility for existing Part 14 readers. */
  async getDriverLocation(driverId: DriverId): Promise<DriverLocationRecord | null> {
    const raw = await redis.get(DispatchKeys.driverLocation(driverId));
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const lat = typeof parsed.lat === 'number' ? parsed.lat : parsed.latitude;
      const lng = typeof parsed.lng === 'number' ? parsed.lng : parsed.longitude;
      const updatedAt =
        typeof parsed.updatedAt === 'string'
          ? parsed.updatedAt
          : typeof parsed.receivedAt === 'string'
            ? parsed.receivedAt
            : null;
      if (typeof lat !== 'number' || typeof lng !== 'number' || !updatedAt) return null;
      return { lat, lng, updatedAt };
    } catch {
      return null;
    }
  },
};
