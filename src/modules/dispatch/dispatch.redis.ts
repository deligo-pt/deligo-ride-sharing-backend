import {
  DispatchRedis,
  DriverAvailabilityService,
  LegacyDispatchKeys,
  LocationService,
  type DispatchStateRemoval,
  type NearbyDriverResult,
} from '../../utils/redis';
import type { DriverId } from '../../types/identity';
import { DriverIdentity } from '../driver/driver.identity';

export type { DispatchStateRemoval };

/**
 * Redis dispatch state is keyed by `DriverId` (`DriverProfile.id`, ADR-002). The eligibility and
 * dispatch services still identify a Driver by the account (`User.id`), so this module is the
 * boundary: it takes the account id, resolves the Driver, and talks to Redis in `DriverId`.
 *
 * While the pre-M1 keys may still exist (a rolling deploy lasts at most one 5-minute TTL), reads
 * also look at them and clears also remove them. Delete the `LegacyDispatchKeys` branches once that
 * window has passed.
 */

/**
 * Idempotently removes a Driver's Redis availability and location/dispatch records.
 *
 * This is the single entry point every eligibility restriction path uses, so a Driver who became
 * ineligible (or failed a dispatch validation) can never resurface through a stale Redis entry.
 * It never touches the database: the Driver's account/profile and historical location records are
 * left untouched, and an active ride is never cancelled by this cleanup.
 */
export const clearDriverDispatchState = async (
  driverUserId: string,
): Promise<DispatchStateRemoval> => {
  const driverId = await DriverIdentity.driverIdForUser(driverUserId);
  return DispatchRedis.clear(driverId, driverUserId);
};

/** Marks the Driver's Redis availability record (called when a Driver successfully goes online). */
export const markDriverAvailable = async (driverUserId: string): Promise<void> => {
  const driverId = await DriverIdentity.driverIdForUser(driverUserId);
  // An account without a Driver profile cannot be online; there is nothing to mark.
  if (!driverId) return;
  await DriverAvailabilityService.markAvailable(driverId);
};

/** Whether Redis still holds any dispatch record for this Driver (geo entry or availability flag). */
export const hasDriverDispatchState = async (driverUserId: string): Promise<boolean> => {
  const driverId = await DriverIdentity.driverIdForUser(driverUserId);
  const [hasLocation, hasAvailability, hasLegacy] = await Promise.all([
    driverId ? LocationService.hasDriver(driverId) : false,
    driverId ? DriverAvailabilityService.isAvailable(driverId) : false,
    LegacyDispatchKeys.has(driverUserId),
  ]);
  return hasLocation || hasAvailability || hasLegacy;
};

/**
 * Drivers Redis proposes near a pickup, as account ids (`User.id`) for the eligibility service.
 * Redis only proposes: the database still decides who is online and eligible.
 *
 * A Driver with no `userId` has no login and is never a candidate (ADR-002); it is dropped here.
 * Ordering is nearest first within each source; the legacy source is appended and de-duplicated.
 */
export const findDispatchCandidateUserIds = async (
  lng: number,
  lat: number,
  radiusKm: number,
): Promise<string[]> => {
  const [driverIds, legacyNearby] = await Promise.all([
    LocationService.findNearbyDrivers(lng, lat, radiusKm),
    LegacyDispatchKeys.findNearbyUsers(lng, lat, radiusKm),
  ]);
  const legacyUserIds = legacyNearby.map((entry) => entry.userId);

  const userIdByDriver = await DriverIdentity.userIdsForDrivers(driverIds);
  const userIds: string[] = [];
  const seen = new Set<string>();
  const push = (userId: string | undefined): void => {
    if (userId && !seen.has(userId)) {
      seen.add(userId);
      userIds.push(userId);
    }
  };
  for (const driverId of driverIds) push(userIdByDriver.get(driverId));
  for (const userId of legacyUserIds) push(userId);
  return userIds;
};

/**
 * Drivers Redis proposes near a pickup, as `DriverId`s with distance and coordinates (Part 14
 * discovery). Nearest first. A legacy (pre-M1) entry is translated to its `DriverId`, and an
 * account with no Driver profile is dropped; when a Driver appears in both sources the current
 * entry wins.
 */
export const searchDispatchCandidates = async (
  lng: number,
  lat: number,
  radiusKm: number,
): Promise<NearbyDriverResult[]> => {
  const [current, legacy] = await Promise.all([
    LocationService.searchNearbyDrivers(lng, lat, radiusKm),
    LegacyDispatchKeys.findNearbyUsers(lng, lat, radiusKm),
  ]);
  if (legacy.length === 0) return current;

  const driverIdByUser = await DriverIdentity.driverIdsForUsers(
    legacy.map((entry) => entry.userId),
  );
  const merged = new Map<DriverId, NearbyDriverResult>(
    current.map((entry) => [entry.driverId, entry]),
  );
  for (const entry of legacy) {
    const driverId = driverIdByUser.get(entry.userId);
    if (driverId && !merged.has(driverId)) {
      merged.set(driverId, {
        driverId,
        distanceKm: entry.distanceKm,
        lng: entry.lng,
        lat: entry.lat,
      });
    }
  }
  const distance = (entry: NearbyDriverResult): number =>
    Number.isNaN(entry.distanceKm) ? Number.POSITIVE_INFINITY : entry.distanceKm;
  return [...merged.values()].sort((a, b) => distance(a) - distance(b));
};

/** Whether the Driver has a live heartbeat and timestamped location, in the current or old format. */
export const hasFreshDriverLocation = async (
  driverId: DriverId | null,
  driverUserId: string,
): Promise<boolean> => {
  const [current, legacy] = await Promise.all([
    driverId ? DriverAvailabilityService.hasFreshLocation(driverId) : false,
    LegacyDispatchKeys.hasFreshLocation(driverUserId),
  ]);
  return current || legacy;
};

/** Whether Redis holds the explicit availability record for the Driver, in either format. */
export const isDriverMarkedAvailable = async (
  driverId: DriverId | null,
  driverUserId: string,
): Promise<boolean> => {
  const [current, legacy] = await Promise.all([
    driverId ? DriverAvailabilityService.isAvailable(driverId) : false,
    LegacyDispatchKeys.isAvailable(driverUserId),
  ]);
  return current || legacy;
};
