import {
  DispatchRedis,
  DriverAvailabilityService,
  LocationService,
  type DispatchStateRemoval,
} from '../../utils/redis';

export type { DispatchStateRemoval };

/**
 * Idempotently removes a Driver's Redis availability and location/dispatch records.
 *
 * This is the single entry point every eligibility restriction path uses, so a Driver who became
 * ineligible (or failed a dispatch validation) can never resurface through a stale Redis entry.
 * It never touches the database: the Driver's account/profile and historical location records are
 * left untouched, and an active ride is never cancelled by this cleanup.
 */
export const clearDriverDispatchState = async (driverUserId: string): Promise<DispatchStateRemoval> =>
  DispatchRedis.clear(driverUserId);

/** Marks the Driver's Redis availability record (called when a Driver successfully goes online). */
export const markDriverAvailable = async (driverUserId: string): Promise<void> =>
  DriverAvailabilityService.markAvailable(driverUserId);

/** Whether Redis still holds any dispatch record for this Driver (geo entry or availability flag). */
export const hasDriverDispatchState = async (driverUserId: string): Promise<boolean> => {
  const [hasLocation, hasAvailability] = await Promise.all([
    LocationService.hasDriver(driverUserId),
    DriverAvailabilityService.isAvailable(driverUserId),
  ]);
  return hasLocation || hasAvailability;
};
