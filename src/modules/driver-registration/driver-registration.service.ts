/**
 * `SELF` Driver registration: the personal details, the address and the lifecycle
 * DRAFT -> SUBMITTED -> COMPLETED, with CANCELLED.
 *
 * Every write takes the user-row lock that the KYC and document writes take. Nothing here approves
 * KYC, activates an account or changes availability. Operator-invited registrations can be listed
 * and read, never changed.
 */
import { Prisma, type DriverRegistration } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { AuthService } from '../auth/auth.service';
import { loadHistory } from '../driver-document/driver-document.store';
import { EligibilityService } from '../driver/eligibility.service';
import { AppError, ConflictError, NotFoundError } from '../../utils/errors';
import {
  assessRegistration,
  lockedIdentityChanges,
  type MissingItem,
} from './driver-registration.policy';
import type {
  ListRegistrationsQuery,
  SaveRegistrationInput,
} from './driver-registration.validation';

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
  if (!profile || profile.isDeleted || profile.user.isDeleted) {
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
  return { profile, assessment };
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

const assertSelf = (registration: DriverRegistration | null): void => {
  if (registration && registration.method !== 'SELF') {
    throw new ConflictError('This registration came from an Operator invitation.');
  }
};

const requireRegistration = (registration: DriverRegistration | null): DriverRegistration => {
  if (!registration) {
    throw new NotFoundError('Registration', {
      message: 'No registration has been started. Save one with PUT /driver-registrations/me.',
      code: 'REGISTRATION_NOT_FOUND',
    });
  }
  assertSelf(registration);
  return registration;
};

const incomplete = (message: string, missingItems: MissingItem[]): AppError =>
  new AppError(message, 422, 'REGISTRATION_INCOMPLETE', missingItems);

const isEditable = ({ profile, assessment }: Driver): boolean => {
  const registration = profile.registration;
  if (!registration) return true;
  if (registration.method !== 'SELF') return false;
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
    assertSelf(registration);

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
    if (!editable && !newAddressOnly) {
      throw new ConflictError(
        `The registration is ${registration!.status.toLowerCase()} and cannot be edited.`,
      );
    }

    const { firstName, lastName, profilePicture, address, dateOfBirth, ...details } = input;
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
        },
      });
    } catch (err) {
      // `nif` is the only unique column written here.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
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

    await tx.driverRegistration.update({
      where: { id: registration.id },
      data: { status: 'SUBMITTED', submittedAt: new Date() },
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
    await tx.driverRegistration.update({
      where: { id: registration.id },
      data: { status: 'CANCELLED' },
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
        userId: driverProfile.user.id,
        firstName: driverProfile.user.firstName,
        lastName: driverProfile.user.lastName,
        email: driverProfile.user.email,
        phone: driverProfile.user.phone,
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
  return found.driverProfile.userId;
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

const complete = async (reviewerId: string, id: string) => {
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
    return { outcome: 'APPLIED' as const, ...presentForAdmin(await loadDriver(tx, userId)) };
  });

  if (result.outcome === 'APPLIED') {
    // The table has no reviewer column, so this log records who completed it.
    console.info(`[driver-registration] completed registration=${id} reviewer=${reviewerId}`);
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
