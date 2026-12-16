import type {
  DriverVehicleAssignmentAction,
  DriverVehicleAssignmentStatus,
  FleetManagerPermission,
} from '@prisma/client';

export const ASSIGNMENT_PERMISSIONS: FleetManagerPermission[] = [
  'ASSIGNMENT_VIEW',
  'ASSIGNMENT_CREATE',
  'ASSIGNMENT_UPDATE',
  'ASSIGNMENT_SUSPEND',
  'ASSIGNMENT_REACTIVATE',
  'ASSIGNMENT_TERMINATE',
];

export const LIVE_ASSIGNMENT_STATUSES: DriverVehicleAssignmentStatus[] = ['ACTIVE', 'SUSPENDED'];

export const CLOSED_ASSIGNMENT_STATUSES: DriverVehicleAssignmentStatus[] = [
  'TERMINATED',
  'REPLACED',
];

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

export const REQUIRE_DRIVER_IMT_REGISTRATION = true;

export const GROUP2_EVIDENCE = 'licenseNumber + verified GROUP_2 certificate';
