import { Router } from 'express';
import { authenticate, authorize } from '../../middlewares/auth';
import { rideRateLimiter } from '../../middlewares/rateLimiter';
import { validateRequest } from '../../middlewares/validateRequest';
import { requireCustomerFor } from '../customer/customer.middleware';
import { PricingCustomerController } from './pricing.customer.controller';
import { EstimateFareQuoteSchema, QuoteIdParamSchema } from './pricing.quote.validation';

/** Part 16 §18.2 — Customer estimated fare and FareQuote APIs. */
const router: Router = Router();

const activeCustomer = requireCustomerFor('GET_FARE_ESTIMATE');

router.post(
  '/estimate',
  authenticate,
  authorize('CUSTOMER'),
  activeCustomer,
  rideRateLimiter,
  validateRequest({ body: EstimateFareQuoteSchema }),
  PricingCustomerController.estimate,
);

router.get(
  '/quotes/:quoteId',
  authenticate,
  authorize('CUSTOMER'),
  activeCustomer,
  validateRequest({ params: QuoteIdParamSchema }),
  PricingCustomerController.getQuote,
);

router.post(
  '/quotes/:quoteId/accept',
  authenticate,
  authorize('CUSTOMER'),
  activeCustomer,
  validateRequest({ params: QuoteIdParamSchema }),
  PricingCustomerController.acceptQuote,
);

export const pricingCustomerRouter = router;
