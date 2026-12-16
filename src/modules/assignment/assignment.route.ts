import { Router } from 'express';
import { authenticate, authorize } from '../../middlewares/auth';
import { validateRequest } from '../../middlewares/validateRequest';
import { AssignmentController } from './assignment.controller';
import { AssignmentValidation } from './assignment.validation';
import { adminRoute } from '../../middlewares/protect';
import { scopeFleetManager } from '../../middlewares/operatorScope';

const operatorAssignmentRouter: Router = Router();

operatorAssignmentRouter.get(
  '/eligible-drivers',
  authenticate,
  authorize('TVDE_OPERATOR', 'FLEET_MANAGER'),
  scopeFleetManager,
  validateRequest(AssignmentValidation.candidates),
  AssignmentController.listEligibleDrivers,
);

operatorAssignmentRouter.get(
  '/eligible-vehicles',
  authenticate,
  authorize('TVDE_OPERATOR', 'FLEET_MANAGER'),
  scopeFleetManager,
  validateRequest(AssignmentValidation.candidates),
  AssignmentController.listEligibleVehicles,
);

operatorAssignmentRouter.get(
  '/history',
  authenticate,
  authorize('TVDE_OPERATOR', 'FLEET_MANAGER'),
  scopeFleetManager,
  validateRequest(AssignmentValidation.history),
  AssignmentController.listAssignmentHistory,
);

operatorAssignmentRouter.get(
  '/',
  authenticate,
  authorize('TVDE_OPERATOR', 'FLEET_MANAGER'),
  scopeFleetManager,
  validateRequest(AssignmentValidation.list),
  AssignmentController.listAssignments,
);

operatorAssignmentRouter.post(
  '/',
  authenticate,
  authorize('TVDE_OPERATOR', 'FLEET_MANAGER'),
  scopeFleetManager,
  validateRequest(AssignmentValidation.create),
  AssignmentController.createAssignment,
);

operatorAssignmentRouter.get(
  '/:id/history',
  authenticate,
  authorize('TVDE_OPERATOR', 'FLEET_MANAGER'),
  scopeFleetManager,
  validateRequest(AssignmentValidation.idHistory),
  AssignmentController.getAssignmentHistory,
);

operatorAssignmentRouter.get(
  '/:id',
  authenticate,
  authorize('TVDE_OPERATOR', 'FLEET_MANAGER'),
  scopeFleetManager,
  validateRequest(AssignmentValidation.id),
  AssignmentController.getAssignment,
);

operatorAssignmentRouter.post(
  '/:id/change',
  authenticate,
  authorize('TVDE_OPERATOR', 'FLEET_MANAGER'),
  scopeFleetManager,
  validateRequest(AssignmentValidation.change),
  AssignmentController.changeAssignment,
);

operatorAssignmentRouter.patch(
  '/:id/suspend',
  authenticate,
  authorize('TVDE_OPERATOR', 'FLEET_MANAGER'),
  scopeFleetManager,
  validateRequest(AssignmentValidation.suspend),
  AssignmentController.suspendAssignment,
);

operatorAssignmentRouter.patch(
  '/:id/reactivate',
  authenticate,
  authorize('TVDE_OPERATOR', 'FLEET_MANAGER'),
  scopeFleetManager,
  validateRequest(AssignmentValidation.reactivate),
  AssignmentController.reactivateAssignment,
);

operatorAssignmentRouter.patch(
  '/:id/terminate',
  authenticate,
  authorize('TVDE_OPERATOR', 'FLEET_MANAGER'),
  scopeFleetManager,
  validateRequest(AssignmentValidation.terminate),
  AssignmentController.terminateAssignment,
);

const adminAssignmentRouter: Router = Router();

adminAssignmentRouter.get(
  '/history',
  ...adminRoute(['admin:driver:view', 'admin:vehicle:view'], { mode: 'ANY' }),
  validateRequest(AssignmentValidation.adminList),
  AssignmentController.adminListAssignmentHistory,
);

adminAssignmentRouter.get(
  '/',
  ...adminRoute(['admin:driver:view', 'admin:vehicle:view'], { mode: 'ANY' }),
  validateRequest(AssignmentValidation.adminList),
  AssignmentController.adminListAssignments,
);

adminAssignmentRouter.get(
  '/:id/history',
  ...adminRoute(['admin:driver:view', 'admin:vehicle:view'], { mode: 'ANY' }),
  validateRequest(AssignmentValidation.idHistory),
  AssignmentController.adminGetAssignmentHistory,
);

adminAssignmentRouter.get(
  '/:id',
  ...adminRoute(['admin:driver:view', 'admin:vehicle:view'], { mode: 'ANY' }),
  validateRequest(AssignmentValidation.id),
  AssignmentController.adminGetAssignment,
);

export { operatorAssignmentRouter, adminAssignmentRouter };
