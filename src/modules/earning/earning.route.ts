import { Router } from 'express';
import type { FleetManagerPermission } from '@prisma/client';
import { authenticate, authorize } from '../../middlewares/auth';
import { requireOperatorScope } from '../../middlewares/operatorScope';
import { adminRoute } from '../../middlewares/protect';
import { validateRequest } from '../../middlewares/validateRequest';
import {
  AdminEarningController,
  AdminEarningPolicyController,
  DriverEarningController,
  OperatorEarningController,
  OperatorEarningPolicyController,
} from './earning.controller';
import { EarningValidation as V } from './earning.validation';

/** The Operator's owner, or an active Fleet Manager holding `permission`. */
export const operatorFinance = (permission: FleetManagerPermission) => [
  authenticate,
  authorize('TVDE_OPERATOR', 'FLEET_MANAGER'),
  requireOperatorScope({ permission, operatorStatus: 'ANY' }),
];

/** Mounted at `/driver/earnings`. */
export const driverEarningRouter: Router = Router();
driverEarningRouter.use(authenticate, authorize('DRIVER'));
driverEarningRouter.get('/', validateRequest(V.list), DriverEarningController.list);
driverEarningRouter.get('/summary', DriverEarningController.summary);
driverEarningRouter.get(
  '/by-period',
  validateRequest(V.byPeriod),
  DriverEarningController.byPeriod,
);
driverEarningRouter.get('/:earningId', validateRequest(V.byId), DriverEarningController.detail);

/** Mounted at `/operator/driver-earnings`. */
export const operatorEarningRouter: Router = Router();
operatorEarningRouter.use(...operatorFinance('EARNING_VIEW'));
operatorEarningRouter.get('/', validateRequest(V.list), OperatorEarningController.list);
operatorEarningRouter.get(
  '/summary',
  validateRequest(V.summary),
  OperatorEarningController.summary,
);
operatorEarningRouter.get('/report', validateRequest(V.report), OperatorEarningController.report);
operatorEarningRouter.get('/:earningId', validateRequest(V.byId), OperatorEarningController.detail);

/** Mounted at `/operator/earning-policies`. Refused unless the business enabled it. */
export const operatorEarningPolicyRouter: Router = Router();
operatorEarningPolicyRouter.use(authenticate, authorize('TVDE_OPERATOR'), requireOperatorScope());
operatorEarningPolicyRouter.get(
  '/',
  validateRequest(V.policyList),
  OperatorEarningPolicyController.list,
);
operatorEarningPolicyRouter.post(
  '/',
  validateRequest(V.policyCreate),
  OperatorEarningPolicyController.create,
);
operatorEarningPolicyRouter.get(
  '/:policyId',
  validateRequest(V.policyById),
  OperatorEarningPolicyController.detail,
);
operatorEarningPolicyRouter.post(
  '/:policyId/versions',
  validateRequest(V.policyVersion),
  OperatorEarningPolicyController.createVersion,
);
operatorEarningPolicyRouter.post(
  '/:policyId/activate',
  validateRequest(V.policyById),
  OperatorEarningPolicyController.activate,
);
operatorEarningPolicyRouter.post(
  '/:policyId/deactivate',
  validateRequest(V.policyById),
  OperatorEarningPolicyController.deactivate,
);

const viewEarnings = adminRoute('admin:earning:view');

/** Mounted at `/admin/earnings`. */
export const adminEarningRouter: Router = Router();
adminEarningRouter.get('/', ...viewEarnings, validateRequest(V.list), AdminEarningController.list);
adminEarningRouter.get(
  '/summary',
  ...viewEarnings,
  validateRequest(V.summary),
  AdminEarningController.summary,
);
adminEarningRouter.get(
  '/report',
  ...viewEarnings,
  validateRequest(V.report),
  AdminEarningController.report,
);
adminEarningRouter.get(
  '/issues',
  ...viewEarnings,
  validateRequest(V.issues),
  AdminEarningController.issues,
);
adminEarningRouter.get(
  '/reconciliation',
  ...viewEarnings,
  validateRequest(V.reconciliation),
  AdminEarningController.reconciliation,
);
adminEarningRouter.get(
  '/:earningId',
  ...viewEarnings,
  validateRequest(V.byId),
  AdminEarningController.detail,
);
adminEarningRouter.post(
  '/:earningId/hold',
  ...adminRoute('admin:earning:hold'),
  validateRequest(V.reason),
  AdminEarningController.hold,
);
adminEarningRouter.post(
  '/:earningId/release',
  ...adminRoute('admin:earning:release'),
  validateRequest(V.reason),
  AdminEarningController.release,
);
adminEarningRouter.post(
  '/:earningId/adjust',
  ...adminRoute('admin:financial-adjustment:create'),
  validateRequest(V.adjust),
  AdminEarningController.adjust,
);

const viewPolicies = adminRoute('admin:earning-policy:view');
const managePolicies = adminRoute('admin:earning-policy:manage');

/** Mounted at `/admin/earning-policies`. */
export const adminEarningPolicyRouter: Router = Router();
adminEarningPolicyRouter.get(
  '/',
  ...viewPolicies,
  validateRequest(V.policyList),
  AdminEarningPolicyController.list,
);
adminEarningPolicyRouter.post(
  '/',
  ...managePolicies,
  validateRequest(V.policyCreate),
  AdminEarningPolicyController.create,
);
adminEarningPolicyRouter.get(
  '/:policyId',
  ...viewPolicies,
  validateRequest(V.policyById),
  AdminEarningPolicyController.detail,
);
adminEarningPolicyRouter.post(
  '/:policyId/versions',
  ...managePolicies,
  validateRequest(V.policyVersion),
  AdminEarningPolicyController.createVersion,
);
adminEarningPolicyRouter.post(
  '/:policyId/activate',
  ...managePolicies,
  validateRequest(V.policyById),
  AdminEarningPolicyController.activate,
);
adminEarningPolicyRouter.post(
  '/:policyId/deactivate',
  ...managePolicies,
  validateRequest(V.policyById),
  AdminEarningPolicyController.deactivate,
);
