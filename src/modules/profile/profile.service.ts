import type { Prisma } from '@prisma/client';
import prisma from '../../config/db';
import { BadRequestError, NotFoundError } from '../../utils/errors';
import { UpdateCustomerProfileInput, UpdateDriverProfileInput } from './profile.validation';
import type { UserWithProfiles } from './profile.interface';
import { EligibilityService } from '../driver/eligibility.service';
import { driverAccountError } from '../driver/driver-account.errors';
import { applyLegacyCustomerFields, readLegacyCustomerFields } from './profile.legacy-fields';
import { ProfileReference } from './profile.reference';

const getMyProfile = async (userId: string, userRole: string) => {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      email: true,
      phone: true,
      isEmailVerified: true,
      isPhoneVerified: true,
      firstName: true,
      lastName: true,
      role: true,
      profilePicture: true,
      countryCode: true,
      preferredLanguage: true,
      referralCode: true,
      customerProfile:
        userRole === 'CUSTOMER'
          ? {
              select: {
                totalRides: true,
                averageRating: true,
                homeAddress: true,
                workAddress: true,
                emergencyContactNumber: true,
              },
            }
          : false,
      driverProfile:
        userRole === 'DRIVER'
          ? {
              select: {
                licenseNumber: true,
                totalRides: true,
                averageRating: true,
                isAvailable: true,
                currentLatitude: true,
                currentLongitude: true,
              },
            }
          : false,
    },
  });

  if (!user) {
    throw new NotFoundError('User', { message: 'User not found.', code: 'PROFILE_NOT_FOUND' });
  }

  const {
    customerProfile: storedCustomer,
    driverProfile,
    profilePicture,
    preferredLanguage,
    ...userBase
  } = user as unknown as UserWithProfiles;
  const customerProfile = storedCustomer
    ? { ...storedCustomer, ...(await readLegacyCustomerFields(userId, storedCustomer)) }
    : storedCustomer;

  return {
    ...userBase,
    referenceCode: await ProfileReference.findReferenceCode({ id: userId, role: userBase.role }),
    avatar: profilePicture,
    preferredLanguage: preferredLanguage === 'PT' ? 'pt' : 'en',
    profile: customerProfile ?? driverProfile ?? null,
  };
};

/** The legal name is locked once the registration is submitted (Part 4 addendum §4A.7). */
const assertNameNotLocked = async (
  userId: string,
  firstName: string | undefined,
  lastName: string | undefined,
): Promise<void> => {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      firstName: true,
      lastName: true,
      driverProfile: { select: { profileLockedAt: true } },
    },
  });
  if (!user?.driverProfile?.profileLockedAt) return;
  const changed = [
    ...(firstName && firstName !== user.firstName ? ['firstName'] : []),
    ...(lastName && lastName !== user.lastName ? ['lastName'] : []),
  ];
  if (changed.length === 0) return;
  throw driverAccountError(
    'DRIVER_PROFILE_FIELD_LOCKED',
    'Your legal name is locked after registration. Please contact support to correct it.',
    changed.map((path) => ({ path, message: 'Locked after registration' })),
  );
};

const updateMyProfile = async (
  userId: string,
  userRole: string,
  payload: UpdateCustomerProfileInput | UpdateDriverProfileInput,
) => {
  const { firstName, lastName, ...profileFields } = payload as UpdateCustomerProfileInput &
    UpdateDriverProfileInput;

  const userUpdateData: Prisma.UserUpdateInput = {};
  if (firstName) userUpdateData.firstName = firstName;
  if (lastName) userUpdateData.lastName = lastName;

  if (userRole === 'CUSTOMER') {
    const { emergencyContactNumber, homeAddress, workAddress } = profileFields;
    const { avatar, countryCode, preferredLanguage } = payload as UpdateCustomerProfileInput;
    // Contact and address data goes to the Customer module's own records; the old columns are
    // only ever cleared.
    await applyLegacyCustomerFields(userId, {
      emergencyContactNumber,
      homeAddress,
      workAddress,
    });
    if (avatar) userUpdateData.profilePicture = avatar;
    if (countryCode) userUpdateData.countryCode = countryCode;
    if (preferredLanguage) userUpdateData.preferredLanguage = preferredLanguage;

    const [updatedUser] = await prisma.$transaction([
      ...(Object.keys(userUpdateData).length > 0
        ? [prisma.user.update({ where: { id: userId }, data: userUpdateData })]
        : []),
      // The Customer keeps its own copy of the name and language (Customer Management).
      prisma.customerProfile.update({
        where: { userId },
        data: {
          emergencyContactNumber: emergencyContactNumber === undefined ? undefined : null,
          homeAddress: homeAddress === undefined ? undefined : null,
          workAddress: workAddress === undefined ? undefined : null,
          firstName: firstName || undefined,
          lastName: lastName || undefined,
        },
      }),
      ...(preferredLanguage
        ? [
            prisma.customerPreference.updateMany({
              where: { customer: { userId } },
              data: { language: preferredLanguage === 'PT' ? 'PT_PT' : 'EN' },
            }),
          ]
        : []),
    ]);

    return updatedUser;
  }

  if (userRole === 'DRIVER') {
    const { isAvailable, currentLatitude, currentLongitude } = profileFields;
    if (firstName || lastName) await assertNameNotLocked(userId, firstName, lastName);

    if (isAvailable !== undefined) {
      await EligibilityService.setAvailability(userId, isAvailable);
    }

    const [updatedUser] = await prisma.$transaction([
      ...(Object.keys(userUpdateData).length > 0
        ? [prisma.user.update({ where: { id: userId }, data: userUpdateData })]
        : []),
      prisma.driverProfile.update({
        where: { userId },
        data: { currentLatitude, currentLongitude },
      }),
    ]);

    return updatedUser;
  }

  throw new BadRequestError(
    'Profile update is not supported for this role.',
    undefined,
    'PROFILE_UPDATE_FAILED',
  );
};

export const ProfileService = {
  getMyProfile,
  updateMyProfile,
};
