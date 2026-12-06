import { Prisma } from '@prisma/client';
import type { DriverProfile, Vehicle } from '@prisma/client';
import prisma from '../../config/db';
import { CreateVehicleInput, UpdateVehicleInput, ReviewVehicleInput } from './vehicle.validation';
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from '../../utils/errors';
import { OperatorService } from '../operator/operator.service';
import { NotificationService, logNotificationFailure } from '../notification/notification.service';
import { activeAssignmentArgs } from './vehicle.util';

const vehicleFields = {
  id: true,
  tvdeOperatorId: true,
  vehicleClass: true,
  vehicleType: true,
  brand: true,
  model: true,
  year: true,
  color: true,
  licensePlate: true,
  capacity: true,
  registrationDocumentUrl: true,
  registrationExpiryDate: true,
  insuranceDocumentUrl: true,
  insuranceExpiryDate: true,
  photoUrls: true,
  approvalStatus: true,
  adminNote: true,
  reviewedAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

const vehicleSelect = {
  ...vehicleFields,
  assignments: {
    ...activeAssignmentArgs,
    select: {
      driverProfile: {
        select: {
          id: true,
          licenseNumber: true,
          user: {
            select: { id: true, firstName: true, lastName: true, email: true },
          },
        },
      },
    },
  },
} as const;

type VehicleRow = Prisma.VehicleGetPayload<{ select: typeof vehicleSelect }>;

type VehicleView = Omit<VehicleRow, 'assignments'> & {
  driverProfile: VehicleRow['assignments'][number]['driverProfile'] | null;
};

/** Keeps the response shape of a vehicle carrying its current driver as `driverProfile`. */
const presentVehicle = ({ assignments, ...vehicle }: VehicleRow): VehicleView => ({
  ...vehicle,
  driverProfile: assignments[0]?.driverProfile ?? null,
});

const getDriverProfile = async (userId: string): Promise<DriverProfile> => {
  const driverProfile = await prisma.driverProfile.findUnique({ where: { userId } });

  if (!driverProfile) {
    throw new NotFoundError('Driver profile', {
      message: 'Driver profile not found. You must be a registered driver to manage a vehicle.',
    });
  }

  return driverProfile;
};

/** The Vehicle of the driver's ACTIVE assignment, or null. */
const findCurrentVehicle = async (driverProfileId: string): Promise<Vehicle | null> => {
  const assignment = await prisma.driverVehicleAssignment.findFirst({
    where: { driverProfileId, status: 'ACTIVE' },
    select: { vehicle: true },
  });
  return assignment?.vehicle ?? null;
};

const assertPlateIsFree = async (licensePlate: string, exceptVehicleId?: string): Promise<void> => {
  const existingPlate = await prisma.vehicle.findUnique({ where: { licensePlate } });

  if (existingPlate && existingPlate.id !== exceptVehicleId) {
    throw new BadRequestError(
      `License plate "${licensePlate}" is already registered to another vehicle.`,
    );
  }
};

/** A vehicle that belongs to an Operator is managed by that Operator, not by the driver using it. */
const assertDriverMayEdit = (vehicle: Vehicle): void => {
  if (vehicle.tvdeOperatorId !== null) {
    throw new ForbiddenError(
      'This vehicle is managed by your Operator and cannot be edited by you.',
    );
  }
};

const toDate = (value: string | undefined): Date | undefined =>
  value ? new Date(value) : undefined;

/**
 * A driver registers their own vehicle. It is created under the driver's Operator when the driver
 * has an ACTIVE association, otherwise it stays unaffiliated until an Operator takes it over, and
 * it becomes the driver's ACTIVE assignment. The vehicle and the assignment are separate records:
 * ending the assignment later does not touch the vehicle.
 */
const createVehicle = async (userId: string, payload: CreateVehicleInput) => {
  const driverProfile = await getDriverProfile(userId);

  if (await findCurrentVehicle(driverProfile.id)) {
    throw new BadRequestError(
      'A vehicle is already registered for this driver profile. Use PATCH to update it.',
    );
  }

  await assertPlateIsFree(payload.licensePlate);

  // TERMINATION_REQUESTED is still operational until the other party confirms, so a vehicle
  // registered during that window belongs to the same Operator.
  const association = await prisma.driverOperatorAssociation.findFirst({
    where: {
      driverProfileId: driverProfile.id,
      status: { in: ['ACTIVE', 'TERMINATION_REQUESTED'] },
    },
    select: { tvdeOperatorId: true },
  });

  // An Operator-managed vehicle needs an approved Operator. Without an association the vehicle
  // is the driver's own and stays unaffiliated (and not dispatchable in production).
  if (association) {
    await OperatorService.assertApprovedForVehicles(association.tvdeOperatorId);
  }

  try {
    return await prisma.$transaction(async (tx) => {
      const created = await tx.vehicle.create({
        data: {
          ...payload,
          registrationExpiryDate: toDate(payload.registrationExpiryDate),
          insuranceExpiryDate: toDate(payload.insuranceExpiryDate),
          tvdeOperatorId: association?.tvdeOperatorId ?? null,
        },
        select: { id: true },
      });

      await tx.driverVehicleAssignment.create({
        data: {
          driverProfileId: driverProfile.id,
          vehicleId: created.id,
          status: 'ACTIVE',
          assignedById: userId,
          activatedAt: new Date(),
        },
      });

      return presentVehicle(
        await tx.vehicle.findUniqueOrThrow({ where: { id: created.id }, select: vehicleSelect }),
      );
    });
  } catch (err: unknown) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      throw new ConflictError('This vehicle or driver already has an active assignment.');
    }
    throw err;
  }
};

const getMyVehicle = async (userId: string) => {
  const driverProfile = await getDriverProfile(userId);

  const assignment = await prisma.driverVehicleAssignment.findFirst({
    where: { driverProfileId: driverProfile.id, status: 'ACTIVE' },
    select: { vehicle: { select: vehicleSelect } },
  });

  if (!assignment) {
    throw new NotFoundError('Vehicle', {
      message: 'No vehicle found for this driver. Please register your vehicle first.',
    });
  }

  return presentVehicle(assignment.vehicle);
};

const getAllVehicles = async (statusFilter?: string) => {
  const vehicles = await prisma.vehicle.findMany({
    where: statusFilter
      ? { approvalStatus: statusFilter as 'PENDING_REVIEW' | 'APPROVED' | 'REJECTED' | 'SUSPENDED' }
      : undefined,
    select: vehicleSelect,
    orderBy: { createdAt: 'desc' },
  });

  return vehicles.map(presentVehicle);
};

const updateMyVehicle = async (userId: string, payload: UpdateVehicleInput) => {
  const driverProfile = await getDriverProfile(userId);
  const existingVehicle = await findCurrentVehicle(driverProfile.id);

  if (!existingVehicle) {
    throw new NotFoundError('Vehicle', {
      message: 'No vehicle found. Please register a vehicle first.',
    });
  }

  assertDriverMayEdit(existingVehicle);

  if (payload.licensePlate && payload.licensePlate !== existingVehicle.licensePlate) {
    await assertPlateIsFree(payload.licensePlate, existingVehicle.id);
  }

  const updated = await prisma.vehicle.update({
    where: { id: existingVehicle.id },
    data: {
      ...payload,
      registrationExpiryDate: toDate(payload.registrationExpiryDate),
      insuranceExpiryDate: toDate(payload.insuranceExpiryDate),

      approvalStatus: 'PENDING_REVIEW',
      adminNote: null,
      reviewedAt: null,
    },
    select: vehicleSelect,
  });

  return presentVehicle(updated);
};

const addVehiclePhotos = async (userId: string, photoUrls: string[]) => {
  const driverProfile = await getDriverProfile(userId);
  const vehicle = await findCurrentVehicle(driverProfile.id);

  if (!vehicle) {
    throw new NotFoundError('Vehicle', {
      message: 'No vehicle found. Please register a vehicle before uploading photos.',
    });
  }

  assertDriverMayEdit(vehicle);

  const newPhotoUrls = photoUrls.filter((url) => !vehicle.photoUrls.includes(url));
  const existingPhotoCount = vehicle.photoUrls.length;
  if (existingPhotoCount + newPhotoUrls.length > 5) {
    throw new BadRequestError(
      `You can upload a maximum of 5 vehicle photos. You currently have ${existingPhotoCount} and are trying to add ${newPhotoUrls.length} more.`,
    );
  }

  const updated = await prisma.vehicle.update({
    where: { id: vehicle.id },
    data: {
      photoUrls: { push: newPhotoUrls },

      approvalStatus: 'PENDING_REVIEW',
      adminNote: null,
      reviewedAt: null,
    },
    select: vehicleSelect,
  });

  return presentVehicle(updated);
};

const reviewVehicle = async (vehicleId: string, payload: ReviewVehicleInput) => {
  const vehicle = await prisma.vehicle.findUnique({
    where: { id: vehicleId },
    select: {
      approvalStatus: true,
      assignments: {
        ...activeAssignmentArgs,
        select: { driverProfile: { select: { userId: true } } },
      },
    },
  });

  if (!vehicle) {
    throw new NotFoundError('Vehicle');
  }

  if (vehicle.approvalStatus === payload.approvalStatus) {
    throw new BadRequestError(`Vehicle is already ${payload.approvalStatus}.`);
  }

  const updated = await prisma.vehicle.update({
    where: { id: vehicleId },
    data: {
      approvalStatus: payload.approvalStatus,
      adminNote: payload.adminNote ?? null,
      reviewedAt: new Date(),
    },
    select: vehicleSelect,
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

  return presentVehicle(updated);
};

export const VehicleService = {
  createVehicle,
  getMyVehicle,
  getAllVehicles,
  updateMyVehicle,
  addVehiclePhotos,
  reviewVehicle,
};
