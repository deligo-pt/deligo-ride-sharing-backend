import { Router } from 'express';
import { authenticate, authorize } from '../../middlewares/auth';
import { validateRequest } from '../../middlewares/validateRequest';
import { AssignmentController } from './assignment.controller';
import { AssignmentValidation } from './assignment.validation';

/**
 * Operator / Fleet Manager assignment management, mounted at /operator/assignments.
 * The Operator is resolved from the authenticated owner/membership; no operatorId is accepted.
 */
const operatorAssignmentRouter: Router = Router();

operatorAssignmentRouter.get(
  '/eligible-drivers',
  authenticate,
  authorize('TVDE_OPERATOR', 'FLEET_MANAGER'),
  validateRequest(AssignmentValidation.candidates),
  AssignmentController.listEligibleDrivers,
);

operatorAssignmentRouter.get(
  '/eligible-vehicles',
  authenticate,
  authorize('TVDE_OPERATOR', 'FLEET_MANAGER'),
  validateRequest(AssignmentValidation.candidates),
  AssignmentController.listEligibleVehicles,
);

operatorAssignmentRouter.get(
  '/history',
  authenticate,
  authorize('TVDE_OPERATOR', 'FLEET_MANAGER'),
  validateRequest(AssignmentValidation.history),
  AssignmentController.listAssignmentHistory,
);

operatorAssignmentRouter.get(
  '/',
  authenticate,
  authorize('TVDE_OPERATOR', 'FLEET_MANAGER'),
  validateRequest(AssignmentValidation.list),
  AssignmentController.listAssignments,
);

operatorAssignmentRouter.post(
  '/',
  authenticate,
  authorize('TVDE_OPERATOR', 'FLEET_MANAGER'),
  validateRequest(AssignmentValidation.create),
  AssignmentController.createAssignment,
);

operatorAssignmentRouter.get(
  '/:id/history',
  authenticate,
  authorize('TVDE_OPERATOR', 'FLEET_MANAGER'),
  validateRequest(AssignmentValidation.idHistory),
  AssignmentController.getAssignmentHistory,
);

operatorAssignmentRouter.get(
  '/:id',
  authenticate,
  authorize('TVDE_OPERATOR', 'FLEET_MANAGER'),
  validateRequest(AssignmentValidation.id),
  AssignmentController.getAssignment,
);

operatorAssignmentRouter.post(
  '/:id/change',
  authenticate,
  authorize('TVDE_OPERATOR', 'FLEET_MANAGER'),
  validateRequest(AssignmentValidation.change),
  AssignmentController.changeAssignment,
);

operatorAssignmentRouter.patch(
  '/:id/suspend',
  authenticate,
  authorize('TVDE_OPERATOR', 'FLEET_MANAGER'),
  validateRequest(AssignmentValidation.suspend),
  AssignmentController.suspendAssignment,
);

operatorAssignmentRouter.patch(
  '/:id/reactivate',
  authenticate,
  authorize('TVDE_OPERATOR', 'FLEET_MANAGER'),
  validateRequest(AssignmentValidation.reactivate),
  AssignmentController.reactivateAssignment,
);

operatorAssignmentRouter.patch(
  '/:id/terminate',
  authenticate,
  authorize('TVDE_OPERATOR', 'FLEET_MANAGER'),
  validateRequest(AssignmentValidation.terminate),
  AssignmentController.terminateAssignment,
);

/**
 * Admin read-only oversight, mounted at /admin/assignments. Admin mutations are deliberately not
 * exposed: Part 8 assigns responsibility for the fleet to the owning Operator.
 */
const adminAssignmentRouter: Router = Router();

adminAssignmentRouter.get(
  '/history',
  authenticate,
  authorize('ADMIN'),
  validateRequest(AssignmentValidation.adminList),
  AssignmentController.adminListAssignmentHistory,
);

adminAssignmentRouter.get(
  '/',
  authenticate,
  authorize('ADMIN'),
  validateRequest(AssignmentValidation.adminList),
  AssignmentController.adminListAssignments,
);

adminAssignmentRouter.get(
  '/:id/history',
  authenticate,
  authorize('ADMIN'),
  validateRequest(AssignmentValidation.idHistory),
  AssignmentController.adminGetAssignmentHistory,
);

adminAssignmentRouter.get(
  '/:id',
  authenticate,
  authorize('ADMIN'),
  validateRequest(AssignmentValidation.id),
  AssignmentController.adminGetAssignment,
);

export { operatorAssignmentRouter, adminAssignmentRouter };
