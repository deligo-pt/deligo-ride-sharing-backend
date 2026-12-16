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

export const clearDriverDispatchState = async (
  driverUserId: string,
): Promise<DispatchStateRemoval> => {
  const driverId = await DriverIdentity.driverIdForUser(driverUserId);
  return DispatchRedis.clear(driverId, driverUserId);
};

export const markDriverAvailable = async (driverUserId: string): Promise<void> => {
  const driverId = await DriverIdentity.driverIdForUser(driverUserId);
  if (!driverId) return;
  await DriverAvailabilityService.markAvailable(driverId);
};

export const hasDriverDispatchState = async (driverUserId: string): Promise<boolean> => {
  const driverId = await DriverIdentity.driverIdForUser(driverUserId);
  const [hasLocation, hasAvailability, hasLegacy] = await Promise.all([
    driverId ? LocationService.hasDriver(driverId) : false,
    driverId ? DriverAvailabilityService.isAvailable(driverId) : false,
    LegacyDispatchKeys.has(driverUserId),
  ]);
  return hasLocation || hasAvailability || hasLegacy;
};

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
