/**
 * `SELF` Driver registration: the personal details, the address and the lifecycle
 * DRAFT -> SUBMITTED -> COMPLETED, with CANCELLED.
 *
 * Every write takes the user-row lock that the KYC and document writes take. Nothing here approves
 * KYC, activates an account or changes availability. An Operator-invited registration is completed
 * by the Driver the same way, once the invitation is accepted.
 */
import { Prisma, type DriverRegistration, type DriverRegistrationStatus } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import type { AuthContext } from '../../types/auth-context';
import { enqueueOutboxEvent } from '../../utils/outbox';
import { registerAuditProjection } from '../admin/admin-audit.projection';
import { AdminAuditService } from '../admin/admin-audit.service';
import { AuthService } from '../auth/auth.service';
import { loadHistory } from '../driver-document/driver-document.store';
import { EligibilityService } from '../driver/eligibility.service';
import { AppError, ConflictError, NotFoundError } from '../../utils/errors';
import {
  assessRegistration,
  LICENCE_FIELDS,
  lockedIdentityChanges,
  type MissingItem,
} from './driver-registration.policy';
import type {
  ListRegistrationsQuery,
  SaveRegistrationInput,
} from './driver-registration.validation';
import { driverUser, driverUserId } from '../driver/driver.identity';
import { DriverAccountReader } from '../driver/driver-account.reader';

/** The names the Platform Event Catalogue and Part 4 use for the stored statuses. */
const EVENT_STATUS: Record<DriverRegistrationStatus, string> = {
  DRAFT: 'REGISTRATION_PENDING',
  SUBMITTED: 'REGISTRATION_SUBMITTED',
  COMPLETED: 'REGISTRATION_COMPLETED',
  CANCELLED: 'CANCELLED',
};

const recordStatusChange = async (
  tx: TransactionClient,
  driverId: string,
  from: DriverRegistrationStatus | null,
  to: DriverRegistrationStatus,
  actor: { type: string; id: string },
): Promise<void> => {
  if (from === to) return;
  await enqueueOutboxEvent(tx, {
    eventName: 'driver.registration.status.changed',
    aggregateType: 'DRIVER',
    aggregateId: driverId,
    actorType: actor.type,
    actorId: actor.id,
    payload: {
      driverId,
      fromStatus: from ? EVENT_STATUS[from] : null,
      toStatus: EVENT_STATUS[to],
      occurredAt: new Date().toISOString(),
    },
  });
};

registerAuditProjection('DRIVER_REGISTRATION', [{ path: 'status', masking: 'NONE' }]);

const driverInclude = {
  user: {
    select: {
      id: true,
      email: true,
      phone: true,
      firstName: true,
      lastName: true,
      profilePicture: true,
      status: true,
      isDeleted: true,
    },
  },
  address: true,
  registration: true,
  document: true,
} as const satisfies Prisma.DriverProfileInclude;

const loadDriver = async (db: TransactionClient, userId: string) => {
  const profile = await db.driverProfile.findUnique({
    where: { userId },
    include: driverInclude,
  });
  if (!profile?.user || profile.isDeleted || profile.user.isDeleted) {
    throw new NotFoundError('Driver profile');
  }
  const assessment = assessRegistration(
    {
      ...profile,
      firstName: profile.user.firstName,
      lastName: profile.user.lastName,
      profilePicture: profile.user.profilePicture,
      history: await loadHistory(db, profile.id),
      row: profile.document,
    },
    new Date(),
  );
  const { id: ownerId } = profile.user;
  return { profile: { ...profile, user: profile.user, userId: ownerId }, assessment };
};

type Driver = Awaited<ReturnType<typeof loadDriver>>;

/** The user row is locked first, so everything read here stays true until the commit. */
const lockDriver = async (tx: TransactionClient, userId: string, action: string) => {
  await AuthService.lockUserSessions(tx, userId);
  const driver = await loadDriver(tx, userId);
  const { status } = driver.profile.user;
  if (status === 'SUSPENDED' || status === 'DEACTIVATED') {
    throw new ConflictError(
      `Cannot ${action}: the account is ${status.toLowerCase()}. It must be unblocked by an administrator first.`,
    );
  }
  return driver;
};

/**
 * A suspended or closed account cannot move its registration (§4A.5). An ACTIVE Driver with an open
 * registration is one who was working before registrations existed, and may still finish it.
 */
const assertMayRegister = async (tx: TransactionClient, driverId: string): Promise<void> => {
  const state = await DriverAccountReader.getAccountState(driverId, tx);
  if (state?.accountStatus === 'ACTIVE') return;
  await DriverAccountReader.assertCapability(driverId, 'SUBMIT_REGISTRATION', tx);
};

const requireRegistration = (registration: DriverRegistration | null): DriverRegistration => {
  if (!registration) {
    throw new NotFoundError('Registration', {
      message: 'No registration has been started. Save one with PUT /driver-registrations/me.',
      code: 'REGISTRATION_NOT_FOUND',
    });
  }
  return registration;
};

const incomplete = (message: string, missingItems: MissingItem[]): AppError =>
  new AppError(message, 422, 'REGISTRATION_INCOMPLETE', missingItems);

const licenceInUse = (): AppError =>
  new AppError(
    'This driving licence number is already registered to another driver.',
    409,
    'LICENCE_NUMBER_ALREADY_IN_USE',
  );

const isEditable = ({ profile, assessment }: Driver): boolean => {
  const registration = profile.registration;
  if (!registration) return true;
  return (
    registration.status === 'DRAFT' || registration.status === 'CANCELLED' || assessment.returned
  );
};

const presentRegistration = (registration: DriverRegistration) => ({
  id: registration.id,
  method: registration.method,
  status: registration.status,
  submittedAt: registration.submittedAt,
  completedAt: registration.completedAt,
  createdAt: registration.createdAt,
  updatedAt: registration.updatedAt,
});

const presentDriver = (driver: Driver) => {
  const { profile, assessment } = driver;
  const { user, address, registration } = profile;
  return {
    registration: registration ? presentRegistration(registration) : null,
    editable: isEditable(driver),
    /** Identity values on file can no longer be changed here; the address still can. */
    identityLocked: profile.kycStatus === 'APPROVED',
    kycStatus: profile.kycStatus,
    personalInfo: {
      firstName: user.firstName,
      lastName: user.lastName,
      email: user.email,
      phone: user.phone,
      profilePicture: user.profilePicture,
      dateOfBirth: profile.dateOfBirth?.toISOString().slice(0, 10) ?? null,
      nationality: profile.nationality,
      nif: profile.nif,
      imtDriverRegistrationNumber: profile.imtDriverRegistrationNumber,
      licenseNumber: profile.licenseNumber,
      licenseCategory: profile.licenseCategory,
      licenseIssueDate: profile.licenseIssueDate?.toISOString().slice(0, 10) ?? null,
    },
    address: address
      ? {
          streetName: address.streetName,
          buildingNumber: address.buildingNumber,
          addressLine2: address.addressLine2,
          postalCode: address.postalCode,
          city: address.city,
          municipality: address.municipality,
          district: address.district,
          countryCode: address.countryCode,
        }
      : null,
    checklist: assessment.checklist,
    documents: assessment.documents.map(({ type, state }) => ({ type, state })),
  };
};

const getMine = async (userId: string) => presentDriver(await loadDriver(prisma, userId));

const saveMine = async (userId: string, input: SaveRegistrationInput) => {
  const result = await prisma.$transaction(async (tx) => {
    const driver = await lockDriver(tx, userId, 'edit the registration');
    const { id: driverProfileId, registration } = driver.profile;
    await DriverAccountReader.assertCapability(driverProfileId, 'EDIT_PROFILE', tx);

    const approved = driver.profile.kycStatus === 'APPROVED';
    if (approved) {
      const locked = lockedIdentityChanges(presentDriver(driver).personalInfo, input);
      if (locked.length > 0) {
        throw new AppError(
          'Identity details cannot be changed after KYC approval.',
          409,
          'IDENTITY_LOCKED_AFTER_KYC_APPROVAL',
          locked.map((field) => ({
            path: `personalInfo.${field}`,
            message: `${field} is locked after KYC approval`,
          })),
        );
      }
    }
    // An approved driver who moves house may say so without reopening a completed registration.
    const editable = isEditable(driver);
    const newAddressOnly = approved && registration?.status === 'COMPLETED' && !!input.address;
    const stored: Record<string, unknown> = presentDriver(driver).personalInfo;
    const sent = Object.entries(input).filter(([, value]) => value !== undefined);
    const fillsBlankLicence =
      (registration?.status === 'SUBMITTED' || registration?.status === 'COMPLETED') &&
      sent.length > 0 &&
      sent.every(([field]) => LICENCE_FIELDS.includes(field) && !stored[field]);
    if (!editable && !newAddressOnly && !fillsBlankLicence) {
      throw new ConflictError(
        `The registration is ${registration!.status.toLowerCase()} and cannot be edited.`,
      );
    }

    const {
      firstName,
      lastName,
      profilePicture,
      address,
      dateOfBirth,
      licenseIssueDate,
      ...details
    } = input;
    if (details.licenseNumber) {
      const taken = await tx.driverProfile.findFirst({
        where: { licenseNumber: details.licenseNumber, id: { not: driverProfileId } },
        select: { id: true },
      });
      if (taken) throw licenceInUse();
    }
    await tx.user.update({
      where: { id: userId },
      data: { firstName, lastName, profilePicture },
    });
    // An Admin verified the previous IMT registration number, not a new one.
    const imtNumberChanged =
      details.imtDriverRegistrationNumber !== undefined &&
      details.imtDriverRegistrationNumber !== driver.profile.imtDriverRegistrationNumber;
    try {
      await tx.driverProfile.update({
        where: { id: driverProfileId },
        data: {
          ...details,
          ...(imtNumberChanged ? { imtRegistrationExpiresAt: null } : {}),
          dateOfBirth: dateOfBirth ? new Date(`${dateOfBirth}T00:00:00Z`) : undefined,
          licenseIssueDate: licenseIssueDate
            ? new Date(`${licenseIssueDate}T00:00:00Z`)
            : undefined,
        },
      });
    } catch (err) {
      // `nif` and `licenseNumber` are the unique columns written here.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        if (JSON.stringify(err.meta ?? {}).includes('licenseNumber')) throw licenceInUse();
        throw new AppError(
          'This NIF is already registered to another driver.',
          409,
          'NIF_ALREADY_IN_USE',
        );
      }
      throw err;
    }
    if (address) {
      await tx.driverAddress.upsert({
        where: { driverProfileId },
        create: { driverProfileId, ...address },
        update: address,
      });
    }

    // One row per driver: a cancelled or returned registration goes back to DRAFT in place.
    const draft = { status: 'DRAFT', submittedAt: null, completedAt: null } as const;
    if (editable) {
      await tx.driverRegistration.upsert({
        where: { driverProfileId },
        create: { driverProfileId, method: 'SELF', initiatedByUserId: userId, ...draft },
        update: registration?.status === 'DRAFT' ? {} : draft,
      });
      // Editable again, so the regulated fields are too.
      await tx.driverProfile.update({
        where: { id: driverProfileId },
        data: { profileLockedAt: null },
      });
      await recordStatusChange(tx, driverProfileId, registration?.status ?? null, 'DRAFT', {
        type: 'DRIVER',
        id: userId,
      });
    }

    return presentDriver(await loadDriver(tx, userId));
  });
  void EligibilityService.observeDriverByUserId(userId, 'REGISTRATION_CHANGE');
  return result;
};

const submitMine = async (userId: string) => {
  const result = await prisma.$transaction(async (tx) => {
    const driver = await lockDriver(tx, userId, 'submit the registration');
    const registration = requireRegistration(driver.profile.registration);
    if (registration.status === 'SUBMITTED') {
      return { outcome: 'UNCHANGED' as const, ...presentDriver(driver) };
    }
    if (registration.status !== 'DRAFT') {
      throw new ConflictError(
        `A ${registration.status.toLowerCase()} registration cannot be submitted.`,
      );
    }
    const { missingItems } = driver.assessment.checklist;
    if (missingItems.length > 0) throw incomplete('The registration is incomplete.', missingItems);
    await assertMayRegister(tx, driver.profile.id);

    await tx.driverRegistration.update({
      where: { id: registration.id },
      data: { status: 'SUBMITTED', submittedAt: new Date() },
    });
    // From here the regulated identity fields change only through a reviewed correction (§4A.7).
    await tx.driverProfile.update({
      where: { id: driver.profile.id },
      data: { profileLockedAt: new Date() },
    });
    await recordStatusChange(tx, driver.profile.id, registration.status, 'SUBMITTED', {
      type: 'DRIVER',
      id: userId,
    });
    // Into the KYC review queue, never past it.
    const { kycStatus } = driver.profile;
    if (kycStatus === 'NOT_SUBMITTED' || kycStatus === 'PENDING_DOCS') {
      await tx.driverProfile.update({
        where: { id: driver.profile.id },
        data: { kycStatus: 'UNDER_REVIEW' },
      });
    }

    return { outcome: 'APPLIED' as const, ...presentDriver(await loadDriver(tx, userId)) };
  });
  void EligibilityService.observeDriverByUserId(userId, 'REGISTRATION_CHANGE');
  return result;
};

const cancelMine = async (userId: string) => {
  const result = await prisma.$transaction(async (tx) => {
    const driver = await lockDriver(tx, userId, 'cancel the registration');
    const registration = requireRegistration(driver.profile.registration);
    if (registration.status === 'CANCELLED') {
      return { outcome: 'UNCHANGED' as const, ...presentDriver(driver) };
    }
    if (registration.status === 'COMPLETED') {
      throw new ConflictError('A completed registration cannot be cancelled.');
    }
    await assertMayRegister(tx, driver.profile.id);
    await tx.driverRegistration.update({
      where: { id: registration.id },
      data: { status: 'CANCELLED' },
    });
    await tx.driverProfile.update({
      where: { id: driver.profile.id },
      data: { profileLockedAt: null },
    });
    await recordStatusChange(tx, driver.profile.id, registration.status, 'CANCELLED', {
      type: 'DRIVER',
      id: userId,
    });
    return { outcome: 'APPLIED' as const, ...presentDriver(await loadDriver(tx, userId)) };
  });
  void EligibilityService.observeDriverByUserId(userId, 'REGISTRATION_CHANGE');
  return result;
};

// ---- administrators ------------------------------------------------------------------------------

const list = async ({ status, method, page, limit }: ListRegistrationsQuery) => {
  const where: Prisma.DriverRegistrationWhereInput = {
    status,
    method,
    driverProfile: { isDeleted: false, user: { isDeleted: false } },
  };
  const [total, rows] = await prisma.$transaction([
    prisma.driverRegistration.count({ where }),
    prisma.driverRegistration.findMany({
      where,
      include: {
        driverProfile: {
          select: {
            kycStatus: true,
            user: {
              select: { id: true, firstName: true, lastName: true, email: true, phone: true },
            },
          },
        },
      },
      // A review queue is worked oldest first; everything else shows the newest first.
      orderBy: [
        status === 'SUBMITTED' ? { submittedAt: 'asc' } : { createdAt: 'desc' },
        { id: 'asc' },
      ],
      skip: (page - 1) * limit,
      take: limit,
    }),
  ]);
  const totalPages = Math.ceil(total / limit) || 1;

  return {
    items: rows.map(({ driverProfile, ...registration }) => ({
      ...presentRegistration(registration),
      driverProfileId: registration.driverProfileId,
      driver: {
        userId: driverUser(driverProfile).id,
        firstName: driverUser(driverProfile).firstName,
        lastName: driverUser(driverProfile).lastName,
        email: driverUser(driverProfile).email,
        phone: driverUser(driverProfile).phone,
        kycStatus: driverProfile.kycStatus,
      },
    })),
    meta: { page, limit, total, totalPages, totalPage: totalPages },
  };
};

const findOwner = async (id: string): Promise<string> => {
  const found = await prisma.driverRegistration.findUnique({
    where: { id },
    select: { driverProfile: { select: { userId: true } } },
  });
  if (!found) throw new NotFoundError('Registration');
  return driverUserId(found.driverProfile);
};

const presentForAdmin = (driver: Driver) => {
  const { profile, assessment } = driver;
  return {
    ...presentDriver(driver),
    // Whether the driver may edit is not the administrator's question.
    editable: undefined,
    // File details and downloads are under GET /driver-documents/drivers/:driverProfileId.
    driverProfileId: profile.id,
    userId: profile.user.id,
    accountStatus: profile.user.status,
    legacyDocumentStatus: profile.document?.verificationStatus ?? null,
    completion: {
      ready: assessment.completionBlockers.length === 0,
      missingItems: assessment.completionBlockers,
    },
  };
};

const getOne = async (id: string) => presentForAdmin(await loadDriver(prisma, await findOwner(id)));

const DEFAULT_REVIEW_REASON = 'Registration review approved';

/** The manual approval of ADR-008: `REGISTRATION_SUBMITTED -> REGISTRATION_COMPLETED`. */
const complete = async (auth: AuthContext, id: string, reason?: string) => {
  const reviewerId = auth.userId;
  const userId = await findOwner(id);
  const result = await prisma.$transaction(async (tx) => {
    const driver = await lockDriver(tx, userId, 'complete the registration');
    const registration = requireRegistration(driver.profile.registration);
    if (registration.status === 'COMPLETED') {
      return { outcome: 'UNCHANGED' as const, ...presentForAdmin(driver) };
    }
    if (registration.status !== 'SUBMITTED') {
      throw new ConflictError('Only a submitted registration can be completed.');
    }
    const blockers = driver.assessment.completionBlockers;
    if (blockers.length > 0) {
      throw incomplete('The registration cannot be completed yet.', blockers);
    }
    // The registration only: KYC approval, activation and eligibility are decided elsewhere.
    await tx.driverRegistration.update({
      where: { id: registration.id },
      data: { status: 'COMPLETED', completedAt: new Date() },
    });
    await recordStatusChange(tx, driver.profile.id, registration.status, 'COMPLETED', {
      type: 'ADMIN',
      id: reviewerId,
    });
    await AdminAuditService.record(tx, {
      actor: {
        type: auth.actingRole === 'SUPER_ADMIN' ? 'SUPER_ADMIN' : 'ADMIN',
        userId: reviewerId,
        sessionId: auth.sessionId,
      },
      module: 'driver',
      eventType: 'driver.registration.status.changed',
      action: 'APPROVE',
      resourceType: 'DRIVER_REGISTRATION',
      resourceId: registration.id,
      targetUserId: userId,
      permissionCode: 'admin:driver:registration-review',
      reason: reason ?? DEFAULT_REVIEW_REASON,
      changedFields: ['status'],
      before: { status: registration.status },
      after: { status: 'COMPLETED' },
      requestId: auth.requestId,
      stepUp: auth.stepUp ?? null,
    });
    return { outcome: 'APPLIED' as const, ...presentForAdmin(await loadDriver(tx, userId)) };
  });

  if (result.outcome === 'APPLIED') {
    void EligibilityService.observeDriverByUserId(userId, 'REGISTRATION_CHANGE');
  }
  return result;
};

export const DriverRegistrationService = {
  getMine,
  saveMine,
  submitMine,
  cancelMine,
  list,
  getOne,
  complete,
};
