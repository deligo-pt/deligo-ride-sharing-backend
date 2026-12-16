import { Router } from 'express';
import { authenticate } from '../../middlewares/auth';
import { validateRequest } from '../../middlewares/validateRequest';
import { ReviewController } from './review.controller';
import { ReviewValidation } from './review.validation';
import { requireCustomerFor } from '../customer/customer.middleware';

const router: Router = Router();

router.get('/me', authenticate, ReviewController.getReviewsAboutMe);

router.post(
  '/',
  authenticate,
  requireCustomerFor('SUBMIT_RATING'),
  validateRequest(ReviewValidation.create),
  ReviewController.submitReview,
);

export const reviewRouter = router;
