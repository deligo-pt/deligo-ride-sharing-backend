import type { DriverOperatorAssociationStatus, FleetManagerPermission } from '@prisma/client';

export const LIVE_ASSOCIATION_STATUSES: DriverOperatorAssociationStatus[] = [
  'ACTIVE',
  'SUSPENDED',
  'TERMINATION_REQUESTED',
];

export const OPEN_ASSOCIATION_STATUSES: DriverOperatorAssociationStatus[] = [
  'INVITED',
  'PENDING_ACCEPTANCE',
  'PENDING_REVIEW',
];

export const DRIVER_RESPONSE_STATUSES: DriverOperatorAssociationStatus[] = [
  'INVITED',
  'PENDING_ACCEPTANCE',
];

export const CONTRACT_EDITABLE_STATUSES: DriverOperatorAssociationStatus[] = [
  'INVITED',
  'PENDING_ACCEPTANCE',
  'PENDING_REVIEW',
];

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
