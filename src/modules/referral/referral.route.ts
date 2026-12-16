import { Router } from 'express';
import { authenticate, authorize } from '../../middlewares/auth';
import { validateRequest } from '../../middlewares/validateRequest';
import { ReferralController } from './referral.controller';
import { ReferralValidation } from './referral.validation';
import { adminRoute } from '../../middlewares/protect';

/** Every account that can refer someone. Back-office accounts have no referral code to share. */
const REFERRER_ROLES = ['CUSTOMER', 'DRIVER', 'TVDE_OPERATOR', 'FLEET_MANAGER'] as const;

/** `/referrals`: the signed-in user's own referrals. */
const referralRouter: Router = Router();

referralRouter.get(
  '/me',
  authenticate,
  authorize(...REFERRER_ROLES),
  ReferralController.getMySummary,
);

referralRouter.get(
  '/me/list',
  authenticate,
  authorize(...REFERRER_ROLES),
  validateRequest(ReferralValidation.myList),
  ReferralController.listMyReferrals,
);

/** `/admin/referrals`: oversight and settings. `/config` is declared before `/:id` on purpose. */
const adminReferralRouter: Router = Router();

adminReferralRouter.get(
  '/config',
  ...adminRoute('admin:promotion:view'),
  ReferralController.adminGetConfig,
);

adminReferralRouter.patch(
  '/config',
  ...adminRoute('admin:promotion:manage'),
  validateRequest(ReferralValidation.updateConfig),
  ReferralController.adminUpdateConfig,
);

adminReferralRouter.get(
  '/',
  ...adminRoute('admin:promotion:view'),
  validateRequest(ReferralValidation.adminList),
  ReferralController.adminList,
);

adminReferralRouter.get(
  '/:id',
  ...adminRoute('admin:promotion:view'),
  validateRequest(ReferralValidation.adminDetail),
  ReferralController.adminGet,
);

adminReferralRouter.patch(
  '/:id/void',
  ...adminRoute('admin:promotion:manage'),
  validateRequest(ReferralValidation.adminVoid),
  ReferralController.adminVoid,
);

/** `/admin/users`: only the referral-code route lives here (user management is under `/users`). */
const adminUserReferralRouter: Router = Router();

adminUserReferralRouter.patch(
  '/:userId/referral-code',
  ...adminRoute('admin:promotion:manage'),
  validateRequest(ReferralValidation.setCustomCode),
  ReferralController.adminSetCustomCode,
);

export { referralRouter, adminReferralRouter, adminUserReferralRouter };
