import { Router } from 'express';
import { authenticate, authorize } from '../../middlewares/auth';
import { validateRequest } from '../../middlewares/validateRequest';
import { AssociationController } from './association.controller';
import { AssociationValidation } from './association.validation';

/**
 * Driver-facing routes, mounted at /drivers/me.
 * A Driver can see only their own associations and act only on their own invitations/requests.
 */
const driverAssociationRouter: Router = Router();

driverAssociationRouter.get(
  '/available-operators',
  authenticate,
  authorize('DRIVER'),
  validateRequest(AssociationValidation.availableOperators),
  AssociationController.listAvailableOperators,
);

driverAssociationRouter.get(
  '/associations',
  authenticate,
  authorize('DRIVER'),
  validateRequest(AssociationValidation.list),
  AssociationController.listMyAssociations,
);

driverAssociationRouter.get(
  '/associations/:id',
  authenticate,
  authorize('DRIVER'),
  validateRequest(AssociationValidation.id),
  AssociationController.getMyAssociation,
);

driverAssociationRouter.post(
  '/associations',
  authenticate,
  authorize('DRIVER'),
  validateRequest(AssociationValidation.driverRequest),
  AssociationController.requestAssociation,
);

driverAssociationRouter.patch(
  '/associations/:id/accept',
  authenticate,
  authorize('DRIVER'),
  validateRequest(AssociationValidation.acceptInvitation),
  AssociationController.acceptAssociation,
);

driverAssociationRouter.patch(
  '/associations/:id/reject',
  authenticate,
  authorize('DRIVER'),
  validateRequest(AssociationValidation.driverReject),
  AssociationController.rejectInvitation,
);

driverAssociationRouter.patch(
  '/associations/:id/termination-request',
  authenticate,
  authorize('DRIVER'),
  validateRequest(AssociationValidation.terminationRequest),
  AssociationController.requestTermination,
);

driverAssociationRouter.patch(
  '/associations/:id/termination-confirm',
  authenticate,
  authorize('DRIVER'),
  validateRequest(AssociationValidation.terminationConfirm),
  AssociationController.confirmTermination,
);

driverAssociationRouter.patch(
  '/associations/:id/termination-decline',
  authenticate,
  authorize('DRIVER'),
  validateRequest(AssociationValidation.terminationDecline),
  AssociationController.declineTermination,
);

/**
 * Operator and Fleet Manager routes, mounted at /operator.
 * Fleet Manager permissions are enforced inside the service, after the route proves the role.
 */
const operatorAssociationRouter: Router = Router();

operatorAssociationRouter.get(
  '/drivers',
  authenticate,
  authorize('TVDE_OPERATOR', 'FLEET_MANAGER'),
  validateRequest(AssociationValidation.operatorDrivers),
  AssociationController.listOperatorDrivers,
);

operatorAssociationRouter.get(
  '/associations',
  authenticate,
  authorize('TVDE_OPERATOR', 'FLEET_MANAGER'),
  validateRequest(AssociationValidation.list),
  AssociationController.listOperatorAssociations,
);

operatorAssociationRouter.post(
  '/associations',
  authenticate,
  authorize('TVDE_OPERATOR', 'FLEET_MANAGER'),
  validateRequest(AssociationValidation.createInvitation),
  AssociationController.inviteDriver,
);

operatorAssociationRouter.get(
  '/associations/:id',
  authenticate,
  authorize('TVDE_OPERATOR', 'FLEET_MANAGER'),
  validateRequest(AssociationValidation.id),
  AssociationController.getOperatorAssociation,
);

operatorAssociationRouter.patch(
  '/associations/:id/confirm',
  authenticate,
  authorize('TVDE_OPERATOR', 'FLEET_MANAGER'),
  validateRequest(AssociationValidation.confirm),
  AssociationController.confirmAssociation,
);

operatorAssociationRouter.patch(
  '/associations/:id/reject',
  authenticate,
  authorize('TVDE_OPERATOR', 'FLEET_MANAGER'),
  validateRequest(AssociationValidation.operatorReject),
  AssociationController.rejectAssociation,
);

operatorAssociationRouter.patch(
  '/associations/:id/contract',
  authenticate,
  authorize('TVDE_OPERATOR', 'FLEET_MANAGER'),
  validateRequest(AssociationValidation.updateContract),
  AssociationController.updateContract,
);

operatorAssociationRouter.patch(
  '/associations/:id/suspend',
  authenticate,
  authorize('TVDE_OPERATOR', 'FLEET_MANAGER'),
  validateRequest(AssociationValidation.suspend),
  AssociationController.suspendAssociation,
);

operatorAssociationRouter.patch(
  '/associations/:id/reinstate',
  authenticate,
  authorize('TVDE_OPERATOR', 'FLEET_MANAGER'),
  validateRequest(AssociationValidation.reinstate),
  AssociationController.reinstateAssociation,
);

operatorAssociationRouter.patch(
  '/associations/:id/termination-request',
  authenticate,
  authorize('TVDE_OPERATOR', 'FLEET_MANAGER'),
  validateRequest(AssociationValidation.terminationRequest),
  AssociationController.requestOperatorTermination,
);

operatorAssociationRouter.patch(
  '/associations/:id/termination-confirm',
  authenticate,
  authorize('TVDE_OPERATOR', 'FLEET_MANAGER'),
  validateRequest(AssociationValidation.terminationConfirm),
  AssociationController.confirmOperatorTermination,
);

operatorAssociationRouter.patch(
  '/associations/:id/termination-decline',
  authenticate,
  authorize('TVDE_OPERATOR', 'FLEET_MANAGER'),
  validateRequest(AssociationValidation.terminationDecline),
  AssociationController.declineOperatorTermination,
);

// Owner-only: grant and inspect Fleet Manager permissions.
operatorAssociationRouter.get(
  '/members',
  authenticate,
  authorize('TVDE_OPERATOR'),
  AssociationController.listMembers,
);

operatorAssociationRouter.patch(
  '/members/:memberId/permissions',
  authenticate,
  authorize('TVDE_OPERATOR'),
  validateRequest(AssociationValidation.memberPermissions),
  AssociationController.updateMemberPermissions,
);

/**
 * Admin oversight, mounted at /associations.
 * Admins may list, inspect, force-suspend and force-terminate, but can never approve or confirm an
 * association on the Operator's behalf.
 */
const adminAssociationRouter: Router = Router();

adminAssociationRouter.get(
  '/',
  authenticate,
  authorize('ADMIN'),
  validateRequest(AssociationValidation.adminList),
  AssociationController.adminListAssociations,
);

adminAssociationRouter.get(
  '/:id',
  authenticate,
  authorize('ADMIN'),
  validateRequest(AssociationValidation.id),
  AssociationController.adminGetAssociation,
);

adminAssociationRouter.patch(
  '/:id/suspend',
  authenticate,
  authorize('ADMIN'),
  validateRequest(AssociationValidation.suspend),
  AssociationController.adminSuspendAssociation,
);

adminAssociationRouter.patch(
  '/:id/terminate',
  authenticate,
  authorize('ADMIN'),
  validateRequest(AssociationValidation.terminationRequest),
  AssociationController.adminTerminateAssociation,
);

export { driverAssociationRouter, operatorAssociationRouter, adminAssociationRouter };
