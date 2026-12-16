import { Router } from 'express';
import { authenticate, authorize } from '../../middlewares/auth';
import { validateRequest } from '../../middlewares/validateRequest';
import { EligibilityController } from './eligibility.controller';
import { EligibilityValidation } from './eligibility.validation';
import { adminRoute } from '../../middlewares/protect';
import { scopeFleetManager } from '../../middlewares/operatorScope';

/**
 * Admin eligibility management. Overrides are an administrative compliance control; Operators can
 * read and request a recheck but cannot grant themselves an exemption.
 */
const adminEligibilityRouter: Router = Router();

adminEligibilityRouter.get(
  '/',
  ...adminRoute('admin:driver-eligibility:view'),
  validateRequest(EligibilityValidation.list),
  EligibilityController.adminList,
);

adminEligibilityRouter.get(
  '/:driverProfileId',
  ...adminRoute('admin:driver-eligibility:view'),
  validateRequest(EligibilityValidation.driver),
  EligibilityController.adminGet,
);

adminEligibilityRouter.get(
  '/:driverProfileId/history',
  ...adminRoute('admin:driver-eligibility:view'),
  validateRequest(EligibilityValidation.history),
  EligibilityController.adminHistory,
);

adminEligibilityRouter.get(
  '/:driverProfileId/audit',
  ...adminRoute('admin:driver-eligibility:view'),
  validateRequest(EligibilityValidation.audit),
  EligibilityController.adminAudit,
);

adminEligibilityRouter.post(
  '/:driverProfileId/recheck',
  ...adminRoute('admin:driver-eligibility:view'),
  validateRequest(EligibilityValidation.recheck),
  EligibilityController.adminRecheck,
);

adminEligibilityRouter.patch(
  '/:driverProfileId/compliance',
  ...adminRoute('admin:driver-document:verify'),
  validateRequest(EligibilityValidation.verifyCompliance),
  EligibilityController.adminVerifyCompliance,
);

adminEligibilityRouter.post(
  '/:driverProfileId/overrides',
  authenticate,
  authorize('SUPER_ADMIN'),
  validateRequest(EligibilityValidation.createOverride),
  EligibilityController.adminCreateOverride,
);

adminEligibilityRouter.patch(
  '/:driverProfileId/overrides/:overrideId/revoke',
  authenticate,
  authorize('SUPER_ADMIN'),
  validateRequest(EligibilityValidation.revokeOverride),
  EligibilityController.adminRevokeOverride,
);

/**
 * Operator / Fleet Manager visibility, mounted at /operator/driver-eligibility. The Operator is
 * resolved from the authenticated owner/membership; no operatorId is accepted from the client.
 * Access requires DRIVER_VIEW.
 */
const operatorEligibilityRouter: Router = Router();

operatorEligibilityRouter.get(
  '/',
  authenticate,
  authorize('TVDE_OPERATOR', 'FLEET_MANAGER'),
  scopeFleetManager,
  validateRequest(EligibilityValidation.list),
  EligibilityController.operatorList,
);

operatorEligibilityRouter.get(
  '/:driverProfileId',
  authenticate,
  authorize('TVDE_OPERATOR', 'FLEET_MANAGER'),
  scopeFleetManager,
  validateRequest(EligibilityValidation.driver),
  EligibilityController.operatorGet,
);

operatorEligibilityRouter.get(
  '/:driverProfileId/history',
  authenticate,
  authorize('TVDE_OPERATOR', 'FLEET_MANAGER'),
  scopeFleetManager,
  validateRequest(EligibilityValidation.history),
  EligibilityController.operatorHistory,
);

operatorEligibilityRouter.get(
  '/:driverProfileId/audit',
  authenticate,
  authorize('TVDE_OPERATOR', 'FLEET_MANAGER'),
  scopeFleetManager,
  validateRequest(EligibilityValidation.audit),
  EligibilityController.operatorAudit,
);

operatorEligibilityRouter.post(
  '/:driverProfileId/recheck',
  authenticate,
  authorize('TVDE_OPERATOR', 'FLEET_MANAGER'),
  scopeFleetManager,
  validateRequest(EligibilityValidation.recheck),
  EligibilityController.operatorRecheck,
);

export { adminEligibilityRouter, operatorEligibilityRouter };
