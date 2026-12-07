import { Prisma } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { BadRequestError, ConflictError, NotFoundError } from '../../utils/errors';
import { buildPaginationMeta } from '../../types/api.types';
import { NotificationService, logNotificationFailure } from '../notification/notification.service';
import { VehicleAccess, type VehicleActor } from './vehicle.access';
import {
  type AddVehiclePhotosInput,
  type AdminListVehiclesQuery,
  type CreateVehicleInput,
  type OperatorListVehiclesQuery,
  type ReviewVehicleInput,
  type UpdateVehicleInput,
} from './vehicle.validation';
import { MAX_VEHICLE_PHOTOS, VEHICLE_EDITABLE_STATUSES } from './vehicle.constant';
import {
  presentVehicle,
  presentVehicleDetail,
  vehicleBaseSelect,
  vehicleDetailSelect,
} from './vehicle.util';

type Db = typeof prisma | TransactionClient;

interface HistoryActor {
  id: string | null;
  role: string;
}

const actorFrom = (actor: VehicleActor): HistoryActor => ({ id: actor.id, role: actor.role });

const addHistory = async (
  tx: Db,
  vehicleId: string,
  actor: HistoryActor,
  entry: {
    action: Prisma.VehicleHistoryCreateInput['action'];
    fromStatus?: Prisma.VehicleHistoryCreateInput['fromStatus'];
    toStatus?: Prisma.VehicleHistoryCreateInput['toStatus'];
    reason?: string | null;
    metadata?: Prisma.InputJsonValue;
    documentId?: string;
    fromDocumentStatus?: Prisma.VehicleHistoryCreateInput['fromDocumentStatus'];
    toDocumentStatus?: Prisma.VehicleHistoryCreateInput['toDocumentStatus'];
  },
): Promise<void> => {
  await tx.vehicleHistory.create({
    data: {
      vehicleId,
      documentId: entry.documentId,
      action: entry.action,
      fromStatus: entry.fromStatus ?? null,
      toStatus: entry.toStatus ?? null,
      fromDocumentStatus: entry.fromDocumentStatus ?? null,
      toDocumentStatus: entry.toDocumentStatus ?? null,
      actorId: actor.id,
      actorRole: actor.role,
      reason: entry.reason ?? null,
      metadata: entry.metadata,
    },
  });
};

const toDate = (value: string | undefined): Date | undefined =>
  value ? new Date(value) : undefined;

const vehicleData = (input: CreateVehicleInput | UpdateVehicleInput) => ({
  ...input,
  registrationDate: toDate(input.registrationDate),
  registrationExpiryDate: toDate(input.registrationExpiryDate),
  insuranceStartDate: toDate(input.insuranceStartDate),
  insuranceExpiryDate: toDate(input.insuranceExpiryDate),
  inspectionDate: toDate(input.inspectionDate),
  inspectionExpiryDate: toDate(input.inspectionExpiryDate),
  imtRegistrationDate: toDate(input.imtRegistrationDate),
  tvdeRegistrationDate: toDate(input.tvdeRegistrationDate),
  tvdeRegistrationExpiryDate: toDate(input.tvdeRegistrationExpiryDate),
});

const assertPlateIsFree = async (licensePlate: string, exceptVehicleId?: string): Promise<void> => {
  const existing = await prisma.vehicle.findUnique({
    where: { licensePlate },
    select: { id: true },
  });

  if (existing && existing.id !== exceptVehicleId) {
    throw new ConflictError(`License plate "${licensePlate}" is already registered.`);
  }
};

const assertVinIsFree = async (
  vin: string | undefined,
  exceptVehicleId?: string,
): Promise<void> => {
  if (!vin) return;

  const existing = await prisma.vehicle.findUnique({
    where: { vin },
    select: { id: true },
  });

  if (existing && existing.id !== exceptVehicleId) {
    throw new ConflictError(`VIN "${vin}" is already registered.`);
  }
};

const toVehicleConflict = (err: unknown): never => {
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
    const target = (err.meta?.target as string[] | undefined)?.join(', ') ?? 'vehicle field';
    throw new ConflictError(`A vehicle with this ${target} already exists.`);
  }
  throw err;
};

const assertEditable = (status: string): void => {
  if (!(VEHICLE_EDITABLE_STATUSES as readonly string[]).includes(status)) {
    throw new BadRequestError(
      `A vehicle in ${status} status cannot be edited. Reinstate or reactivate it first.`,
      undefined,
      'VEHICLE_INVALID_STATE',
    );
  }
};

const findOperatorVehicleDetail = async (contextOperatorId: string, vehicleId: string) => {
  const vehicle = await prisma.vehicle.findFirst({
    where: { id: vehicleId, tvdeOperatorId: contextOperatorId },
    select: vehicleDetailSelect,
  });

  if (!vehicle) {
    throw new NotFoundError('Vehicle');
  }

  return vehicle;
};

const getOperatorContext = async (
  actor: VehicleActor,
  permission:
    | 'VEHICLE_VIEW'
    | 'VEHICLE_CREATE'
    | 'VEHICLE_UPDATE'
    | 'VEHICLE_SUSPEND'
    | 'VEHICLE_DEACTIVATE'
    | 'VEHICLE_DOCUMENT_MANAGE',
) => {
  const context = await VehicleAccess.getOperatorContext(actor);
  VehicleAccess.requirePermission(context, permission);
  return context;
};

const vehicleSearchWhere = (search?: string): Prisma.VehicleWhereInput =>
  search
    ? {
        OR: [
          { licensePlate: { contains: search, mode: 'insensitive' } },
          { vin: { contains: search, mode: 'insensitive' } },
          { brand: { contains: search, mode: 'insensitive' } },
          { model: { contains: search, mode: 'insensitive' } },
          { registrationNumber: { contains: search, mode: 'insensitive' } },
        ],
      }
    : {};

const createVehicle = async (actor: VehicleActor, input: CreateVehicleInput) => {
  const context = await getOperatorContext(actor, 'VEHICLE_CREATE');
  await assertPlateIsFree(input.licensePlate);
  await assertVinIsFree(input.vin);

  try {
    return await prisma.$transaction(async (tx) => {
      const created = await tx.vehicle.create({
        data: {
          ...vehicleData(input),
          tvdeOperatorId: context.operatorId,
          createdById: actor.id,
          approvalStatus: 'DRAFT',
        } as Prisma.VehicleUncheckedCreateInput,
        select: { id: true },
      });

      await addHistory(tx, created.id, actorFrom(actor), {
        action: 'CREATED',
        toStatus: 'DRAFT',
      });

      const vehicle = await tx.vehicle.findUniqueOrThrow({
        where: { id: created.id },
        select: vehicleDetailSelect,
      });

      return presentVehicleDetail(vehicle);
    });
  } catch (err) {
    return toVehicleConflict(err);
  }
};

const listOperatorVehicles = async (actor: VehicleActor, query: OperatorListVehiclesQuery) => {
  const context = await getOperatorContext(actor, 'VEHICLE_VIEW');
  const { page, limit, status, search } = query;

  const where: Prisma.VehicleWhereInput = {
    tvdeOperatorId: context.operatorId,
    ...(status ? { approvalStatus: status } : {}),
    ...vehicleSearchWhere(search),
  };

  const [total, vehicles] = await Promise.all([
    prisma.vehicle.count({ where }),
    prisma.vehicle.findMany({
      where,
      select: vehicleBaseSelect,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * limit,
      take: limit,
    }),
  ]);

  return {
    items: vehicles.map(presentVehicle),
    meta: buildPaginationMeta(total, page, limit),
  };
};

const getOperatorVehicle = async (actor: VehicleActor, vehicleId: string) => {
  const context = await getOperatorContext(actor, 'VEHICLE_VIEW');
  const vehicle = await findOperatorVehicleDetail(context.operatorId, vehicleId);
  return presentVehicleDetail(vehicle);
};

const updateOperatorVehicle = async (
  actor: VehicleActor,
  vehicleId: string,
  input: UpdateVehicleInput,
) => {
  const context = await getOperatorContext(actor, 'VEHICLE_UPDATE');
  const existing = await prisma.vehicle.findFirst({
    where: { id: vehicleId, tvdeOperatorId: context.operatorId },
    select: {
      id: true,
      approvalStatus: true,
      licensePlate: true,
      vin: true,
    },
  });

  if (!existing) throw new NotFoundError('Vehicle');
  assertEditable(existing.approvalStatus);
  if (input.licensePlate && input.licensePlate !== existing.licensePlate) {
    await assertPlateIsFree(input.licensePlate, existing.id);
  }
  if (input.vin && input.vin !== existing.vin) {
    await assertVinIsFree(input.vin, existing.id);
  }

  const requiresReview =
    existing.approvalStatus === 'APPROVED' || existing.approvalStatus === 'EXPIRED';
  const nextStatus = requiresReview ? 'PENDING_REVIEW' : existing.approvalStatus;

  try {
    return await prisma.$transaction(async (tx) => {
      await tx.vehicle.update({
        where: { id: existing.id },
        data: {
          ...vehicleData(input),
          ...(requiresReview && {
            approvalStatus: 'PENDING_REVIEW',
            previousStatus: existing.approvalStatus,
            submittedAt: new Date(),
            reviewedAt: null,
            reviewedById: null,
            approvedAt: null,
            adminNote: null,
          }),
        },
      });

      await addHistory(tx, existing.id, actorFrom(actor), {
        action: 'UPDATED',
        fromStatus: existing.approvalStatus,
        toStatus: nextStatus,
        metadata: {
          requiresReview,
          changedFields: Object.keys(input),
        },
      });

      const updated = await tx.vehicle.findUniqueOrThrow({
        where: { id: existing.id },
        select: vehicleDetailSelect,
      });

      return presentVehicleDetail(updated);
    });
  } catch (err) {
    return toVehicleConflict(err);
  }
};

const addVehiclePhotos = async (
  actor: VehicleActor,
  vehicleId: string,
  input: AddVehiclePhotosInput,
) => {
  const context = await getOperatorContext(actor, 'VEHICLE_UPDATE');
  const existing = await prisma.vehicle.findFirst({
    where: { id: vehicleId, tvdeOperatorId: context.operatorId },
    select: {
      id: true,
      approvalStatus: true,
      photoUrls: true,
    },
  });

  if (!existing) throw new NotFoundError('Vehicle');
  assertEditable(existing.approvalStatus);

  const newPhotoUrls = input.photos.filter((url) => !existing.photoUrls.includes(url));
  if (existing.photoUrls.length + newPhotoUrls.length > MAX_VEHICLE_PHOTOS) {
    throw new BadRequestError(
      `A vehicle can have a maximum of ${MAX_VEHICLE_PHOTOS} photos. It currently has ${existing.photoUrls.length}.`,
    );
  }

  const requiresReview =
    existing.approvalStatus === 'APPROVED' || existing.approvalStatus === 'EXPIRED';
  const nextStatus = requiresReview ? 'PENDING_REVIEW' : existing.approvalStatus;

  return prisma.$transaction(async (tx) => {
    await tx.vehicle.update({
      where: { id: existing.id },
      data: {
        photoUrls: { push: newPhotoUrls },
        ...(requiresReview && {
          approvalStatus: 'PENDING_REVIEW',
          previousStatus: existing.approvalStatus,
          submittedAt: new Date(),
          reviewedAt: null,
          reviewedById: null,
          approvedAt: null,
          adminNote: null,
        }),
      },
    });

    await addHistory(tx, existing.id, actorFrom(actor), {
      action: 'UPDATED',
      fromStatus: existing.approvalStatus,
      toStatus: nextStatus,
      metadata: { addedPhotos: newPhotoUrls.length, requiresReview },
    });

    const updated = await tx.vehicle.findUniqueOrThrow({
      where: { id: existing.id },
      select: vehicleDetailSelect,
    });

    return presentVehicleDetail(updated);
  });
};

const listAllVehicles = async (actor: VehicleActor, query: AdminListVehiclesQuery) => {
  VehicleAccess.assertAdmin(actor);
  const { page, limit, status, search, operatorId } = query;

  const where: Prisma.VehicleWhereInput = {
    ...(status ? { approvalStatus: status } : {}),
    ...(operatorId ? { tvdeOperatorId: operatorId } : {}),
    ...vehicleSearchWhere(search),
  };

  const [total, vehicles] = await Promise.all([
    prisma.vehicle.count({ where }),
    prisma.vehicle.findMany({
      where,
      select: vehicleBaseSelect,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * limit,
      take: limit,
    }),
  ]);

  return {
    items: vehicles.map(presentVehicle),
    meta: buildPaginationMeta(total, page, limit),
  };
};

const getVehicleById = async (actor: VehicleActor, vehicleId: string) => {
  VehicleAccess.assertAdmin(actor);
  const vehicle = await prisma.vehicle.findUnique({
    where: { id: vehicleId },
    select: vehicleDetailSelect,
  });

  if (!vehicle) throw new NotFoundError('Vehicle');
  return presentVehicleDetail(vehicle);
};

const getMyVehicle = async (userId: string) => {
  const driverProfile = await prisma.driverProfile.findUnique({
    where: { userId },
    select: { id: true },
  });

  if (!driverProfile) {
    throw new NotFoundError('Driver profile');
  }

  const assignment = await prisma.driverVehicleAssignment.findFirst({
    where: { driverProfileId: driverProfile.id, status: 'ACTIVE' },
    select: { vehicle: { select: vehicleDetailSelect } },
  });

  if (!assignment) {
    throw new NotFoundError('Vehicle', {
      message: 'No vehicle found for this driver. Please contact your Operator.',
    });
  }

  return presentVehicleDetail(assignment.vehicle);
};

/**
 * Legacy admin review route, kept compatible until the Part 7 document-aware review workflow is
 * completed in Phase 3. It still records the actor and a history row.
 */
const reviewVehicle = async (
  actor: VehicleActor,
  vehicleId: string,
  payload: ReviewVehicleInput,
) => {
  VehicleAccess.assertAdmin(actor);

  const vehicle = await prisma.vehicle.findUnique({
    where: { id: vehicleId },
    select: {
      approvalStatus: true,
      assignments: {
        where: { status: 'ACTIVE' },
        take: 1,
        select: { driverProfile: { select: { userId: true } } },
      },
    },
  });

  if (!vehicle) throw new NotFoundError('Vehicle');
  if (vehicle.approvalStatus === payload.approvalStatus) {
    throw new BadRequestError(`Vehicle is already ${payload.approvalStatus}.`);
  }

  const now = new Date();
  const updated = await prisma.$transaction(async (tx) => {
    const row = await tx.vehicle.update({
      where: { id: vehicleId },
      data: {
        approvalStatus: payload.approvalStatus,
        adminNote: payload.adminNote ?? null,
        reviewedAt: now,
        reviewedById: actor.id,
        ...(payload.approvalStatus === 'APPROVED' && {
          approvedAt: now,
          rejectionReason: null,
          suspensionReason: null,
        }),
        ...(payload.approvalStatus === 'REJECTED' && {
          rejectionReason: payload.adminNote,
          approvedAt: null,
        }),
        ...(payload.approvalStatus === 'SUSPENDED' && {
          suspensionReason: payload.adminNote,
          suspendedAt: now,
        }),
      },
      select: vehicleDetailSelect,
    });

    await addHistory(tx, vehicleId, actorFrom(actor), {
      action: payload.approvalStatus,
      fromStatus: vehicle.approvalStatus,
      toStatus: payload.approvalStatus,
      reason: payload.adminNote ?? null,
    });

    return presentVehicleDetail(row);
  });

  const driverUserId = vehicle.assignments[0]?.driverProfile.userId;
  const note = payload.adminNote ? ` Note: ${payload.adminNote}` : '';
  const notices: Partial<
    Record<typeof payload.approvalStatus, { title: string; message: string }>
  > = {
    APPROVED: { title: 'Vehicle approved', message: 'Your vehicle was approved for rides.' },
    REJECTED: { title: 'Vehicle rejected', message: `Your vehicle was rejected.${note}` },
    SUSPENDED: { title: 'Vehicle suspended', message: `Your vehicle was suspended.${note}` },
  };
  const notice = notices[payload.approvalStatus];

  if (notice && driverUserId) {
    void NotificationService.dispatch({
      userId: driverUserId,
      type: 'SYSTEM',
      ...notice,
      data: {
        vehicleId,
        approvalStatus: payload.approvalStatus,
        adminNote: payload.adminNote ?? null,
      },
    }).catch(logNotificationFailure('vehicle-review'));
  }

  return updated;
};

export const VehicleService = {
  createVehicle,
  listOperatorVehicles,
  getOperatorVehicle,
  updateOperatorVehicle,
  addVehiclePhotos,
  listAllVehicles,
  getVehicleById,
  getMyVehicle,
  reviewVehicle,
};
