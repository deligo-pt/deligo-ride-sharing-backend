import { Prisma, type DriverVehicleAssignmentStatus } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { AppError, BadRequestError, NotFoundError } from '../../utils/errors';
import { buildPaginationMeta } from '../../types/api.types';
import { VehicleExpiryService } from '../vehicle/vehicle.expiry.service';
import { EligibilityService } from '../driver/eligibility.service';
import { AssignmentAccess, type AssignmentActor } from './assignment.access';
import { lockDriverAssociation } from './assignment.closure';
import {
  LIVE_ASSIGNMENT_STATUSES,
  REPLACEABLE_ASSIGNMENT_STATUSES,
} from './assignment.constant';
import {
  assessDriverForAssignment,
  assessVehicleForAssignment,
  type AssignmentAssessment,
  type AssignmentReason,
  type DriverAssessmentRow,
  driverAssessmentSelect,
  type VehicleAssignmentAssessmentRow,
  vehicleAssignmentAssessmentSelect,
} from './assignment.eligibility';
import {
  assignmentDetailSelect,
  presentAssignmentDetail,
  presentCandidateDriver,
  presentCandidateVehicle,
  type AssignmentDetailRow,
} from './assignment.util';
import type {
  AdminListAssignmentsQuery,
  AssignmentHistoryQuery,
  CandidateQuery,
  ChangeAssignmentInput,
  CreateAssignmentInput,
  ListAssignmentsQuery,
  ReactivateAssignmentInput,
  SuspendAssignmentInput,
  TerminateAssignmentInput,
} from './assignment.validation';

type Db = typeof prisma | TransactionClient;

interface HistoryActor {
  id: string;
  role: string;
}

interface HistoryEntry {
  action: 'CREATED' | 'REPLACED' | 'SUSPENDED' | 'REACTIVATED' | 'TERMINATED';
  fromStatus?: DriverVehicleAssignmentStatus | null;
  toStatus?: DriverVehicleAssignmentStatus | null;
  reason?: string | null;
  metadata?: Prisma.InputJsonValue;
}

const actorFrom = (actor: AssignmentActor): HistoryActor => ({ id: actor.id, role: actor.role });

const addHistory = async (
  tx: TransactionClient,
  assignmentId: string,
  actor: HistoryActor,
  entry: HistoryEntry,
): Promise<void> => {
  await tx.driverVehicleAssignmentHistory.create({
    data: {
      assignmentId,
      action: entry.action,
      fromStatus: entry.fromStatus ?? null,
      toStatus: entry.toStatus ?? null,
      actorId: actor.id,
      actorRole: actor.role,
      reason: entry.reason ?? null,
      metadata: entry.metadata,
    },
  });
};

const operatorContext = async (
  actor: AssignmentActor,
  permission:
    | 'ASSIGNMENT_VIEW'
    | 'ASSIGNMENT_CREATE'
    | 'ASSIGNMENT_UPDATE'
    | 'ASSIGNMENT_SUSPEND'
    | 'ASSIGNMENT_REACTIVATE'
    | 'ASSIGNMENT_TERMINATE',
  options: { requireApproved?: boolean } = {},
) => {
  const context = await AssignmentAccess.getOperatorContext(actor);
  AssignmentAccess.requirePermission(context, permission);
  if (options.requireApproved !== false) AssignmentAccess.requireApprovedOperator(context);
  return context;
};

const invalidState = (
  status: DriverVehicleAssignmentStatus,
  action: string,
): AppError =>
  new AppError(
    `Cannot ${action} an assignment in ${status} status.`,
    409,
    'ASSIGNMENT_INVALID_STATE',
  );

const reasonSources = (prefix: string, reasons: AssignmentReason[]) =>
  reasons.map((entry) => ({
    path: `${prefix}.${entry.code}`,
    message: entry.message,
  }));

const assertAssignable = (
  driverAssessment: AssignmentAssessment,
  vehicleAssessment: AssignmentAssessment,
  options: { code?: string; message?: string } = {},
): void => {
  const driverSources = reasonSources('driver', driverAssessment.reasons);
  const vehicleSources = reasonSources('vehicle', vehicleAssessment.reasons);
  if (driverSources.length === 0 && vehicleSources.length === 0) return;

  const code =
    options.code ??
    (driverSources.length > 0 && vehicleSources.length > 0
      ? 'ASSIGNMENT_NOT_ELIGIBLE'
      : driverSources.length > 0
        ? 'ASSIGNMENT_DRIVER_NOT_ELIGIBLE'
        : 'ASSIGNMENT_VEHICLE_NOT_ELIGIBLE');

  throw new AppError(
    options.message ?? 'The Driver or Vehicle is not eligible for assignment.',
    409,
    code,
    [...driverSources, ...vehicleSources],
  );
};

const mapUniqueConflict = (err: unknown): never => {
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
    const target = err.meta?.target;
    const fields = Array.isArray(target) ? target.join(', ') : 'live assignment';
    throw new AppError(
      'The Driver or Vehicle already has a live assignment.',
      409,
      'ASSIGNMENT_CONFLICT',
      [
        {
          path: '',
          message: `A live assignment already exists for this ${fields}.`,
        },
      ],
    );
  }
  throw err;
};

/** The database's partial unique indexes are the final guard; this gives a useful 409 first. */
const assertNoConflict = async (
  db: Db,
  driverProfileId: string,
  vehicleId: string,
  excludeAssignmentId?: string,
): Promise<void> => {
  const exclude = excludeAssignmentId ? { id: { not: excludeAssignmentId } } : {};

  const [driverConflict, vehicleConflict] = await Promise.all([
    db.driverVehicleAssignment.findFirst({
      where: { ...exclude, driverProfileId, status: { in: LIVE_ASSIGNMENT_STATUSES } },
      select: { id: true, status: true, vehicleId: true },
    }),
    db.driverVehicleAssignment.findFirst({
      where: { ...exclude, vehicleId, status: { in: LIVE_ASSIGNMENT_STATUSES } },
      select: { id: true, status: true, driverProfileId: true },
    }),
  ]);

  if (!driverConflict && !vehicleConflict) return;

  const sources: Array<{ path: string; message: string }> = [];
  if (driverConflict) {
    sources.push({
      path: 'driverProfileId',
      message: `This Driver already has a live assignment (${driverConflict.id}, ${driverConflict.status}).`,
    });
  }
  if (vehicleConflict) {
    sources.push({
      path: 'vehicleId',
      message: `This Vehicle already has a live assignment (${vehicleConflict.id}, ${vehicleConflict.status}).`,
    });
  }

  throw new AppError(
    'The Driver or Vehicle already has a live assignment.',
    409,
    'ASSIGNMENT_CONFLICT',
    sources,
  );
};

const loadDriver = (db: Db, driverProfileId: string): Promise<DriverAssessmentRow | null> =>
  db.driverProfile.findUnique({
    where: { id: driverProfileId },
    select: driverAssessmentSelect,
  });

const loadVehicle = (db: Db, vehicleId: string): Promise<VehicleAssignmentAssessmentRow | null> =>
  db.vehicle.findUnique({
    where: { id: vehicleId },
    select: vehicleAssignmentAssessmentSelect,
  });

const loadParties = async (
  db: Db,
  driverProfileId: string,
  vehicleId: string,
  operatorId: string,
) => {
  const [driver, vehicle] = await Promise.all([
    loadDriver(db, driverProfileId),
    loadVehicle(db, vehicleId),
  ]);

  if (!driver) throw new NotFoundError('Driver profile');
  // Another Operator's Vehicle is intentionally a 404, not a 403, to prevent ID probing.
  if (!vehicle || vehicle.tvdeOperatorId !== operatorId) throw new NotFoundError('Vehicle');

  const now = new Date();
  return {
    driver,
    vehicle,
    now,
    driverAssessment: assessDriverForAssignment(driver, operatorId, now),
    vehicleAssessment: assessVehicleForAssignment(vehicle, operatorId, now),
  };
};

const findAssignmentDetail = async (
  db: Db,
  id: string,
  operatorId?: string,
): Promise<AssignmentDetailRow> => {
  const row = await db.driverVehicleAssignment.findFirst({
    where: { id, ...(operatorId ? { tvdeOperatorId: operatorId } : {}) },
    select: assignmentDetailSelect,
  });
  if (!row) throw new NotFoundError('Assignment');
  return row;
};

const detailById = (db: Db, id: string, operatorId?: string, now = new Date()) =>
  findAssignmentDetail(db, id, operatorId).then((row) => presentAssignmentDetail(row, now));

const setDriverOffline = async (tx: TransactionClient, driverProfileId: string): Promise<void> => {
  await tx.driverProfile.updateMany({
    where: { id: driverProfileId },
    data: { isAvailable: false, resumeOnlineAfterRide: false },
  });
};

// ---------------------------------------------------------------------------------------------
// Candidate selection
// ---------------------------------------------------------------------------------------------

const candidateSearchWhere = (search?: string): Prisma.DriverProfileWhereInput =>
  search
    ? {
        OR: [
          { licenseNumber: { contains: search, mode: 'insensitive' } },
          { imtDriverRegistrationNumber: { contains: search, mode: 'insensitive' } },
          { user: { is: { firstName: { contains: search, mode: 'insensitive' } } } },
          { user: { is: { lastName: { contains: search, mode: 'insensitive' } } } },
          { user: { is: { email: { contains: search, mode: 'insensitive' } } } },
          { user: { is: { phone: { contains: search, mode: 'insensitive' } } } },
        ],
      }
    : {};

const vehicleSearchWhere = (search?: string): Prisma.VehicleWhereInput =>
  search
    ? {
        OR: [
          { licensePlate: { contains: search, mode: 'insensitive' } },
          { brand: { contains: search, mode: 'insensitive' } },
          { model: { contains: search, mode: 'insensitive' } },
          { vin: { contains: search, mode: 'insensitive' } },
        ],
      }
    : {};

const listEligibleDrivers = async (actor: AssignmentActor, query: CandidateQuery) => {
  const context = await operatorContext(actor, 'ASSIGNMENT_VIEW', { requireApproved: false });
  const where: Prisma.DriverProfileWhereInput = {
    isDeleted: false,
    kycStatus: 'APPROVED',
    user: { is: { role: 'DRIVER', status: 'ACTIVE', isDeleted: false } },
    operatorAssociations: {
      some: { tvdeOperatorId: context.operatorId, status: 'ACTIVE' },
    },
    // A Driver who already holds a live assignment (including a suspension) is not available.
    vehicleAssignments: { none: { status: { in: LIVE_ASSIGNMENT_STATUSES } } },
    ...candidateSearchWhere(query.search),
  };

  const candidates = await prisma.driverProfile.findMany({
    where,
    select: driverAssessmentSelect,
    orderBy: { createdAt: 'desc' },
  });

  const now = new Date();
  const eligible = candidates
    .map((driver) => ({
      driver,
      assessment: assessDriverForAssignment(driver, context.operatorId, now),
    }))
    .filter((entry) => entry.assessment.eligible);

  const total = eligible.length;
  const items = eligible
    .slice((query.page - 1) * query.limit, query.page * query.limit)
    .map((entry) =>
      presentCandidateDriver(entry.driver, entry.assessment, context.operatorId),
    );

  return { items, meta: buildPaginationMeta(total, query.page, query.limit) };
};

const listEligibleVehicles = async (actor: AssignmentActor, query: CandidateQuery) => {
  const context = await operatorContext(actor, 'ASSIGNMENT_VIEW', { requireApproved: false });

  // Keep the vehicle status truthful before deciding it is assignable.
  await VehicleExpiryService.syncMatching({ tvdeOperatorId: context.operatorId });

  const where: Prisma.VehicleWhereInput = {
    tvdeOperatorId: context.operatorId,
    approvalStatus: 'APPROVED',
    assignments: { none: { status: { in: LIVE_ASSIGNMENT_STATUSES } } },
    ...vehicleSearchWhere(query.search),
  };

  const candidates = await prisma.vehicle.findMany({
    where,
    select: vehicleAssignmentAssessmentSelect,
    orderBy: { createdAt: 'desc' },
  });

  const now = new Date();
  const eligible = candidates
    .map((vehicle) => ({
      vehicle,
      assessment: assessVehicleForAssignment(vehicle, context.operatorId, now),
    }))
    .filter((entry) => entry.assessment.eligible);

  const total = eligible.length;
  const items = eligible
    .slice((query.page - 1) * query.limit, query.page * query.limit)
    .map((entry) => presentCandidateVehicle(entry.vehicle, entry.assessment));

  return { items, meta: buildPaginationMeta(total, query.page, query.limit) };
};

// ---------------------------------------------------------------------------------------------
// List / detail / history
// ---------------------------------------------------------------------------------------------

const assignmentSearchWhere = (search?: string): Prisma.DriverVehicleAssignmentWhereInput =>
  search
    ? {
        OR: [
          { driverProfile: { is: { licenseNumber: { contains: search, mode: 'insensitive' } } } },
          {
            driverProfile: {
              is: { user: { is: { firstName: { contains: search, mode: 'insensitive' } } } },
            },
          },
          {
            driverProfile: {
              is: { user: { is: { lastName: { contains: search, mode: 'insensitive' } } } },
            },
          },
          {
            driverProfile: {
              is: { user: { is: { email: { contains: search, mode: 'insensitive' } } } },
            },
          },
          {
            driverProfile: {
              is: { user: { is: { phone: { contains: search, mode: 'insensitive' } } } },
            },
          },
          { vehicle: { is: { licensePlate: { contains: search, mode: 'insensitive' } } } },
          { vehicle: { is: { brand: { contains: search, mode: 'insensitive' } } } },
          { vehicle: { is: { model: { contains: search, mode: 'insensitive' } } } },
        ],
      }
    : {};

const assignmentWhere = (
  query: ListAssignmentsQuery | AssignmentHistoryQuery,
  operatorId?: string,
): Prisma.DriverVehicleAssignmentWhereInput => ({
  ...(operatorId ? { tvdeOperatorId: operatorId } : {}),
  ...(query.status ? { status: query.status } : {}),
  ...(query.driverProfileId ? { driverProfileId: query.driverProfileId } : {}),
  ...(query.vehicleId ? { vehicleId: query.vehicleId } : {}),
  ...assignmentSearchWhere('search' in query ? query.search : undefined),
});

const listAssignmentsFor = async (
  query: ListAssignmentsQuery,
  operatorId?: string,
) => {
  const where = assignmentWhere(query, operatorId);
  const [total, rows] = await Promise.all([
    prisma.driverVehicleAssignment.count({ where }),
    prisma.driverVehicleAssignment.findMany({
      where,
      select: assignmentDetailSelect,
      orderBy: [{ assignedAt: 'desc' }, { createdAt: 'desc' }],
      skip: (query.page - 1) * query.limit,
      take: query.limit,
    }),
  ]);

  const now = new Date();
  return {
    items: rows.map((row) => presentAssignmentDetail(row, now)),
    meta: buildPaginationMeta(total, query.page, query.limit),
  };
};

const listOperatorAssignments = async (
  actor: AssignmentActor,
  query: ListAssignmentsQuery,
) => {
  const context = await operatorContext(actor, 'ASSIGNMENT_VIEW', { requireApproved: false });
  return listAssignmentsFor(query, context.operatorId);
};

const listAdminAssignments = async (
  actor: AssignmentActor,
  query: AdminListAssignmentsQuery,
) => {
  AssignmentAccess.assertAdmin(actor);
  return listAssignmentsFor(query, query.operatorId);
};

const listAssignmentHistoryFor = async (
  query: AssignmentHistoryQuery,
  operatorId?: string,
) => {
  const where = assignmentWhere(query, operatorId);
  const [total, rows] = await Promise.all([
    prisma.driverVehicleAssignment.count({ where }),
    prisma.driverVehicleAssignment.findMany({
      where,
      select: assignmentDetailSelect,
      orderBy: [{ assignedAt: 'desc' }, { createdAt: 'desc' }],
      skip: (query.page - 1) * query.limit,
      take: query.limit,
    }),
  ]);

  const now = new Date();
  return {
    items: rows.map((row) => presentAssignmentDetail(row, now)),
    meta: buildPaginationMeta(total, query.page, query.limit),
  };
};

const listOperatorAssignmentHistory = async (
  actor: AssignmentActor,
  query: AssignmentHistoryQuery,
) => {
  const context = await operatorContext(actor, 'ASSIGNMENT_VIEW', { requireApproved: false });
  return listAssignmentHistoryFor(query, context.operatorId);
};

const listAdminAssignmentHistory = async (
  actor: AssignmentActor,
  query: AdminListAssignmentsQuery,
) => {
  AssignmentAccess.assertAdmin(actor);
  return listAssignmentHistoryFor(query, query.operatorId);
};

const getOperatorAssignment = async (actor: AssignmentActor, id: string) => {
  const context = await operatorContext(actor, 'ASSIGNMENT_VIEW', { requireApproved: false });
  return detailById(prisma, id, context.operatorId);
};

const getAdminAssignment = async (actor: AssignmentActor, id: string) => {
  AssignmentAccess.assertAdmin(actor);
  return detailById(prisma, id);
};

const getOperatorAssignmentHistory = async (actor: AssignmentActor, id: string) => {
  const context = await operatorContext(actor, 'ASSIGNMENT_VIEW', { requireApproved: false });
  const row = await findAssignmentDetail(prisma, id, context.operatorId);
  return {
    assignmentId: row.id,
    history: row.history.map((entry) => entry),
  };
};

const getAdminAssignmentHistory = async (actor: AssignmentActor, id: string) => {
  AssignmentAccess.assertAdmin(actor);
  const row = await findAssignmentDetail(prisma, id);
  return {
    assignmentId: row.id,
    history: row.history.map((entry) => entry),
  };
};

// ---------------------------------------------------------------------------------------------
// Create / change / lifecycle
// ---------------------------------------------------------------------------------------------

const createAssignment = async (actor: AssignmentActor, input: CreateAssignmentInput) => {
  const context = await operatorContext(actor, 'ASSIGNMENT_CREATE');

  try {
    const created = await prisma.$transaction(async (tx) => {
      await lockDriverAssociation(tx, input.driverProfileId, context.operatorId);
      const parties = await loadParties(
        tx,
        input.driverProfileId,
        input.vehicleId,
        context.operatorId,
      );
      assertAssignable(parties.driverAssessment, parties.vehicleAssessment);
      await assertNoConflict(tx, input.driverProfileId, input.vehicleId);

      const assignment = await tx.driverVehicleAssignment.create({
        data: {
          driverProfileId: input.driverProfileId,
          vehicleId: input.vehicleId,
          tvdeOperatorId: context.operatorId,
          status: 'ACTIVE',
          assignedById: actor.id,
          assignedAt: parties.now,
          activatedAt: parties.now,
          notes: input.notes,
        },
        select: { id: true },
      });

      await addHistory(tx, assignment.id, actorFrom(actor), {
        action: 'CREATED',
        toStatus: 'ACTIVE',
        metadata: {
          driverProfileId: input.driverProfileId,
          vehicleId: input.vehicleId,
          operatorId: context.operatorId,
          assignedAt: parties.now.toISOString(),
        },
      });

      return detailById(tx, assignment.id, context.operatorId, parties.now);
    });

    void EligibilityService.observeDriverByProfileId(
      created.driverProfileId,
      'ASSIGNMENT_CHANGE',
    );
    return created;
  } catch (err) {
    return mapUniqueConflict(err);
  }
};

const changeAssignment = async (
  actor: AssignmentActor,
  id: string,
  input: ChangeAssignmentInput,
) => {
  const context = await operatorContext(actor, 'ASSIGNMENT_UPDATE');

  try {
    const changed = await prisma.$transaction(async (tx) => {
      const current = await findAssignmentDetail(tx, id, context.operatorId);
      if (!REPLACEABLE_ASSIGNMENT_STATUSES.includes(current.status)) {
        throw invalidState(current.status, 'change');
      }

      const nextDriverProfileId = input.driverProfileId ?? current.driverProfileId;
      await lockDriverAssociation(tx, nextDriverProfileId, context.operatorId);
      const nextVehicleId = input.vehicleId ?? current.vehicleId;
      if (
        nextDriverProfileId === current.driverProfileId &&
        nextVehicleId === current.vehicleId
      ) {
        throw new BadRequestError(
          'The replacement Driver and Vehicle are the same as the current assignment.',
          undefined,
          'ASSIGNMENT_UNCHANGED',
        );
      }

      const parties = await loadParties(
        tx,
        nextDriverProfileId,
        nextVehicleId,
        context.operatorId,
      );
      assertAssignable(parties.driverAssessment, parties.vehicleAssessment);
      await assertNoConflict(tx, nextDriverProfileId, nextVehicleId, current.id);

      // Status-guarded update: a concurrent suspend/change cannot also replace this row.
      const replaced = await tx.driverVehicleAssignment.updateMany({
        where: { id: current.id, status: 'ACTIVE' },
        data: {
          status: 'REPLACED',
          terminatedAt: parties.now,
          terminatedById: actor.id,
          terminationReason: input.reason,
        },
      });
      if (replaced.count === 0) throw invalidState(current.status, 'change');

      const replacement = await tx.driverVehicleAssignment.create({
        data: {
          driverProfileId: nextDriverProfileId,
          vehicleId: nextVehicleId,
          tvdeOperatorId: context.operatorId,
          status: 'ACTIVE',
          assignedById: actor.id,
          assignedAt: parties.now,
          activatedAt: parties.now,
          notes: input.notes ?? current.notes,
          previousAssignmentId: current.id,
        },
        select: { id: true },
      });

      if (current.driverProfileId !== nextDriverProfileId) {
        await setDriverOffline(tx, current.driverProfileId);
      }

      await addHistory(tx, current.id, actorFrom(actor), {
        action: 'REPLACED',
        fromStatus: 'ACTIVE',
        toStatus: 'REPLACED',
        reason: input.reason,
        metadata: {
          replacedByAssignmentId: replacement.id,
          before: {
            driverProfileId: current.driverProfileId,
            vehicleId: current.vehicleId,
          },
          after: {
            driverProfileId: nextDriverProfileId,
            vehicleId: nextVehicleId,
          },
        },
      });

      await addHistory(tx, replacement.id, actorFrom(actor), {
        action: 'CREATED',
        toStatus: 'ACTIVE',
        reason: input.reason,
        metadata: {
          previousAssignmentId: current.id,
          driverProfileId: nextDriverProfileId,
          vehicleId: nextVehicleId,
          operatorId: context.operatorId,
          assignedAt: parties.now.toISOString(),
        },
      });

      return detailById(tx, replacement.id, context.operatorId, parties.now);
    });

    const affected = [
      changed.driverProfileId,
      changed.previousAssignment?.driverProfileId,
    ].filter((value): value is string => typeof value === 'string');
    void EligibilityService.observeDriverProfiles(affected, 'ASSIGNMENT_CHANGE');
    return changed;
  } catch (err) {
    return mapUniqueConflict(err);
  }
};

const suspendAssignment = async (
  actor: AssignmentActor,
  id: string,
  input: SuspendAssignmentInput,
) => {
  const context = await operatorContext(actor, 'ASSIGNMENT_SUSPEND');

  const suspended = await prisma.$transaction(async (tx) => {
    const current = await findAssignmentDetail(tx, id, context.operatorId);
    if (current.status !== 'ACTIVE') throw invalidState(current.status, 'suspend');

    const now = new Date();
    const updated = await tx.driverVehicleAssignment.updateMany({
      where: { id: current.id, status: 'ACTIVE' },
      data: {
        status: 'SUSPENDED',
        suspendedAt: now,
        suspendedById: actor.id,
        suspensionReason: input.reason,
      },
    });
    if (updated.count === 0) throw invalidState(current.status, 'suspend');
    await setDriverOffline(tx, current.driverProfileId);

    await addHistory(tx, current.id, actorFrom(actor), {
      action: 'SUSPENDED',
      fromStatus: 'ACTIVE',
      toStatus: 'SUSPENDED',
      reason: input.reason,
      metadata: { previousStatus: 'ACTIVE' },
    });

    return detailById(tx, current.id, context.operatorId, now);
  });

  void EligibilityService.observeDriverByProfileId(
    suspended.driverProfileId,
    'ASSIGNMENT_CHANGE',
  );
  return suspended;
};

const reactivateAssignment = async (
  actor: AssignmentActor,
  id: string,
  input: ReactivateAssignmentInput,
) => {
  const context = await operatorContext(actor, 'ASSIGNMENT_REACTIVATE');

  try {
    const reactivated = await prisma.$transaction(async (tx) => {
      const current = await findAssignmentDetail(tx, id, context.operatorId);
      if (current.status !== 'SUSPENDED') throw invalidState(current.status, 'reactivate');
      await lockDriverAssociation(tx, current.driverProfileId, context.operatorId);

      const parties = await loadParties(
        tx,
        current.driverProfileId,
        current.vehicleId,
        context.operatorId,
      );
      assertAssignable(parties.driverAssessment, parties.vehicleAssessment, {
        code: 'ASSIGNMENT_REACTIVATION_BLOCKED',
        message: 'The assignment cannot be reactivated while the Driver or Vehicle is not eligible.',
      });
      await assertNoConflict(tx, current.driverProfileId, current.vehicleId, current.id);

      const updated = await tx.driverVehicleAssignment.updateMany({
        where: { id: current.id, status: 'SUSPENDED' },
        data: {
          status: 'ACTIVE',
          activatedAt: parties.now,
          suspendedAt: null,
          suspendedById: null,
          suspensionReason: null,
        },
      });
      if (updated.count === 0) throw invalidState(current.status, 'reactivate');

      await addHistory(tx, current.id, actorFrom(actor), {
        action: 'REACTIVATED',
        fromStatus: 'SUSPENDED',
        toStatus: 'ACTIVE',
        reason: input.note ?? null,
        metadata: { previousStatus: 'SUSPENDED' },
      });

      return detailById(tx, current.id, context.operatorId, parties.now);
    });

    void EligibilityService.observeDriverByProfileId(
      reactivated.driverProfileId,
      'ASSIGNMENT_CHANGE',
    );
    return reactivated;
  } catch (err) {
    return mapUniqueConflict(err);
  }
};

const terminateAssignment = async (
  actor: AssignmentActor,
  id: string,
  input: TerminateAssignmentInput,
) => {
  const context = await operatorContext(actor, 'ASSIGNMENT_TERMINATE');

  const terminated = await prisma.$transaction(async (tx) => {
    const current = await findAssignmentDetail(tx, id, context.operatorId);
    if (current.status !== 'ACTIVE' && current.status !== 'SUSPENDED') {
      throw invalidState(current.status, 'terminate');
    }

    const now = new Date();
    const updated = await tx.driverVehicleAssignment.updateMany({
      where: { id: current.id, status: { in: ['ACTIVE', 'SUSPENDED'] } },
      data: {
        status: 'TERMINATED',
        terminatedAt: now,
        terminatedById: actor.id,
        terminationReason: input.reason,
      },
    });
    if (updated.count === 0) throw invalidState(current.status, 'terminate');
    await setDriverOffline(tx, current.driverProfileId);

    await addHistory(tx, current.id, actorFrom(actor), {
      action: 'TERMINATED',
      fromStatus: current.status,
      toStatus: 'TERMINATED',
      reason: input.reason,
      metadata: { previousStatus: current.status },
    });

    return detailById(tx, current.id, context.operatorId, now);
  });

  void EligibilityService.observeDriverByProfileId(
    terminated.driverProfileId,
    'ASSIGNMENT_CHANGE',
  );
  return terminated;
};

export const AssignmentService = {
  listEligibleDrivers,
  listEligibleVehicles,
  listOperatorAssignments,
  listAdminAssignments,
  listOperatorAssignmentHistory,
  listAdminAssignmentHistory,
  getOperatorAssignment,
  getAdminAssignment,
  getOperatorAssignmentHistory,
  getAdminAssignmentHistory,
  createAssignment,
  changeAssignment,
  suspendAssignment,
  reactivateAssignment,
  terminateAssignment,
};
