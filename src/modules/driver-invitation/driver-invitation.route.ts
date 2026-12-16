import { Router } from 'express';
import { authenticate, authorize } from '../../middlewares/auth';
import { scopeFleetManager } from '../../middlewares/operatorScope';
import { authRateLimiter } from '../../middlewares/rateLimiter';
import { requireJsonBody } from '../../middlewares/requireJsonBody';
import { validateRequest } from '../../middlewares/validateRequest';
import { DriverInvitationController } from './driver-invitation.controller';
import { DriverInvitationValidation } from './driver-invitation.validation';

/** Mounted at /operator. The Operator comes from the membership, never from the request. */
const operatorDriverInvitationRouter: Router = Router();
const inviter = [authenticate, authorize('TVDE_OPERATOR', 'FLEET_MANAGER'), scopeFleetManager];

operatorDriverInvitationRouter.post(
  '/driver-invitations',
  ...inviter,
  validateRequest(DriverInvitationValidation.invite),
  DriverInvitationController.invite,
);
operatorDriverInvitationRouter.get(
  '/driver-invitations',
  ...inviter,
  validateRequest(DriverInvitationValidation.list),
  DriverInvitationController.list,
);
operatorDriverInvitationRouter.post(
  '/driver-invitations/:invitationId/resend',
  ...inviter,
  validateRequest(DriverInvitationValidation.invitation),
  DriverInvitationController.resend,
);
operatorDriverInvitationRouter.patch(
  '/driver-invitations/:invitationId/revoke',
  ...inviter,
  validateRequest(DriverInvitationValidation.invitation),
  DriverInvitationController.revoke,
);

/** Public: the invitation token is the credential. Mounted at /driver-invitations. */
const driverInvitationRouter: Router = Router();

driverInvitationRouter.post(
  '/accept',
  requireJsonBody,
  authRateLimiter,
  validateRequest(DriverInvitationValidation.accept),
  DriverInvitationController.accept,
);

export { operatorDriverInvitationRouter, driverInvitationRouter };
