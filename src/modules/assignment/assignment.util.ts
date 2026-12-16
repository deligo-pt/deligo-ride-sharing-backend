import type { Prisma } from '@prisma/client';
import { presentVehicle } from '../vehicle/vehicle.util';
import {
  assessOperationalValidity,
  driverAssessmentSelect,
  vehicleAssignmentAssessmentSelect,
  type AssignmentAssessment,
  type DriverAssessmentRow,
  type VehicleAssignmentAssessmentRow,
} from './assignment.eligibility';
import { driverUser } from '../driver/driver.identity';

export const assignmentUserSummarySelect = {
  id: true,
  firstName: true,
  lastName: true,
  email: true,
  phone: true,
} as const;

export const assignmentOperatorSummarySelect = {
  id: true,
  userId: true,
  tradingName: true,
  legalCompanyName: true,
  status: true,
  imtLicenceNumber: true,
  licenceExpiresAt: true,
  city: true,
  contactEmail: true,
  contactPhone: true,
} as const;

const assignmentChainSelect = {
  id: true,
  status: true,
  driverProfileId: true,
  vehicleId: true,
  assignedAt: true,
  terminatedAt: true,
  createdAt: true,
} as const;

export const assignmentHistorySelect = {
  id: true,
  assignmentId: true,
  action: true,
  fromStatus: true,
  toStatus: true,
  actorId: true,
  actorRole: true,
  reason: true,
  metadata: true,
  createdAt: true,
  actor: { select: assignmentUserSummarySelect },
} as const satisfies Prisma.DriverVehicleAssignmentHistorySelect;

export const assignmentBaseSelect = {
  id: true,
  status: true,

  driverProfileId: true,
  vehicleId: true,
  tvdeOperatorId: true,

  assignedById: true,
  assignedAt: true,
  activatedAt: true,
  notes: true,

  suspendedAt: true,
  suspendedById: true,
  suspensionReason: true,

  terminatedAt: true,
  terminatedById: true,
  terminationReason: true,

  previousAssignmentId: true,

  assignedBy: { select: assignmentUserSummarySelect },
  suspendedBy: { select: assignmentUserSummarySelect },
  terminatedBy: { select: assignmentUserSummarySelect },

  previousAssignment: { select: assignmentChainSelect },
  replacedByAssignment: { select: assignmentChainSelect },

  driverProfile: { select: driverAssessmentSelect },
  vehicle: { select: vehicleAssignmentAssessmentSelect },
  tvdeOperator: { select: assignmentOperatorSummarySelect },

  createdAt: true,
  updatedAt: true,
} as const satisfies Prisma.DriverVehicleAssignmentSelect;

export const assignmentDetailSelect = {
  ...assignmentBaseSelect,
  history: {
    orderBy: { createdAt: 'asc' },
    select: assignmentHistorySelect,
  },
} as const satisfies Prisma.DriverVehicleAssignmentSelect;

export type AssignmentBaseRow = Prisma.DriverVehicleAssignmentGetPayload<{
  select: typeof assignmentBaseSelect;
}>;

export type AssignmentDetailRow = Prisma.DriverVehicleAssignmentGetPayload<{
  select: typeof assignmentDetailSelect;
}>;

export type AssignmentHistoryRow = Prisma.DriverVehicleAssignmentHistoryGetPayload<{
  select: typeof assignmentHistorySelect;
}>;

const chainNode = (row: {
  id: string;
  status: string;
  driverProfileId: string;
  vehicleId: string;
  assignedAt: Date;
  terminatedAt: Date | null;
  createdAt: Date;
}) => ({
  id: row.id,
  status: row.status,
  driverProfileId: row.driverProfileId,
  vehicleId: row.vehicleId,
  assignedAt: row.assignedAt,
  terminatedAt: row.terminatedAt,
  createdAt: row.createdAt,
});

const presentDriver = (driver: DriverAssessmentRow) => ({
  driverProfileId: driver.id,
  userId: driver.userId,
  firstName: driverUser(driver).firstName,
  lastName: driverUser(driver).lastName,
  email: driverUser(driver).email,
  phone: driverUser(driver).phone,
  kycStatus: driver.kycStatus,
  licenseNumber: driver.licenseNumber,
  licenseExpiresAt: driver.licenseExpiresAt,
  imtDriverRegistrationNumber: driver.imtDriverRegistrationNumber,
  isAvailable: driver.isAvailable,
});

export const presentAssignment = (row: AssignmentBaseRow, now = new Date()) => {
  const validity = assessOperationalValidity(
    {
      status: row.status,
      tvdeOperatorId: row.tvdeOperatorId,
      driverProfile: row.driverProfile,
      vehicle: row.vehicle,
    },
    now,
  );

  return {
    id: row.id,
    status: row.status,
    operatorId: row.tvdeOperatorId,
    tvdeOperatorId: row.tvdeOperatorId,
    driverProfileId: row.driverProfileId,
    vehicleId: row.vehicleId,

    assignedById: row.assignedById,
    assignedBy: row.assignedBy,
    assignedAt: row.assignedAt,
    activatedAt: row.activatedAt,
    notes: row.notes,

    suspendedAt: row.suspendedAt,
    suspendedById: row.suspendedById,
    suspendedBy: row.suspendedBy,
    suspensionReason: row.suspensionReason,

    terminatedAt: row.terminatedAt,
    terminatedById: row.terminatedById,
    terminatedBy: row.terminatedBy,
    terminationReason: row.terminationReason,

    previousAssignmentId: row.previousAssignmentId,
    previousAssignment: row.previousAssignment ? chainNode(row.previousAssignment) : null,
    replacedByAssignmentId: row.replacedByAssignment?.id ?? null,
    replacedByAssignment: row.replacedByAssignment ? chainNode(row.replacedByAssignment) : null,

    driver: presentDriver(row.driverProfile),
    vehicle: presentVehicle(row.vehicle),
    operator: row.tvdeOperator,

    isOperationallyValid: validity.isOperationallyValid,
    invalidityReasons: validity.invalidityReasons,

    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
};

export const presentAssignmentDetail = (row: AssignmentDetailRow, now = new Date()) => ({
  ...presentAssignment(row, now),
  history: row.history.map((entry) => presentAssignmentHistory(entry)),
});

export const presentAssignmentHistory = (entry: AssignmentHistoryRow) => entry;

export const presentCandidateDriver = (
  driver: DriverAssessmentRow,
  assessment: AssignmentAssessment,
  operatorId: string,
) => {
  const association = driver.operatorAssociations.find(
    (candidate) => candidate.tvdeOperatorId === operatorId,
  );

  return {
    ...presentDriver(driver),
    associationId: association?.id ?? null,
    operatorId,
    eligible: assessment.eligible,
    warnings: assessment.warnings,
  };
};

export const presentCandidateVehicle = (
  vehicle: VehicleAssignmentAssessmentRow,
  assessment: AssignmentAssessment,
) => ({
  ...presentVehicle(vehicle),
  eligible: assessment.eligible,
  warnings: assessment.warnings,
});
