import { Router } from 'express';
import { authenticate, authorize } from '../../middlewares/auth';
import { validateRequest } from '../../middlewares/validateRequest';
import { DriverDispatchController } from './dispatch.controller';
import {
  DispatchOfferIdParamSchema,
  RejectDispatchOfferSchema,
  UpdateDispatchAvailabilitySchema,
} from './dispatch.validation';

const router: Router = Router();

router.use(authenticate, authorize('DRIVER'));

router.get('/offers', DriverDispatchController.listDriverOffers);
router.post(
  '/offers/:offerId/accept',
  validateRequest({ params: DispatchOfferIdParamSchema }),
  DriverDispatchController.acceptOffer,
);
router.post(
  '/offers/:offerId/reject',
  validateRequest({ params: DispatchOfferIdParamSchema, body: RejectDispatchOfferSchema }),
  DriverDispatchController.rejectOffer,
);
router.get('/status', DriverDispatchController.getDriverStatus);
router.patch(
  '/availability',
  validateRequest({ body: UpdateDispatchAvailabilitySchema }),
  DriverDispatchController.updateAvailability,
);

export const driverDispatchRouter = router;
