import type { Request } from 'express';
import { catchAsync } from '../../utils/catchAsync';
import { sendResponse } from '../../utils/sendResponse';
import { DriverInvitationService } from './driver-invitation.service';
import type {
  AcceptDriverInvitationInput,
  DriverInvitationListQuery,
  InviteDriverInput,
} from './driver-invitation.validation';

const actorOf = (req: Request) => ({
  id: req.user!.id,
  role: req.user!.role,
  operatorId: req.operatorId,
});

export const DriverInvitationController = {
  invite: catchAsync(async (req, res) => {
    const result = await DriverInvitationService.invite(
      actorOf(req),
      req.body as InviteDriverInput,
    );
    sendResponse(res, {
      statusCode: 201,
      success: true,
      message: 'Driver invited',
      data: result,
    });
  }),
  list: catchAsync(async (req, res) => {
    const result = await DriverInvitationService.list(
      actorOf(req),
      req.query as unknown as DriverInvitationListQuery,
    );
    sendResponse(res, {
      statusCode: 200,
      success: true,
      message: 'Driver invitations retrieved successfully',
      data: result.items,
      meta: result.meta,
    });
  }),
  resend: catchAsync(async (req, res) => {
    const result = await DriverInvitationService.resend(
      actorOf(req),
      req.params.invitationId as string,
    );
    sendResponse(res, {
      statusCode: 200,
      success: true,
      message: 'Invitation sent again',
      data: result,
    });
  }),
  revoke: catchAsync(async (req, res) => {
    const result = await DriverInvitationService.revoke(
      actorOf(req),
      req.params.invitationId as string,
    );
    sendResponse(res, {
      statusCode: 200,
      success: true,
      message: 'Invitation revoked',
      data: result,
    });
  }),
  accept: catchAsync(async (req, res) => {
    const result = await DriverInvitationService.accept(req.body as AcceptDriverInvitationInput);
    sendResponse(res, {
      statusCode: 200,
      success: true,
      message: 'Invitation accepted. You can now sign in and complete your registration.',
      data: result,
    });
  }),
};
