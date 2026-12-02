import type { Prisma } from '@prisma/client';

/**
 * A Driver's current vehicle is the Vehicle of the Driver's ACTIVE DriverVehicleAssignment.
 * (The database allows at most one ACTIVE assignment per driver, so `take: 1` is exact.)
 */
export const activeAssignmentArgs = {
  where: { status: 'ACTIVE' },
  take: 1,
} as const;

/** Filter for drivers whose current vehicle matches `vehicle`. */
export const driverHasVehicle = (
  vehicle: Prisma.VehicleWhereInput = {},
): Prisma.DriverProfileWhereInput => ({
  vehicleAssignments: { some: { status: 'ACTIVE', vehicle } },
});

/** The vehicle out of a `vehicleAssignments` list loaded with `activeAssignmentArgs`. */
export const currentVehicleOf = <V>(assignments: ReadonlyArray<{ vehicle: V }>): V | null =>
  assignments[0]?.vehicle ?? null;

/** Replaces `vehicleAssignments` on a driver row with the flat `vehicle` that callers expect. */
export const withCurrentVehicle = <D extends { vehicleAssignments: Array<{ vehicle: unknown }> }>(
  driver: D,
): Omit<D, 'vehicleAssignments'> & {
  vehicle: D['vehicleAssignments'][number]['vehicle'] | null;
} => {
  const { vehicleAssignments, ...rest } = driver;
  return { ...rest, vehicle: currentVehicleOf(vehicleAssignments) };
};

/**
 * Like `withCurrentVehicle`, for rows whose type is only known at run time (queries that select
 * different fields per caller): a driver row carrying `vehicleAssignments` gets a flat `vehicle`,
 * any other row is returned as it is.
 */
export const flattenCurrentVehicle = <D extends object>(
  driver: D,
): D | (Omit<D, 'vehicleAssignments'> & { vehicle: unknown }) => {
  if (!('vehicleAssignments' in driver) || !Array.isArray(driver.vehicleAssignments)) {
    return driver;
  }

  const { vehicleAssignments, ...rest } = driver;
  const first: unknown = vehicleAssignments[0];
  const vehicle =
    typeof first === 'object' && first !== null && 'vehicle' in first ? first.vehicle : null;

  return { ...rest, vehicle };
};
