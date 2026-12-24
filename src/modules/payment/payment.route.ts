import { Router } from 'express';
import { authenticate, authorize } from '../../middlewares/auth';
import { paymentRateLimiter } from '../../middlewares/rateLimiter';
import { validateRequest } from '../../middlewares/validateRequest';
import { requireCustomerFor } from '../customer/customer.middleware';
import { PaymentController } from './payment.controller';
import { rejectSensitiveCardFields } from './payment.middleware';
import {
  confirmPaymentSchema,
  createPaymentMethodSchema,
  createPaymentSchema,
  listPaymentsQuerySchema,
  methodIdParamSchema,
  paymentIdParamSchema,
  retryPaymentSchema,
  setupIntentSchema,
} from './payment.validation';

export const paymentRouter: Router = Router();
export const paymentMethodRouter: Router = Router();

paymentRouter.post(
  '/',
  authenticate,
  authorize('CUSTOMER'),
  requireCustomerFor('SETTLE_EXISTING_PAYMENT'),
  rejectSensitiveCardFields,
  paymentRateLimiter,
  validateRequest({ body: createPaymentSchema }),
  PaymentController.createPayment,
);

paymentRouter.get(
  '/',
  authenticate,
  authorize('CUSTOMER'),
  requireCustomerFor('VIEW_OWN_HISTORY'),
  validateRequest({ query: listPaymentsQuerySchema }),
  PaymentController.listMyPayments,
);

// Before '/:paymentId', which would otherwise read "config" as an id.
paymentRouter.get('/config', authenticate, authorize('CUSTOMER'), PaymentController.getClientConfig);

paymentRouter.get(
  '/:paymentId',
  authenticate,
  authorize('CUSTOMER', 'DRIVER', 'TVDE_OPERATOR', 'FLEET_MANAGER'),
  requireCustomerFor('VIEW_OWN_HISTORY'),
  validateRequest({ params: paymentIdParamSchema }),
  PaymentController.getPayment,
);

paymentRouter.get(
  '/:paymentId/status',
  authenticate,
  authorize('CUSTOMER', 'DRIVER', 'TVDE_OPERATOR', 'FLEET_MANAGER'),
  requireCustomerFor('VIEW_OWN_HISTORY'),
  validateRequest({ params: paymentIdParamSchema }),
  PaymentController.getPaymentStatus,
);

paymentRouter.post(
  '/:paymentId/confirm',
  authenticate,
  authorize('CUSTOMER'),
  requireCustomerFor('SETTLE_EXISTING_PAYMENT'),
  paymentRateLimiter,
  validateRequest({ params: paymentIdParamSchema, body: confirmPaymentSchema }),
  PaymentController.confirmPayment,
);

paymentRouter.post(
  '/:paymentId/retry',
  authenticate,
  authorize('CUSTOMER'),
  requireCustomerFor('SETTLE_EXISTING_PAYMENT'),
  rejectSensitiveCardFields,
  paymentRateLimiter,
  validateRequest({ params: paymentIdParamSchema, body: retryPaymentSchema }),
  PaymentController.retryPayment,
);

paymentMethodRouter.get(
  '/',
  authenticate,
  authorize('CUSTOMER'),
  requireCustomerFor('VIEW_OWN_HISTORY'),
  PaymentController.listPaymentMethods,
);

paymentMethodRouter.post(
  '/',
  authenticate,
  authorize('CUSTOMER'),
  requireCustomerFor('ADD_PAYMENT_METHOD'),
  rejectSensitiveCardFields,
  paymentRateLimiter,
  validateRequest({ body: createPaymentMethodSchema }),
  PaymentController.registerPaymentMethod,
);

paymentMethodRouter.post(
  '/setup-intent',
  authenticate,
  authorize('CUSTOMER'),
  requireCustomerFor('ADD_PAYMENT_METHOD'),
  paymentRateLimiter,
  validateRequest({ body: setupIntentSchema }),
  PaymentController.createSetupIntent,
);

paymentMethodRouter.delete(
  '/:methodId',
  authenticate,
  authorize('CUSTOMER'),
  requireCustomerFor('REMOVE_PAYMENT_METHOD'),
  paymentRateLimiter,
  validateRequest({ params: methodIdParamSchema }),
  PaymentController.removePaymentMethod,
);
