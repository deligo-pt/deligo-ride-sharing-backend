import type { VehicleApprovalStatus, VehicleDocumentCategory } from '@prisma/client';

/** Statuses in which an Operator or Fleet Manager may still edit vehicle details. */
export const VEHICLE_EDITABLE_STATUSES: VehicleApprovalStatus[] = [
  'DRAFT',
  'PENDING_REVIEW',
  'REJECTED',
  'APPROVED',
  'EXPIRED',
];

/** Statuses from which a vehicle may be submitted or resubmitted for review. */
export const VEHICLE_SUBMITTABLE_STATUSES: VehicleApprovalStatus[] = [
  'DRAFT',
  'REJECTED',
  'EXPIRED',
];

/** Documents that must exist and be VERIFIED before a vehicle can be approved. */
export const MANDATORY_VEHICLE_DOCUMENT_CATEGORIES: VehicleDocumentCategory[] = [
  'VEHICLE_REGISTRATION_CERTIFICATE',
  'INSURANCE_CERTIFICATE',
  'PERIODIC_INSPECTION_CERTIFICATE',
  'TVDE_REGISTRATION_EVIDENCE',
];

export const MAX_VEHICLE_PHOTOS = 5;

export const VEHICLE_REASON_MIN_LENGTH = 3;
export const VEHICLE_REASON_MAX_LENGTH = 1000;
