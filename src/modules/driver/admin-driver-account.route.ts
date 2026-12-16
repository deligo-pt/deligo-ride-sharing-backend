import { Router, type RequestHandler } from 'express';
import { adminRoute } from '../../middlewares/protect';
import { validateRequest } from '../../middlewares/validateRequest';
import { DriverAccountController } from './driver-account.controller';
import { driverAccountError } from './driver-account.errors';
import { DriverAccountValidation } from './driver-account.validation';

/**
 * Mounted at /admin/drivers. Only administrators change a Driver account: Operators and Fleet
 * Managers have authority over their association only (Part 4 addendum §4A.4). Step-up for the
 * suspend and deactivate codes comes from the permission catalogue.
 */
const router: Router = Router();

const params = validateRequest({ params: DriverAccountValidation.driverParams });
const requireReason: RequestHandler = (req, _res, next) => {
  const body = req.body as { reasonCode?: unknown } | undefined;
  next(
    body?.reasonCode
      ? undefined
      : driverAccountError('DRIVER_STATUS_REASON_REQUIRED', 'A reasonCode is required.'),
  );
};
const change = [
  requireReason,
  validateRequest({
    params: DriverAccountValidation.driverParams,
    body: DriverAccountValidation.adminChange,
  }),
];

router.get(
  '/:driverId/account',
  ...adminRoute('admin:driver:view'),
  params,
  DriverAccountController.adminView,
);
router.get(
  '/:driverId/account/history',
  ...adminRoute('admin:driver:view'),
  validateRequest({
    params: DriverAccountValidation.driverParams,
    query: DriverAccountValidation.historyQuery,
  }),
  DriverAccountController.adminHistory,
);
router.post(
  '/:driverId/account/suspend',
  ...adminRoute('admin:driver:suspend'),
  ...change,
  DriverAccountController.adminSuspend,
);
router.post(
  '/:driverId/account/reactivate',
  ...adminRoute('admin:driver:reactivate'),
  ...change,
  DriverAccountController.adminReactivate,
);
router.post(
  '/:driverId/account/deactivate',
  ...adminRoute('admin:driver:deactivate'),
  ...change,
  DriverAccountController.adminDeactivate,
);

export const adminDriverAccountRouter = router;
