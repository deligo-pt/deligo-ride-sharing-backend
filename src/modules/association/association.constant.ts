import type { DriverOperatorAssociationStatus, FleetManagerPermission } from '@prisma/client';

/** Statuses in which the relationship is operational, or is about to become operational. */
export const LIVE_ASSOCIATION_STATUSES: DriverOperatorAssociationStatus[] = [
  'ACTIVE',
  'SUSPENDED',
  'TERMINATION_REQUESTED',
];

/** Statuses of an unfinished request/invitation. A driver has at most one per Operator. */
export const OPEN_ASSOCIATION_STATUSES: DriverOperatorAssociationStatus[] = [
  'INVITED',
  'PENDING_ACCEPTANCE',
  'PENDING_REVIEW',
];

/** Statuses a driver may accept or reject (legacy PENDING is handled separately). */
export const DRIVER_RESPONSE_STATUSES: DriverOperatorAssociationStatus[] = [
  'INVITED',
  'PENDING_ACCEPTANCE',
];

/** Editor states for the contract: never once the relationship is live or closed. */
export const CONTRACT_EDITABLE_STATUSES: DriverOperatorAssociationStatus[] = [
  'INVITED',
  'PENDING_ACCEPTANCE',
  'PENDING_REVIEW',
];

/** Every permission a Fleet Manager can hold. The Operator owner implicitly holds all of them. */
export const ALL_FLEET_MANAGER_PERMISSIONS: FleetManagerPermission[] = [
  'DRIVER_VIEW',
  'DRIVER_INVITE',
  'ASSOCIATION_REVIEW',
  'ASSOCIATION_SUSPEND',
  'ASSOCIATION_REINSTATE',
  'ASSOCIATION_TERMINATE',
  'ASSOCIATION_TERMINATION_CONFIRM',
  'VEHICLE_VIEW',
  'VEHICLE_CREATE',
  'VEHICLE_UPDATE',
  'VEHICLE_DOCUMENT_MANAGE',
  'VEHICLE_SUSPEND',
  'VEHICLE_DEACTIVATE',
];
