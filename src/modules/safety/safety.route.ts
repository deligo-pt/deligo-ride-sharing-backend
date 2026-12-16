import { Router } from 'express';
import { authenticate, authorize } from '../../middlewares/auth';
import { validateRequest } from '../../middlewares/validateRequest';
import { SafetyController } from './safety.controller';
import { SafetyValidation } from './safety.validation';
import { adminRoute } from '../../middlewares/protect';

const router: Router = Router();

router.get('/sos/active', ...adminRoute('admin:security-incident:view'), SafetyController.getActiveAlerts);

router.post(
  '/sos',
  authenticate,
  authorize('CUSTOMER', 'DRIVER'),
  validateRequest(SafetyValidation.triggerSos),
  SafetyController.triggerSos,
);

router.patch(
  '/sos/:id/resolve',
  ...adminRoute('admin:security-incident:manage'),
  validateRequest(SafetyValidation.resolveAlert),
  SafetyController.resolveAlert,
);

export const safetyRouter = router;
