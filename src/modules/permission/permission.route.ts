import { Router } from 'express';
import { authenticate, authorize } from '../../middlewares/auth';
import { adminRoute } from '../../middlewares/protect';
import { validateRequest } from '../../middlewares/validateRequest';
import { PermissionController } from './permission.controller';
import { PermissionValidation } from './permission.validation';

/**
 * Admin permission grants (Authentication spec 8.2), mounted at /users. Changing them is
 * SUPER_ADMIN only (`admin:permission:manage`); without it an ADMIN account can do nothing.
 */
const router: Router = Router();

router.get(
  '/permissions/catalogue',
  authenticate,
  authorize('ADMIN'),
  PermissionController.catalogue,
);

router.get(
  '/:userId/permissions',
  ...adminRoute(['admin:permission:manage', 'admin:user:view'], { mode: 'ANY' }),
  validateRequest(PermissionValidation.byUser),
  PermissionController.listForUser,
);

router.put(
  '/:userId/permissions',
  ...adminRoute('admin:permission:manage'),
  validateRequest(PermissionValidation.set),
  PermissionController.replaceForUser,
);

export const permissionRouter = router;
