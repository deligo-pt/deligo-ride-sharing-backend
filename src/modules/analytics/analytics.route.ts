import { Router } from 'express';
import { validateRequest } from '../../middlewares/validateRequest';
import { AnalyticsController } from './analytics.controller';
import { AnalyticsValidation } from './analytics.validation';
import { adminRoute } from '../../middlewares/protect';

const router: Router = Router();

router.get('/dashboard', ...adminRoute('admin:dashboard:view'), AnalyticsController.getDashboard);
router.get(
  '/trends',
  ...adminRoute('admin:report:view'),
  validateRequest(AnalyticsValidation.trends),
  AnalyticsController.getTrends,
);
router.get(
  '/export',
  ...adminRoute('admin:report:export'),
  validateRequest(AnalyticsValidation.exportReport),
  AnalyticsController.exportReport,
);

export const analyticsRouter = router;
