import { Router } from 'express';
import { authenticate, authorize } from '../../middlewares/auth';
import { adminRoute } from '../../middlewares/protect';
import { paymentRateLimiter } from '../../middlewares/rateLimiter';
import { validateRequest } from '../../middlewares/validateRequest';
import { operatorFinance } from '../earning/earning.route';
import { providerParamSchema } from '../payment/payment.validation';
import {
  AdminPayoutController,
  AdminPayoutDestinationController,
  DriverPayoutController,
  DriverPayoutDestinationController,
  OperatorPayoutController,
  receivePayoutWebhook,
} from './payout.controller';
import { PayoutValidation as V } from './payout.validation';

/** Mounted at `/driver/payouts`. */
export const driverPayoutRouter: Router = Router();
driverPayoutRouter.use(authenticate, authorize('DRIVER'));
driverPayoutRouter.get('/', validateRequest(V.list), DriverPayoutController.list);
driverPayoutRouter.post(
  '/',
  paymentRateLimiter,
  validateRequest(V.request),
  DriverPayoutController.request,
);
driverPayoutRouter.get('/:payoutId', validateRequest(V.byId), DriverPayoutController.detail);
driverPayoutRouter.post(
  '/:payoutId/cancel',
  validateRequest(V.byId),
  DriverPayoutController.cancel,
);

/** Mounted at `/driver/payout-destinations`. */
export const driverPayoutDestinationRouter: Router = Router();
driverPayoutDestinationRouter.use(authenticate, authorize('DRIVER'));
driverPayoutDestinationRouter.get('/', DriverPayoutDestinationController.list);
driverPayoutDestinationRouter.post(
  '/',
  paymentRateLimiter,
  validateRequest(V.destinationCreate),
  DriverPayoutDestinationController.create,
);
driverPayoutDestinationRouter.post(
  '/:destinationId/default',
  validateRequest(V.destinationById),
  DriverPayoutDestinationController.setDefault,
);
driverPayoutDestinationRouter.delete(
  '/:destinationId',
  validateRequest(V.destinationById),
  DriverPayoutDestinationController.remove,
);

/** Mounted at `/operator/driver-payouts`. */
export const operatorPayoutRouter: Router = Router();
operatorPayoutRouter.get(
  '/',
  ...operatorFinance('PAYOUT_VIEW'),
  validateRequest(V.list),
  OperatorPayoutController.list,
);
operatorPayoutRouter.get(
  '/:payoutId',
  ...operatorFinance('PAYOUT_VIEW'),
  validateRequest(V.byId),
  OperatorPayoutController.detail,
);
operatorPayoutRouter.post(
  '/:payoutId/review',
  ...operatorFinance('PAYOUT_REVIEW'),
  validateRequest(V.review),
  OperatorPayoutController.review,
);

const viewPayouts = adminRoute('admin:payout:view');

/** Mounted at `/admin/payouts`. */
export const adminPayoutRouter: Router = Router();
adminPayoutRouter.get('/', ...viewPayouts, validateRequest(V.list), AdminPayoutController.list);
adminPayoutRouter.get(
  '/:payoutId',
  ...viewPayouts,
  validateRequest(V.byId),
  AdminPayoutController.detail,
);
adminPayoutRouter.post(
  '/:payoutId/approve',
  ...adminRoute('admin:payout:approve'),
  validateRequest(V.reason),
  AdminPayoutController.approve,
);
adminPayoutRouter.post(
  '/:payoutId/reject',
  ...adminRoute('admin:payout:reject'),
  validateRequest(V.reason),
  AdminPayoutController.reject,
);
adminPayoutRouter.post(
  '/:payoutId/retry',
  ...adminRoute('admin:payout:retry'),
  validateRequest(V.reason),
  AdminPayoutController.retry,
);
adminPayoutRouter.post(
  '/:payoutId/override',
  ...adminRoute('admin:payout:override'),
  validateRequest(V.override),
  AdminPayoutController.override,
);

const verifyDestinations = adminRoute('admin:payout-destination:verify');

/** Mounted at `/admin/payout-destinations`. */
export const adminPayoutDestinationRouter: Router = Router();
adminPayoutDestinationRouter.get(
  '/',
  ...viewPayouts,
  validateRequest(V.destinationList),
  AdminPayoutDestinationController.list,
);
adminPayoutDestinationRouter.get(
  '/:destinationId',
  ...viewPayouts,
  validateRequest(V.destinationById),
  AdminPayoutDestinationController.detail,
);
for (const action of ['verify', 'reject', 'suspend'] as const) {
  adminPayoutDestinationRouter.post(
    `/:destinationId/${action}`,
    ...verifyDestinations,
    validateRequest(V.destinationReason),
    AdminPayoutDestinationController[action],
  );
}

/** Mounted at `/webhooks/payouts`. Authenticated by the provider's signature, not by a token. */
export const payoutWebhookRouter: Router = Router();
payoutWebhookRouter.post(
  '/:provider',
  validateRequest({ params: providerParamSchema }),
  receivePayoutWebhook,
);
