import { Prisma, type VehicleApprovalStatus } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { BadRequestError, ConflictError, NotFoundError } from '../../utils/errors';
import { buildPaginationMeta } from '../../types/api.types';
import { isAdminRole } from '../../utils/roles';
import { VehicleAccess, type VehicleActor } from './vehicle.access';
import { VehicleExpiryService } from './vehicle.expiry.service';
import { notifyVehicleParties } from './vehicle.notification';
import { EligibilityService } from '../driver/eligibility.service';
import {
  assertPrivateFiles,
  signStoredFile,
  storePrivateFile,
} from '../../utils/private-file.util';
import { adminAuditContext, type AdminActionContext } from '../admin/admin-actor';
import { registerAuditProjection } from '../admin/admin-audit.projection';
import { AdminAuditService, validateAuditReason } from '../admin/admin-audit.service';
import {
  type AddVehicleDocumentInput,
  type AddVehiclePhotosInput,
  type AdminListVehiclesQuery,
  type CreateVehicleInput,
  type OperatorListVehiclesQuery,
  type ReviewVehicleDocumentInput,
  type ReviewVehicleInput,
  type UpdateVehicleInput,
} from './vehicle.validation';
import {
  MAX_VEHICLE_PHOTOS,
  MANDATORY_VEHICLE_DOCUMENT_CATEGORIES,
  VEHICLE_EDITABLE_STATUSES,
  VEHICLE_SUBMITTABLE_STATUSES,
} from './vehicle.constant';
import {
  presentVehicle,
  presentVehicleDetail,
  presentVehicleDocument,
  vehicleBaseSelect,
  vehicleDetailSelect,
  vehicleDocumentSelect,
  type VehicleDetailRow,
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

/** The request names private storage keys; the columns keep their older `...Url` names. */
const documentKeys = (input: CreateVehicleInput | UpdateVehicleInput) => ({
  registrationDocumentKey: input.registrationDocumentKey,
  insuranceDocumentKey: input.insuranceDocumentKey,
  inspectionDocumentKey: input.inspectionDocumentKey,
  tvdeRegistrationEvidenceKey: input.tvdeRegistrationEvidenceKey,
});

const vehicleData = ({
  registrationDocumentKey,
  insuranceDocumentKey,
  inspectionDocumentKey,
  tvdeRegistrationEvidenceKey,
  ...input
}: CreateVehicleInput | UpdateVehicleInput) => ({
  ...input,
  registrationDocumentUrl: registrationDocumentKey,
  insuranceDocumentUrl: insuranceDocumentKey,
  inspectionDocumentUrl: inspectionDocumentKey,
  tvdeRegistrationEvidenceUrl: tvdeRegistrationEvidenceKey,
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

registerAuditProjection('VEHICLE', [{ path: 'status', masking: 'NONE' }]);
registerAuditProjection('VEHICLE_DOCUMENT', [{ path: 'status', masking: 'NONE' }]);

/**
 * The AdminAuditLog entry for an administrator's Vehicle action, in the same transaction as the
 * change. Does nothing for an Operator or Fleet Manager: their actions are in the Vehicle history.
 */
const auditAdminVehicleAction = async (
  tx: TransactionClient,
  actor: VehicleActor,
  entry: {
    eventType: string;
    action: 'APPROVE' | 'REJECT' | 'STATUS_CHANGE' | 'VERIFY';
    resourceType: 'VEHICLE' | 'VEHICLE_DOCUMENT';
    resourceId: string;
    from: string;
    to: string;
    reason?: string | null;
  },
): Promise<void> => {
  if (!isAdminRole(actor.role)) return;
  const admin = actor.admin ?? { userId: actor.id, role: actor.role };
  const { from, to, reason, ...rest } = entry;
  await AdminAuditService.record(tx, {
    ...adminAuditContext(admin),
    ...rest,
    module: 'vehicle',
    permissionCode: 'admin:vehicle-document:verify',
    // The full reason stays in the Vehicle history; the audit log refuses personal data.
    reason: reason && validateAuditReason(reason) === null ? reason : null,
    before: { status: from },
    after: { status: to },
  });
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

const documentCategoryLabel: Record<string, string> = {
  VEHICLE_REGISTRATION_CERTIFICATE: 'vehicle registration certificate',
  INSURANCE_CERTIFICATE: 'insurance certificate',
  PERIODIC_INSPECTION_CERTIFICATE: 'periodic inspection certificate',
  TVDE_REGISTRATION_EVIDENCE: 'TVDE registration evidence',
  OTHER: 'other document',
};

const currentDocumentsOf = (vehicle: VehicleDetailRow) =>
  vehicle.documents.filter((document) => document.isCurrent);

const isPast = (date: Date | null, now: Date): boolean =>
  date !== null && date.getTime() <= now.getTime();

const assertVehicleReadyForSubmission = (vehicle: VehicleDetailRow, now: Date): void => {
  const missingFields = [
    [vehicle.tvdeOperatorId, 'operator'],
    [vehicle.registrationNumber, 'registrationNumber'],
    [vehicle.registrationAuthority, 'registrationAuthority'],
    [vehicle.registrationDate, 'registrationDate'],
    [vehicle.registrationExpiryDate, 'registrationExpiryDate'],
    [vehicle.insuranceProvider, 'insuranceProvider'],
    [vehicle.insurancePolicyNumber, 'insurancePolicyNumber'],
    [vehicle.insuranceStartDate, 'insuranceStartDate'],
    [vehicle.insuranceExpiryDate, 'insuranceExpiryDate'],
    [vehicle.inspectionType, 'inspectionType'],
    [vehicle.inspectionDate, 'inspectionDate'],
    [vehicle.inspectionExpiryDate, 'inspectionExpiryDate'],
  ]
    .filter(([value]) => !value)
    .map(([, label]) => label as string);

  if (missingFields.length > 0) {
    throw new BadRequestError(
      'Vehicle information is incomplete. Complete the required fields before submitting.',
      { missingFields },
      'VEHICLE_INCOMPLETE',
    );
  }

  const expiredFields = [
    [vehicle.registrationExpiryDate, 'registrationExpiryDate'],
    [vehicle.insuranceExpiryDate, 'insuranceExpiryDate'],
    [vehicle.inspectionExpiryDate, 'inspectionExpiryDate'],
  ]
    .filter(([date]) => isPast(date as Date | null, now))
    .map(([, label]) => label as string);

  if (expiredFields.length > 0) {
    throw new BadRequestError(
      'Vehicle information contains an expired date. Renew it before submitting.',
      { expiredFields },
      'VEHICLE_DATA_EXPIRED',
    );
  }

  const current = currentDocumentsOf(vehicle);
  const documentsToCheck = MANDATORY_VEHICLE_DOCUMENT_CATEGORIES;

  const missingDocuments: string[] = [];
  const invalidDocuments: string[] = [];
  const expiredDocuments: string[] = [];

  for (const category of documentsToCheck) {
    const document = current.find((row) => row.category === category);
    if (!document) {
      missingDocuments.push(documentCategoryLabel[category]);
      continue;
    }

    if (
      document.status === 'REJECTED' ||
      document.status === 'RESUBMISSION_REQUIRED' ||
      document.status === 'EXPIRED'
    ) {
      invalidDocuments.push(documentCategoryLabel[category]);
    }

    if (isPast(document.expiresAt, now)) {
      expiredDocuments.push(documentCategoryLabel[category]);
    }
  }

  if (missingDocuments.length > 0 || invalidDocuments.length > 0 || expiredDocuments.length > 0) {
    throw new BadRequestError(
      'Vehicle documents are not ready for submission.',
      { missingDocuments, invalidDocuments, expiredDocuments },
      'VEHICLE_DOCUMENTS_NOT_READY',
    );
  }

  if (isPast(vehicle.tvdeRegistrationExpiryDate, now)) {
    throw new BadRequestError(
      'The TVDE registration has expired and must be renewed before submitting.',
      undefined,
      'VEHICLE_DATA_EXPIRED',
    );
  }
};

const assertVehicleReadyForApproval = (vehicle: VehicleDetailRow, now: Date): void => {
  assertVehicleReadyForSubmission(vehicle, now);

  const current = currentDocumentsOf(vehicle);
  const documentsToCheck = MANDATORY_VEHICLE_DOCUMENT_CATEGORIES;

  const unverifiedDocuments = documentsToCheck.filter((category) => {
    const document = current.find((row) => row.category === category);
    return document?.status !== 'VERIFIED';
  });

  if (unverifiedDocuments.length > 0) {
    throw new BadRequestError(
      'Every mandatory vehicle document must be verified before approval.',
      {
        unverifiedDocuments: unverifiedDocuments.map((category) => documentCategoryLabel[category]),
      },
      'VEHICLE_NOT_COMPLIANT',
    );
  }
};

const documentSyncData = (
  category: AddVehicleDocumentInput['category'],
  input: AddVehicleDocumentInput,
): Prisma.VehicleUncheckedUpdateInput => {
  const expiresAt = toDate(input.expiresAt);

  switch (category) {
    case 'VEHICLE_REGISTRATION_CERTIFICATE':
      return {
        registrationDocumentUrl: input.storageKey,
        ...(expiresAt && { registrationExpiryDate: expiresAt }),
      };
    case 'INSURANCE_CERTIFICATE':
      return {
        insuranceDocumentUrl: input.storageKey,
        ...(expiresAt && { insuranceExpiryDate: expiresAt }),
      };
    case 'PERIODIC_INSPECTION_CERTIFICATE':
      return {
        inspectionDocumentUrl: input.storageKey,
        ...(expiresAt && { inspectionExpiryDate: expiresAt }),
      };
    case 'TVDE_REGISTRATION_EVIDENCE':
      return {
        tvdeRegistrationEvidenceUrl: input.storageKey,
        ...(expiresAt && { tvdeRegistrationExpiryDate: expiresAt }),
      };
    default:
      return {};
  }
};

const documentHistoryAction = (
  status: 'UNDER_REVIEW' | 'VERIFIED' | 'REJECTED' | 'RESUBMISSION_REQUIRED',
): Prisma.VehicleHistoryCreateInput['action'] => {
  if (status === 'UNDER_REVIEW') return 'DOCUMENT_UNDER_REVIEW';
  if (status === 'VERIFIED') return 'DOCUMENT_VERIFIED';
  return 'DOCUMENT_REJECTED';
};

const findVehicleForOperatorAction = async (
  actor: VehicleActor,
  vehicleId: string,
  permission:
    | 'VEHICLE_VIEW'
    | 'VEHICLE_CREATE'
    | 'VEHICLE_UPDATE'
    | 'VEHICLE_DOCUMENT_MANAGE'
    | 'VEHICLE_SUSPEND'
    | 'VEHICLE_DEACTIVATE',
): Promise<{ vehicle: VehicleDetailRow; operatorId: string }> => {
  const context = await getOperatorContext(actor, permission);
  const vehicle = await findOperatorVehicleDetail(context.operatorId, vehicleId);
  return { vehicle, operatorId: context.operatorId };
};

const findVehicleForAdminOrOperatorAction = async (
  actor: VehicleActor,
  vehicleId: string,
  operatorPermission: 'VEHICLE_SUSPEND' | 'VEHICLE_DEACTIVATE',
): Promise<VehicleDetailRow> => {
  if (isAdminRole(actor.role)) {
    const vehicle = await prisma.vehicle.findUnique({
      where: { id: vehicleId },
      select: vehicleDetailSelect,
    });
    if (!vehicle) throw new NotFoundError('Vehicle');
    return vehicle;
  }

  const { vehicle } = await findVehicleForOperatorAction(actor, vehicleId, operatorPermission);
  return vehicle;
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
  await assertPrivateFiles('vehicle-documents', context.operatorId, documentKeys(input));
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

  await VehicleExpiryService.syncMatching({
    tvdeOperatorId: context.operatorId,
    ...vehicleSearchWhere(search),
  });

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
  // Ownership first: syncVehicle writes, so it must never run for another Operator's vehicle.
  await findOperatorVehicleDetail(context.operatorId, vehicleId);
  await VehicleExpiryService.syncVehicle(vehicleId);
  const vehicle = await findOperatorVehicleDetail(context.operatorId, vehicleId);
  return presentVehicleDetail(vehicle);
};

/** After commit: an APPROVED vehicle that went back to review can no longer be driven. */
const observeAssignedDrivers = (vehicleId: string): void => {
  void EligibilityService.observeDriversForVehicle(vehicleId, 'VEHICLE_CHANGE');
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
  await assertPrivateFiles('vehicle-documents', context.operatorId, documentKeys(input));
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
    const result = await prisma.$transaction(async (tx) => {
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

    if (requiresReview) observeAssignedDrivers(existing.id);
    return result;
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

  const result = await prisma.$transaction(async (tx) => {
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

  if (requiresReview) observeAssignedDrivers(existing.id);
  return result;
};

const submitVehicle = async (actor: VehicleActor, vehicleId: string) => {
  const { vehicle } = await findVehicleForOperatorAction(actor, vehicleId, 'VEHICLE_UPDATE');

  if (!(VEHICLE_SUBMITTABLE_STATUSES as readonly string[]).includes(vehicle.approvalStatus)) {
    throw new BadRequestError(
      `A vehicle in ${vehicle.approvalStatus} status cannot be submitted for review.`,
      undefined,
      'VEHICLE_INVALID_STATE',
    );
  }

  const now = new Date();
  assertVehicleReadyForSubmission(vehicle, now);
  const action: Prisma.VehicleHistoryCreateInput['action'] =
    vehicle.approvalStatus === 'REJECTED' || vehicle.approvalStatus === 'EXPIRED'
      ? 'RESUBMITTED'
      : 'SUBMITTED';

  return prisma.$transaction(async (tx) => {
    await tx.vehicle.update({
      where: { id: vehicle.id },
      data: {
        approvalStatus: 'PENDING_REVIEW',
        submittedAt: now,
        rejectionReason: null,
        reviewedAt: null,
        reviewedById: null,
        adminNote: null,
      },
    });

    await addHistory(tx, vehicle.id, actorFrom(actor), {
      action,
      fromStatus: vehicle.approvalStatus,
      toStatus: 'PENDING_REVIEW',
    });

    const updated = await tx.vehicle.findUniqueOrThrow({
      where: { id: vehicle.id },
      select: vehicleDetailSelect,
    });

    return presentVehicleDetail(updated);
  });
};

const addVehicleDocument = async (
  actor: VehicleActor,
  vehicleId: string,
  input: AddVehicleDocumentInput,
) => {
  const { vehicle, operatorId } = await findVehicleForOperatorAction(
    actor,
    vehicleId,
    'VEHICLE_DOCUMENT_MANAGE',
  );

  assertEditable(vehicle.approvalStatus);
  await assertPrivateFiles('vehicle-documents', operatorId, {
    storageKey: input.storageKey,
  });

  const now = new Date();
  const expiresAt = toDate(input.expiresAt);
  const issuedAt = toDate(input.issuedAt);
  const isMandatoryCategory = (MANDATORY_VEHICLE_DOCUMENT_CATEGORIES as readonly string[]).includes(
    input.category,
  );

  if (isMandatoryCategory && !expiresAt) {
    throw new BadRequestError(
      `An expiry date is required for the ${documentCategoryLabel[input.category]}.`,
      undefined,
      'VEHICLE_DOCUMENT_EXPIRY_REQUIRED',
    );
  }

  if (expiresAt && expiresAt.getTime() <= now.getTime() && isMandatoryCategory) {
    throw new BadRequestError(
      `The ${documentCategoryLabel[input.category]} expiry date must be in the future.`,
      undefined,
      'VEHICLE_DOCUMENT_EXPIRED',
    );
  }

  const requiresReview =
    vehicle.approvalStatus === 'APPROVED' || vehicle.approvalStatus === 'EXPIRED';
  const nextStatus: VehicleApprovalStatus = requiresReview
    ? 'PENDING_REVIEW'
    : vehicle.approvalStatus;

  try {
    const result = await prisma.$transaction(async (tx) => {
      const latest = await tx.vehicleDocument.findFirst({
        where: { vehicleId: vehicle.id, category: input.category },
        orderBy: { version: 'desc' },
        select: { version: true },
      });

      const current = await tx.vehicleDocument.findFirst({
        where: { vehicleId: vehicle.id, category: input.category, isCurrent: true },
        select: { id: true, status: true },
      });

      if (current) {
        await tx.vehicleDocument.update({
          where: { id: current.id },
          data: { isCurrent: false, status: 'SUPERSEDED' },
        });
      }

      const created = await tx.vehicleDocument.create({
        data: {
          vehicleId: vehicle.id,
          category: input.category,
          label: input.label,
          documentNumber: input.documentNumber,
          // A private storage key (a URL only in rows written before private storage).
          fileUrl: input.storageKey,
          issuedAt,
          expiresAt,
          version: (latest?.version ?? 0) + 1,
          isCurrent: true,
          status: 'SUBMITTED',
          uploadedById: actor.id,
          submittedAt: now,
        },
        select: { id: true, version: true },
      });

      await tx.vehicle.update({
        where: { id: vehicle.id },
        data: {
          ...documentSyncData(input.category, input),
          ...(requiresReview && {
            approvalStatus: 'PENDING_REVIEW',
            previousStatus: vehicle.approvalStatus,
            submittedAt: now,
            reviewedAt: null,
            reviewedById: null,
            approvedAt: null,
            adminNote: null,
          }),
        },
      });

      if (current) {
        await addHistory(tx, vehicle.id, actorFrom(actor), {
          action: 'DOCUMENT_REPLACED',
          fromStatus: vehicle.approvalStatus,
          toStatus: nextStatus,
          documentId: current.id,
          fromDocumentStatus: current.status,
          toDocumentStatus: 'SUPERSEDED',
          metadata: {
            category: input.category,
            replacedByVersion: created.version,
          },
        });
      }

      await addHistory(tx, vehicle.id, actorFrom(actor), {
        action: 'DOCUMENT_ADDED',
        fromStatus: current ? null : vehicle.approvalStatus,
        toStatus: current ? null : nextStatus,
        documentId: created.id,
        toDocumentStatus: 'SUBMITTED',
        metadata: {
          category: input.category,
          version: created.version,
        },
      });

      const updated = await tx.vehicle.findUniqueOrThrow({
        where: { id: vehicle.id },
        select: vehicleDetailSelect,
      });

      return presentVehicleDetail(updated);
    });

    if (requiresReview) observeAssignedDrivers(vehicle.id);
    return result;
  } catch (err) {
    return toVehicleConflict(err);
  }
};

const uploadDocumentFile = async (
  actor: VehicleActor,
  file: { buffer: Buffer; mimetype: string },
) => {
  const context = await getOperatorContext(actor, 'VEHICLE_DOCUMENT_MANAGE');
  return storePrivateFile({
    scope: 'vehicle-documents',
    ownerId: context.operatorId,
    userId: actor.id,
    file,
  });
};

const findDocumentFile = async (vehicleId: string, documentId: string) => {
  const document = await prisma.vehicleDocument.findFirst({
    where: { id: documentId, vehicleId },
    select: {
      id: true,
      fileUrl: true,
      vehicle: { select: { tvdeOperatorId: true, tvdeOperator: { select: { userId: true } } } },
    },
  });
  if (!document) throw new NotFoundError('Vehicle document');
  return document;
};

const createDocumentDownloadUrl = async (
  actor: VehicleActor,
  vehicleId: string,
  documentId: string,
) => {
  const { operatorId } = await findVehicleForOperatorAction(actor, vehicleId, 'VEHICLE_VIEW');
  const document = await findDocumentFile(vehicleId, documentId);
  return signStoredFile('vehicle-documents', operatorId, document.fileUrl);
};

/** The audit entry is written before the link is handed out. */
const createAdminDocumentDownloadUrl = async (
  actor: AdminActionContext,
  vehicleId: string,
  documentId: string,
  reason: string,
) => {
  const document = await findDocumentFile(vehicleId, documentId);
  const { tvdeOperatorId, tvdeOperator } = document.vehicle;
  if (!tvdeOperatorId) throw new NotFoundError('Document file');
  const link = await signStoredFile('vehicle-documents', tvdeOperatorId, document.fileUrl);
  await prisma.$transaction((tx) =>
    AdminAuditService.record(tx, {
      ...adminAuditContext(actor),
      module: 'vehicle',
      eventType: 'vehicle.document.download_link_issued',
      action: 'EXPORT',
      resourceType: 'VEHICLE_DOCUMENT',
      resourceId: document.id,
      targetUserId: tvdeOperator?.userId ?? null,
      permissionCode: 'admin:vehicle-document:download',
      reason,
    }),
  );
  return link;
};

const listVehicleDocuments = async (actor: VehicleActor, vehicleId: string) => {
  const { vehicle } = await findVehicleForOperatorAction(actor, vehicleId, 'VEHICLE_VIEW');
  const now = new Date();

  return {
    documents: vehicle.documents.map((document) => presentVehicleDocument(document, now)),
    currentDocuments: currentDocumentsOf(vehicle).map((document) =>
      presentVehicleDocument(document, now),
    ),
  };
};

const reviewVehicleDocument = async (
  actor: VehicleActor,
  vehicleId: string,
  documentId: string,
  input: ReviewVehicleDocumentInput,
) => {
  VehicleAccess.assertAdmin(actor);

  const [document, vehicle] = await Promise.all([
    prisma.vehicleDocument.findFirst({
      where: { id: documentId, vehicleId },
      select: vehicleDocumentSelect,
    }),
    prisma.vehicle.findUnique({
      where: { id: vehicleId },
      select: vehicleDetailSelect,
    }),
  ]);

  if (!document) throw new NotFoundError('Vehicle document');
  if (!vehicle) throw new NotFoundError('Vehicle');
  if (!document.isCurrent) {
    throw new BadRequestError(
      'Only the current version of a document can be reviewed.',
      undefined,
      'VEHICLE_DOCUMENT_NOT_CURRENT',
    );
  }
  if (vehicle.approvalStatus !== 'PENDING_REVIEW') {
    throw new BadRequestError(
      `Documents can only be reviewed while the vehicle is PENDING_REVIEW (current: ${vehicle.approvalStatus}).`,
      undefined,
      'VEHICLE_INVALID_STATE',
    );
  }
  if (document.status === input.status) {
    throw new BadRequestError(`The document is already ${input.status}.`);
  }

  const now = new Date();
  if (
    input.status === 'VERIFIED' &&
    document.expiresAt !== null &&
    document.expiresAt.getTime() <= now.getTime()
  ) {
    throw new BadRequestError(
      'An expired document cannot be verified.',
      undefined,
      'VEHICLE_DOCUMENT_EXPIRED',
    );
  }

  const action = documentHistoryAction(input.status);

  const updated = await prisma.$transaction(async (tx) => {
    const row = await tx.vehicleDocument.update({
      where: { id: document.id },
      data: {
        status: input.status,
        reviewedById: actor.id,
        reviewedAt: input.status === 'UNDER_REVIEW' ? null : now,
        rejectionReason:
          input.status === 'REJECTED' || input.status === 'RESUBMISSION_REQUIRED'
            ? input.reason
            : null,
      },
      select: vehicleDocumentSelect,
    });

    await addHistory(tx, vehicle.id, actorFrom(actor), {
      action,
      fromStatus: vehicle.approvalStatus,
      toStatus: vehicle.approvalStatus,
      documentId: document.id,
      fromDocumentStatus: document.status,
      toDocumentStatus: input.status,
      reason: input.reason ?? null,
      metadata: { category: document.category, version: document.version },
    });
    await auditAdminVehicleAction(tx, actor, {
      eventType: 'vehicle.document.reviewed',
      action:
        input.status === 'VERIFIED'
          ? 'VERIFY'
          : input.status === 'UNDER_REVIEW'
            ? 'STATUS_CHANGE'
            : 'REJECT',
      resourceType: 'VEHICLE_DOCUMENT',
      resourceId: document.id,
      from: document.status,
      to: input.status,
      reason: input.reason,
    });

    return row;
  });

  if (input.status === 'REJECTED' || input.status === 'RESUBMISSION_REQUIRED') {
    notifyVehicleParties(
      vehicle,
      'Vehicle document rejected',
      `A ${documentCategoryLabel[document.category]} was rejected. Reason: ${input.reason}`,
      {
        documentId: document.id,
        category: document.category,
        documentStatus: input.status,
        reason: input.reason ?? null,
      },
      { includeDriver: false },
    );
  }
  void EligibilityService.observeDriversForVehicle(vehicle.id, 'VEHICLE_CHANGE');

  return {
    document: presentVehicleDocument(updated, now),
    vehicleStatus: vehicle.approvalStatus,
  };
};

const listAllVehicles = async (actor: VehicleActor, query: AdminListVehiclesQuery) => {
  VehicleAccess.assertAdmin(actor);
  const { page, limit, status, search, operatorId } = query;

  await VehicleExpiryService.syncMatching({
    ...(operatorId ? { tvdeOperatorId: operatorId } : {}),
    ...vehicleSearchWhere(search),
  });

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
  await VehicleExpiryService.syncVehicle(vehicleId);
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
    select: { vehicleId: true },
  });

  if (!assignment) {
    throw new NotFoundError('Vehicle', {
      message: 'No vehicle found for this driver. Please contact your Operator.',
    });
  }

  await VehicleExpiryService.syncVehicle(assignment.vehicleId);
  const vehicle = await prisma.vehicle.findUnique({
    where: { id: assignment.vehicleId },
    select: vehicleDetailSelect,
  });

  if (!vehicle) throw new NotFoundError('Vehicle');
  return presentVehicleDetail(vehicle);
};

const reviewVehicle = async (
  actor: VehicleActor,
  vehicleId: string,
  payload: ReviewVehicleInput,
) => {
  VehicleAccess.assertAdmin(actor);

  const decision = payload.decision ?? payload.approvalStatus;
  const reason = payload.reason ?? payload.adminNote;

  if (!decision) {
    throw new BadRequestError('decision is required and must be APPROVED or REJECTED.');
  }

  const vehicle = await prisma.vehicle.findUnique({
    where: { id: vehicleId },
    select: vehicleDetailSelect,
  });

  if (!vehicle) throw new NotFoundError('Vehicle');
  if (vehicle.approvalStatus !== 'PENDING_REVIEW') {
    throw new BadRequestError(
      `Only a PENDING_REVIEW vehicle can be reviewed (current: ${vehicle.approvalStatus}).`,
      undefined,
      'VEHICLE_INVALID_STATE',
    );
  }

  const now = new Date();

  if (decision === 'APPROVED') {
    if (!vehicle.tvdeOperatorId || !vehicle.tvdeOperator) {
      throw new BadRequestError(
        'A vehicle must belong to an Operator before it can be approved.',
        undefined,
        'VEHICLE_OPERATOR_REQUIRED',
      );
    }
    if (vehicle.tvdeOperator.status !== 'APPROVED') {
      throw new BadRequestError(
        'The vehicle cannot be approved while its Operator is not approved.',
        undefined,
        'VEHICLE_OPERATOR_NOT_APPROVED',
      );
    }

    assertVehicleReadyForApproval(vehicle, now);

    const updated = await prisma.$transaction(async (tx) => {
      await tx.vehicle.update({
        where: { id: vehicle.id },
        data: {
          approvalStatus: 'APPROVED',
          previousStatus: null,
          approvedAt: now,
          reviewedAt: now,
          reviewedById: actor.id,
          rejectionReason: null,
          suspensionReason: null,
          adminNote: null,
        },
      });

      await addHistory(tx, vehicle.id, actorFrom(actor), {
        action: 'APPROVED',
        fromStatus: vehicle.approvalStatus,
        toStatus: 'APPROVED',
      });
      await auditAdminVehicleAction(tx, actor, {
        eventType: 'vehicle.approved',
        action: 'APPROVE',
        resourceType: 'VEHICLE',
        resourceId: vehicle.id,
        from: vehicle.approvalStatus,
        to: 'APPROVED',
      });

      return tx.vehicle.findUniqueOrThrow({
        where: { id: vehicle.id },
        select: vehicleDetailSelect,
      });
    });

    notifyVehicleParties(vehicle, 'Vehicle approved', 'Your vehicle was approved for rides.', {
      status: 'APPROVED',
    });
    void EligibilityService.observeDriversForVehicle(vehicle.id, 'VEHICLE_CHANGE');

    return presentVehicleDetail(updated);
  }

  if (!reason) {
    throw new BadRequestError(
      'A reason is required when rejecting a vehicle.',
      undefined,
      'VEHICLE_REJECTION_REASON_REQUIRED',
    );
  }

  const updated = await prisma.$transaction(async (tx) => {
    await tx.vehicle.update({
      where: { id: vehicle.id },
      data: {
        approvalStatus: 'REJECTED',
        previousStatus: vehicle.approvalStatus,
        rejectionReason: reason,
        adminNote: reason,
        reviewedAt: now,
        reviewedById: actor.id,
        approvedAt: null,
      },
    });

    await addHistory(tx, vehicle.id, actorFrom(actor), {
      action: 'REJECTED',
      fromStatus: vehicle.approvalStatus,
      toStatus: 'REJECTED',
      reason,
    });
    await auditAdminVehicleAction(tx, actor, {
      eventType: 'vehicle.rejected',
      action: 'REJECT',
      resourceType: 'VEHICLE',
      resourceId: vehicle.id,
      from: vehicle.approvalStatus,
      to: 'REJECTED',
      reason,
    });

    return tx.vehicle.findUniqueOrThrow({
      where: { id: vehicle.id },
      select: vehicleDetailSelect,
    });
  });

  notifyVehicleParties(
    vehicle,
    'Vehicle rejected',
    `Your vehicle was rejected. Reason: ${reason}`,
    { status: 'REJECTED', reason },
  );
  void EligibilityService.observeDriversForVehicle(vehicle.id, 'VEHICLE_CHANGE');

  return presentVehicleDetail(updated);
};

const suspendVehicle = async (actor: VehicleActor, vehicleId: string, reason: string) => {
  const vehicle = await findVehicleForAdminOrOperatorAction(actor, vehicleId, 'VEHICLE_SUSPEND');

  if (vehicle.approvalStatus !== 'APPROVED') {
    throw new BadRequestError(
      `Only an APPROVED vehicle can be suspended (current: ${vehicle.approvalStatus}).`,
      undefined,
      'VEHICLE_INVALID_STATE',
    );
  }

  const now = new Date();
  const updated = await prisma.$transaction(async (tx) => {
    await tx.vehicle.update({
      where: { id: vehicle.id },
      data: {
        approvalStatus: 'SUSPENDED',
        previousStatus: 'APPROVED',
        suspensionReason: reason,
        suspendedAt: now,
      },
    });

    await addHistory(tx, vehicle.id, actorFrom(actor), {
      action: 'SUSPENDED',
      fromStatus: 'APPROVED',
      toStatus: 'SUSPENDED',
      reason,
    });
    await auditAdminVehicleAction(tx, actor, {
      eventType: 'vehicle.suspended',
      action: 'STATUS_CHANGE',
      resourceType: 'VEHICLE',
      resourceId: vehicle.id,
      from: 'APPROVED',
      to: 'SUSPENDED',
      reason,
    });

    return tx.vehicle.findUniqueOrThrow({
      where: { id: vehicle.id },
      select: vehicleDetailSelect,
    });
  });

  notifyVehicleParties(
    vehicle,
    'Vehicle suspended',
    `Your vehicle was suspended. Reason: ${reason}`,
    {
      status: 'SUSPENDED',
      reason,
    },
  );
  void EligibilityService.observeDriversForVehicle(vehicle.id, 'VEHICLE_CHANGE');

  return presentVehicleDetail(updated);
};

const deactivateVehicle = async (actor: VehicleActor, vehicleId: string, reason: string) => {
  const vehicle = await findVehicleForAdminOrOperatorAction(actor, vehicleId, 'VEHICLE_DEACTIVATE');

  const deactivatable: VehicleApprovalStatus[] = [
    'PENDING_REVIEW',
    'APPROVED',
    'SUSPENDED',
    'EXPIRED',
  ];
  if (!deactivatable.includes(vehicle.approvalStatus)) {
    throw new BadRequestError(
      `A vehicle in ${vehicle.approvalStatus} status cannot be deactivated.`,
      undefined,
      'VEHICLE_INVALID_STATE',
    );
  }

  const now = new Date();
  const updated = await prisma.$transaction(async (tx) => {
    await tx.vehicle.update({
      where: { id: vehicle.id },
      data: {
        approvalStatus: 'DEACTIVATED',
        previousStatus: vehicle.approvalStatus,
        deactivationReason: reason,
        deactivatedAt: now,
      },
    });

    await addHistory(tx, vehicle.id, actorFrom(actor), {
      action: 'DEACTIVATED',
      fromStatus: vehicle.approvalStatus,
      toStatus: 'DEACTIVATED',
      reason,
    });
    await auditAdminVehicleAction(tx, actor, {
      eventType: 'vehicle.deactivated',
      action: 'STATUS_CHANGE',
      resourceType: 'VEHICLE',
      resourceId: vehicle.id,
      from: vehicle.approvalStatus,
      to: 'DEACTIVATED',
      reason,
    });

    return tx.vehicle.findUniqueOrThrow({
      where: { id: vehicle.id },
      select: vehicleDetailSelect,
    });
  });

  notifyVehicleParties(
    vehicle,
    'Vehicle deactivated',
    `Your vehicle was deactivated. Reason: ${reason}`,
    { status: 'DEACTIVATED', reason },
  );
  void EligibilityService.observeDriversForVehicle(vehicle.id, 'VEHICLE_CHANGE');

  return presentVehicleDetail(updated);
};

const reinstateVehicle = async (actor: VehicleActor, vehicleId: string, note?: string) => {
  VehicleAccess.assertAdmin(actor);

  const vehicle = await prisma.vehicle.findUnique({
    where: { id: vehicleId },
    select: vehicleDetailSelect,
  });
  if (!vehicle) throw new NotFoundError('Vehicle');

  if (vehicle.approvalStatus !== 'SUSPENDED') {
    throw new BadRequestError(
      `Only a SUSPENDED vehicle can be reinstated (current: ${vehicle.approvalStatus}).`,
      undefined,
      'VEHICLE_INVALID_STATE',
    );
  }
  if (!vehicle.tvdeOperator || vehicle.tvdeOperator.status !== 'APPROVED') {
    throw new BadRequestError(
      'The vehicle cannot be reinstated while its Operator is not approved.',
      undefined,
      'VEHICLE_OPERATOR_NOT_APPROVED',
    );
  }

  const now = new Date();
  assertVehicleReadyForApproval(vehicle, now);

  const updated = await prisma.$transaction(async (tx) => {
    await tx.vehicle.update({
      where: { id: vehicle.id },
      data: {
        approvalStatus: 'APPROVED',
        previousStatus: null,
        suspensionReason: null,
        suspendedAt: null,
        approvedAt: now,
        reviewedAt: now,
        reviewedById: actor.id,
      },
    });

    await addHistory(tx, vehicle.id, actorFrom(actor), {
      action: 'REINSTATED',
      fromStatus: 'SUSPENDED',
      toStatus: 'APPROVED',
      reason: note ?? null,
    });
    await auditAdminVehicleAction(tx, actor, {
      eventType: 'vehicle.reinstated',
      action: 'STATUS_CHANGE',
      resourceType: 'VEHICLE',
      resourceId: vehicle.id,
      from: 'SUSPENDED',
      to: 'APPROVED',
      reason: note,
    });

    return tx.vehicle.findUniqueOrThrow({
      where: { id: vehicle.id },
      select: vehicleDetailSelect,
    });
  });

  notifyVehicleParties(vehicle, 'Vehicle reinstated', 'Your vehicle was reinstated.', {
    status: 'APPROVED',
  });
  void EligibilityService.observeDriversForVehicle(vehicle.id, 'VEHICLE_CHANGE');

  return presentVehicleDetail(updated);
};

const reactivateVehicle = async (actor: VehicleActor, vehicleId: string, note?: string) => {
  VehicleAccess.assertAdmin(actor);

  const vehicle = await prisma.vehicle.findUnique({
    where: { id: vehicleId },
    select: vehicleDetailSelect,
  });
  if (!vehicle) throw new NotFoundError('Vehicle');

  if (vehicle.approvalStatus !== 'DEACTIVATED') {
    throw new BadRequestError(
      `Only a DEACTIVATED vehicle can be reactivated (current: ${vehicle.approvalStatus}).`,
      undefined,
      'VEHICLE_INVALID_STATE',
    );
  }

  const now = new Date();
  const updated = await prisma.$transaction(async (tx) => {
    await tx.vehicle.update({
      where: { id: vehicle.id },
      data: {
        approvalStatus: 'PENDING_REVIEW',
        previousStatus: null,
        deactivationReason: null,
        deactivatedAt: null,
        submittedAt: now,
        reviewedAt: null,
        reviewedById: null,
        approvedAt: null,
      },
    });

    await addHistory(tx, vehicle.id, actorFrom(actor), {
      action: 'REACTIVATED',
      fromStatus: 'DEACTIVATED',
      toStatus: 'PENDING_REVIEW',
      reason: note ?? null,
    });
    await auditAdminVehicleAction(tx, actor, {
      eventType: 'vehicle.reactivated',
      action: 'STATUS_CHANGE',
      resourceType: 'VEHICLE',
      resourceId: vehicle.id,
      from: 'DEACTIVATED',
      to: 'PENDING_REVIEW',
      reason: note,
    });

    return tx.vehicle.findUniqueOrThrow({
      where: { id: vehicle.id },
      select: vehicleDetailSelect,
    });
  });

  notifyVehicleParties(
    vehicle,
    'Vehicle reactivated',
    'Your vehicle was reactivated and is waiting for review.',
    { status: 'PENDING_REVIEW' },
  );
  void EligibilityService.observeDriversForVehicle(vehicle.id, 'VEHICLE_CHANGE');

  return presentVehicleDetail(updated);
};

export const VehicleService = {
  uploadDocumentFile,
  createDocumentDownloadUrl,
  createAdminDocumentDownloadUrl,
  createVehicle,
  listOperatorVehicles,
  getOperatorVehicle,
  updateOperatorVehicle,
  addVehiclePhotos,
  submitVehicle,
  addVehicleDocument,
  listVehicleDocuments,
  reviewVehicleDocument,
  listAllVehicles,
  getVehicleById,
  getMyVehicle,
  reviewVehicle,
  suspendVehicle,
  deactivateVehicle,
  reinstateVehicle,
  reactivateVehicle,
};
