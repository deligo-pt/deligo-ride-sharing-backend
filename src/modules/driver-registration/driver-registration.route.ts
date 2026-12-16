import { Router } from 'express';
import { authorize, authenticateOnboarding } from '../../middlewares/auth';
import { validateRequest } from '../../middlewares/validateRequest';
import { DriverRegistrationController } from './driver-registration.controller';
import { DriverRegistrationValidation } from './driver-registration.validation';
import { adminRoute } from '../../middlewares/protect';

const router: Router = Router();

router.get('/me', authenticateOnboarding, authorize('DRIVER'), DriverRegistrationController.getMine);

router.put(
  '/me',
  authenticateOnboarding,
  authorize('DRIVER'),
  validateRequest(DriverRegistrationValidation.save),
  DriverRegistrationController.saveMine,
);

router.post(
  '/me/submit',
  authenticateOnboarding,
  authorize('DRIVER'),
  DriverRegistrationController.submitMine,
);

router.post(
  '/me/cancel',
  authenticateOnboarding,
  authorize('DRIVER'),
  DriverRegistrationController.cancelMine,
);

// ADMIN covers SUPER_ADMIN.
router.get(
  '/',
  ...adminRoute(['admin:driver:view', 'admin:driver:registration-review'], { mode: 'ANY' }),
  validateRequest(DriverRegistrationValidation.list),
  DriverRegistrationController.list,
);

router.get(
  '/:id',
  ...adminRoute(['admin:driver:view', 'admin:driver:registration-review'], { mode: 'ANY' }),
  validateRequest(DriverRegistrationValidation.byId),
  DriverRegistrationController.getOne,
);

router.patch(
  '/:id/complete',
  ...adminRoute('admin:driver:registration-review'),
  validateRequest(DriverRegistrationValidation.byId),
  DriverRegistrationController.complete,
);

export const driverRegistrationRouter = router;
