import { catchAsync } from '../../utils/catchAsync';
import { sendResponse } from '../../utils/sendResponse';
import { ReferralAdminService } from './referral.admin.service';
import { ReferralUserService } from './referral.user.service';
import type {
  AdminReferralListQuery,
  MyReferralListQuery,
  SetCustomCodeInput,
  UpdateReferralConfigInput,
  VoidReferralInput,
} from './referral.validation';

const getMySummary = catchAsync(async (req, res) => {
  const data = await ReferralUserService.getMySummary(req.user!.id);
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Referral summary retrieved successfully',
    data,
  });
});

const listMyReferrals = catchAsync(async (req, res) => {
  const { referrals, meta } = await ReferralUserService.listMyReferrals(
    req.user!.id,
    req.query as unknown as MyReferralListQuery,
  );
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Referrals retrieved successfully',
    meta,
    data: { referrals },
  });
});

const adminList = catchAsync(async (req, res) => {
  const { referrals, meta } = await ReferralAdminService.listReferrals(
    req.query as unknown as AdminReferralListQuery,
  );
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Referrals retrieved successfully',
    meta,
    data: { referrals },
  });
});

const adminGet = catchAsync(async (req, res) => {
  const referral = await ReferralAdminService.getReferral(req.params.id as string);
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Referral retrieved successfully',
    data: { referral },
  });
});

const adminVoid = catchAsync(async (req, res) => {
  const result = await ReferralAdminService.voidReferral(
    req.user!.id,
    req.params.id as string,
    req.body as VoidReferralInput,
  );
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Referral voided successfully',
    data: result,
  });
});

const adminGetConfig = catchAsync(async (_req, res) => {
  const config = await ReferralAdminService.getConfig();
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Referral program settings retrieved successfully',
    data: { config },
  });
});

const adminUpdateConfig = catchAsync(async (req, res) => {
  const config = await ReferralAdminService.updateConfig(
    req.user!.id,
    req.body as UpdateReferralConfigInput,
  );
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Referral program settings updated successfully',
    data: { config },
  });
});

const adminSetCustomCode = catchAsync(async (req, res) => {
  const data = await ReferralAdminService.setCustomCode(
    req.user!.id,
    req.params.userId as string,
    req.body as SetCustomCodeInput,
  );
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Custom referral code updated successfully',
    data,
  });
});

export const ReferralController = {
  getMySummary,
  listMyReferrals,
  adminList,
  adminGet,
  adminVoid,
  adminGetConfig,
  adminUpdateConfig,
  adminSetCustomCode,
};
