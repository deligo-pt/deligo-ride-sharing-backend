import { Router } from 'express';
import { authenticate, authorize } from '../../middlewares/auth';
import { validateRequest } from '../../middlewares/validateRequest';
import { DriverRegistrationController } from './driver-registration.controller';
import { DriverRegistrationValidation } from './driver-registration.validation';

const router: Router = Router();

router.get('/me', authenticate, authorize('DRIVER'), DriverRegistrationController.getMine);

router.put(
  '/me',
  authenticate,
  authorize('DRIVER'),
  validateRequest(DriverRegistrationValidation.save),
  DriverRegistrationController.saveMine,
);

router.post(
  '/me/submit',
  authenticate,
  authorize('DRIVER'),
  DriverRegistrationController.submitMine,
);

router.post(
  '/me/cancel',
  authenticate,
  authorize('DRIVER'),
  DriverRegistrationController.cancelMine,
);

// ADMIN covers SUPER_ADMIN.
router.get(
  '/',
  authenticate,
  authorize('ADMIN'),
  validateRequest(DriverRegistrationValidation.list),
  DriverRegistrationController.list,
);

router.get(
  '/:id',
  authenticate,
  authorize('ADMIN'),
  validateRequest(DriverRegistrationValidation.byId),
  DriverRegistrationController.getOne,
);

router.patch(
  '/:id/complete',
  authenticate,
  authorize('ADMIN'),
  validateRequest(DriverRegistrationValidation.byId),
  DriverRegistrationController.complete,
);

export const driverRegistrationRouter = router;
