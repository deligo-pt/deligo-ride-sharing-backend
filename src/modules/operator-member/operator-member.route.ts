import { Router } from 'express';
import { authenticate, authorize } from '../../middlewares/auth';
import { adminRoute } from '../../middlewares/protect';
import { authRateLimiter } from '../../middlewares/rateLimiter';
import { requireJsonBody } from '../../middlewares/requireJsonBody';
import { validateRequest } from '../../middlewares/validateRequest';
import { OperatorMemberController } from './operator-member.controller';
import { OperatorMemberValidation } from './operator-member.validation';

/** The Operator owner's side, mounted at /operator. Listing and permissions live in association. */
const operatorMemberRouter: Router = Router();
const owner = [authenticate, authorize('TVDE_OPERATOR')];

operatorMemberRouter.post(
  '/members/invitations',
  ...owner,
  validateRequest(OperatorMemberValidation.invite),
  OperatorMemberController.invite,
);
operatorMemberRouter.post(
  '/members/:memberId/resend-invitation',
  ...owner,
  validateRequest(OperatorMemberValidation.member),
  OperatorMemberController.resend,
);
operatorMemberRouter.patch(
  '/members/:memberId/suspend',
  ...owner,
  validateRequest(OperatorMemberValidation.withReason),
  OperatorMemberController.suspend,
);
operatorMemberRouter.patch(
  '/members/:memberId/reactivate',
  ...owner,
  validateRequest(OperatorMemberValidation.member),
  OperatorMemberController.reactivate,
);
operatorMemberRouter.patch(
  '/members/:memberId/deactivate',
  ...owner,
  validateRequest(OperatorMemberValidation.withOptionalReason),
  OperatorMemberController.deactivate,
);
operatorMemberRouter.patch(
  '/members/:memberId/remove',
  ...owner,
  validateRequest(OperatorMemberValidation.withOptionalReason),
  OperatorMemberController.remove,
);

/**
 * The Fleet Manager's own side, mounted at /fleet-manager/memberships. Deliberately without
 * `requireOperatorScope`: this is how a manager of several Operators learns the ids to name.
 */
const fleetManagerMembershipRouter: Router = Router();

fleetManagerMembershipRouter.get(
  '/',
  authenticate,
  authorize('FLEET_MANAGER'),
  OperatorMemberController.listOwnMemberships,
);

/** Public: the invitation token is the credential. Mounted at /fleet-manager-invitations. */
const fleetManagerInvitationRouter: Router = Router();

fleetManagerInvitationRouter.post(
  '/accept',
  requireJsonBody,
  authRateLimiter,
  validateRequest(OperatorMemberValidation.accept),
  OperatorMemberController.accept,
);
fleetManagerInvitationRouter.post(
  '/reject',
  requireJsonBody,
  authRateLimiter,
  validateRequest(OperatorMemberValidation.reject),
  OperatorMemberController.reject,
);

/** Mounted at /admin/fleet-managers. */
const adminFleetManagerRouter: Router = Router();

adminFleetManagerRouter.get(
  '/',
  ...adminRoute('admin:fleet-manager:view'),
  validateRequest(OperatorMemberValidation.adminList),
  OperatorMemberController.adminList,
);
adminFleetManagerRouter.patch(
  '/:memberId/suspend',
  ...adminRoute('admin:fleet-manager:suspend'),
  validateRequest(OperatorMemberValidation.withReason),
  OperatorMemberController.adminSuspend,
);
adminFleetManagerRouter.patch(
  '/:memberId/reactivate',
  ...adminRoute('admin:fleet-manager:reactivate'),
  validateRequest(OperatorMemberValidation.withOptionalReason),
  OperatorMemberController.adminReactivate,
);

export {
  operatorMemberRouter,
  fleetManagerMembershipRouter,
  fleetManagerInvitationRouter,
  adminFleetManagerRouter,
};
