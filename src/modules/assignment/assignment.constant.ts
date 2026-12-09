import type {
  DriverVehicleAssignmentAction,
  DriverVehicleAssignmentStatus,
  FleetManagerPermission,
} from '@prisma/client';

/** Every permission that can be granted to a Fleet Manager for Part 8. */
export const ASSIGNMENT_PERMISSIONS: FleetManagerPermission[] = [
  'ASSIGNMENT_VIEW',
  'ASSIGNMENT_CREATE',
  'ASSIGNMENT_UPDATE',
  'ASSIGNMENT_SUSPEND',
  'ASSIGNMENT_REACTIVATE',
  'ASSIGNMENT_TERMINATE',
];

/** Assignments that still reserve the Driver/Vehicle pair. */
export const LIVE_ASSIGNMENT_STATUSES: DriverVehicleAssignmentStatus[] = ['ACTIVE', 'SUSPENDED'];

/** Closed assignments. They remain readable as history and never block a new assignment. */
export const CLOSED_ASSIGNMENT_STATUSES: DriverVehicleAssignmentStatus[] = [
  'TERMINATED',
  'REPLACED',
];

/**
 * A change/reassignment starts from ACTIVE. It creates a new row and marks the old row REPLACED.
 * A suspended assignment must be reactivated or terminated first.
 */
export const REPLACEABLE_ASSIGNMENT_STATUSES: DriverVehicleAssignmentStatus[] = ['ACTIVE'];

export const ASSIGNMENT_REASON_MIN_LENGTH = 3;
export const ASSIGNMENT_REASON_MAX_LENGTH = 1000;
export const ASSIGNMENT_NOTES_MAX_LENGTH = 2000;

export const ASSIGNMENT_HISTORY_ACTIONS: DriverVehicleAssignmentAction[] = [
  'CREATED',
  'REPLACED',
  'SUSPENDED',
  'REACTIVATED',
  'TERMINATED',
];

/**
 * The platform stores a Driver's IMT registration number (the CMTVDE/CMT reference) but no expiry
 * date. Driver registration collects it, so Part 8 requires it before an assignment: absence is a
 * blocking reason. If a future market treats it as optional, set this flag to false; the engine will
 * then report the same reason as a warning.
 */
export const REQUIRE_DRIVER_IMT_REGISTRATION = true;

/**
 * Group 2 is a driving-licence category. This schema does not store licence categories separately,
 * so the verified driving licence document plus the Driver's licence number is the platform's
 * evidence of the qualification. Both are enforced by the eligibility engine.
 */
export const GROUP2_EVIDENCE = 'verified driving licence + licenseNumber';
