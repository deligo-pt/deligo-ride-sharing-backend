import { Router } from 'express';
import { authenticate, authorize, authenticateOnboarding } from '../../middlewares/auth';
import { validateRequest } from '../../middlewares/validateRequest';
import { UserController } from './user.controller';
import { UserValidation } from './user.validation';
import { adminRoute } from '../../middlewares/protect';
import { requireAdminPermissionBy } from '../../middlewares/adminPermission';
import { UserStatusPermissions } from './user.permissions';

const router: Router = Router();

router.patch(
  '/fid',
  authenticateOnboarding,
  validateRequest(UserValidation.saveFid),
  UserController.saveFid,
);

router.get(
  '/',
  ...adminRoute('admin:user:view'),
  validateRequest(UserValidation.listUsers),
  UserController.listUsers,
);

router.patch(
  '/:userId/status',
  authenticate,
  authorize('ADMIN'),
  requireAdminPermissionBy(
    UserStatusPermissions.declared,
    UserStatusPermissions.pick,
  ),
  validateRequest(UserValidation.updateUserStatus),
  UserController.updateUserStatus,
);

export const userRouter = router;
