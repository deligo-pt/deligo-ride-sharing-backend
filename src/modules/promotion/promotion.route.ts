import { Router } from 'express';
import { authenticate, authorize } from '../../middlewares/auth';
import { validateRequest } from '../../middlewares/validateRequest';
import { PromotionController } from './promotion.controller';
import { PromotionValidation } from './promotion.validation';
import { adminRoute } from '../../middlewares/protect';

const router: Router = Router();

router.post(
  '/',
  ...adminRoute('admin:promotion:manage'),
  validateRequest(PromotionValidation.create),
  PromotionController.createPromoCode,
);

router.get(
  '/',
  ...adminRoute('admin:promotion:view'),
  validateRequest(PromotionValidation.list),
  PromotionController.listPromotions,
);

router.post(
  '/validate',
  authenticate,
  authorize('CUSTOMER'),
  validateRequest(PromotionValidation.validate),
  PromotionController.validatePromoCode,
);

router.patch(
  '/:id',
  ...adminRoute('admin:promotion:manage'),
  validateRequest(PromotionValidation.update),
  PromotionController.updatePromotion,
);

export const promotionRouter = router;
