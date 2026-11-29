import { ProfileService } from './profile.service';
import { ContactService } from './contact.service';
import {
  RequestContactOtpInput,
  UpdateCustomerProfileInput,
  UpdateDriverProfileInput,
  VerifyContactOtpInput,
} from './profile.validation';
import { sendResponse } from '../../utils/sendResponse';
import { catchAsync } from '../../utils/catchAsync';

const getMyProfile = catchAsync(async (req, res) => {
  const { id, role } = req.user!;
  const profile = await ProfileService.getMyProfile(id, role);

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Profile retrieved successfully',
    data: profile,
  });
});

const updateMyProfile = catchAsync(async (req, res) => {
  const { id, role } = req.user!;

  await ProfileService.updateMyProfile(
    id,
    role,
    req.body as UpdateCustomerProfileInput | UpdateDriverProfileInput,
  );

  const updatedProfile = await ProfileService.getMyProfile(id, role);

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Profile updated successfully',
    data: updatedProfile,
  });
});

const requestContactOtp = catchAsync(async (req, res) => {
  const { id, sessionId } = req.user!;
  const result = await ContactService.requestContactOtp(
    { userId: id, sessionId },
    req.body as RequestContactOtpInput,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Verification code sent successfully',
    data: result,
  });
});

const verifyContactOtp = catchAsync(async (req, res) => {
  const { id, role, sessionId } = req.user!;
  await ContactService.verifyContactOtp(
    { userId: id, sessionId },
    req.body as VerifyContactOtpInput,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Contact verified successfully',
    data: await ProfileService.getMyProfile(id, role),
  });
});

export const ProfileController = {
  getMyProfile,
  updateMyProfile,
  requestContactOtp,
  verifyContactOtp,
};
