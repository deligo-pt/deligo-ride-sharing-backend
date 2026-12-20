import { Router } from 'express';
import { validateRequest } from '../../middlewares/validateRequest';
import { providerParamSchema } from './payment.validation';
import { PaymentWebhookController } from './webhook.controller';

export const paymentWebhookRouter: Router = Router();

paymentWebhookRouter.post(
  '/:provider',
  validateRequest({ params: providerParamSchema }),
  PaymentWebhookController.receiveWebhook,
);
