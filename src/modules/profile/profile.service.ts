import type { Prisma } from '@prisma/client';
import prisma from '../../config/db';
import { BadRequestError, NotFoundError } from '../../utils/errors';
import { UpdateCustomerProfileInput, UpdateDriverProfileInput } from './profile.validation';
import type { UserWithProfiles } from './profile.interface';

const getMyProfile = async (
  userId: string,
  userRole: string,
): Promise<
  Omit<UserWithProfiles, 'customerProfile' | 'driverProfile' | 'profilePicture' | 'preferredLanguage'> & {
    avatar: UserWithProfiles['profilePicture'];
    preferredLanguage: 'pt' | 'en';
    profile: UserWithProfiles['customerProfile' | 'driverProfile'] | null;
  }
> => {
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

  const { customerProfile, driverProfile, profilePicture, preferredLanguage, ...userBase } =
    user as unknown as UserWithProfiles;

  return {
    ...userBase,
    avatar: profilePicture,
    preferredLanguage: preferredLanguage === 'PT' ? 'pt' : 'en',
    profile: customerProfile ?? driverProfile ?? null,
  };
};

const updateMyProfile = async (
  userId: string,
  userRole: string,
  payload: UpdateCustomerProfileInput | UpdateDriverProfileInput,
) => {
  // `phone` is intentionally never read here: see profile.validation.ts.
  const { firstName, lastName, ...profileFields } = payload as UpdateCustomerProfileInput &
    UpdateDriverProfileInput;

  const userUpdateData: Prisma.UserUpdateInput = {};
  if (firstName) userUpdateData.firstName = firstName;
  if (lastName) userUpdateData.lastName = lastName;

  if (userRole === 'CUSTOMER') {
    const { emergencyContactNumber, homeAddress, workAddress } = profileFields;
    const { avatar, countryCode, preferredLanguage } = payload as UpdateCustomerProfileInput;
    if (avatar) userUpdateData.profilePicture = avatar;
    if (countryCode) userUpdateData.countryCode = countryCode;
    if (preferredLanguage) userUpdateData.preferredLanguage = preferredLanguage;

    const [updatedUser] = await prisma.$transaction([
      ...(Object.keys(userUpdateData).length > 0
        ? [prisma.user.update({ where: { id: userId }, data: userUpdateData })]
        : []),
      prisma.customerProfile.update({
        where: { userId },
        data: { emergencyContactNumber, homeAddress, workAddress },
      }),
    ]);

    return updatedUser;
  }

  if (userRole === 'DRIVER') {
    const { isAvailable, currentLatitude, currentLongitude } = profileFields;

    const [updatedUser] = await prisma.$transaction([
      ...(Object.keys(userUpdateData).length > 0
        ? [prisma.user.update({ where: { id: userId }, data: userUpdateData })]
        : []),
      prisma.driverProfile.update({
        where: { userId },
        data: { isAvailable, currentLatitude, currentLongitude },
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
