import { Router } from 'express';
import { validateRequest } from '../../middlewares/validateRequest';
import { PricingController } from './pricing.controller';
import { PricingValidation } from './pricing.validation';
import { adminRoute } from '../../middlewares/protect';

const router: Router = Router();

router.get('/', ...adminRoute('admin:pricing-config:view'), PricingController.getPricingRules);
router.patch(
  '/:vehicleType',
  ...adminRoute('admin:pricing-config:manage'),
  validateRequest(PricingValidation.updateRule),
  PricingController.updatePricingRule,
);

export const pricingRouter = router;
