import { Router } from 'express';
import { authenticateOnboarding } from '../../middlewares/auth';
import { validateRequest } from '../../middlewares/validateRequest';
import { NotificationController } from './notification.controller';
import { NotificationValidation } from './notification.validation';
import { adminRoute } from '../../middlewares/protect';

const router: Router = Router();

router.get(
  '/',
  authenticateOnboarding,
  validateRequest(NotificationValidation.list),
  NotificationController.listNotifications,
);

router.post(
  '/broadcast',
  ...adminRoute('admin:notification-campaign:manage'),
  validateRequest(NotificationValidation.broadcast),
  NotificationController.broadcast,
);

router.patch('/read-all', authenticateOnboarding, NotificationController.readAllNotifications);

router.patch(
  '/:id/read',
  authenticateOnboarding,
  validateRequest(NotificationValidation.markAsRead),
  NotificationController.readNotification,
);

router.post(
  '/test-sms',
  ...adminRoute('admin:notification-campaign:manage'),
  validateRequest(NotificationValidation.testSms),
  NotificationController.testSms,
);

export const notificationRouter = router;
