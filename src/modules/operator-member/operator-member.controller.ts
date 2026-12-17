import type { Request, Response } from 'express';
import { catchAsync } from '../../utils/catchAsync';
import { sendResponse } from '../../utils/sendResponse';
import { adminActionContext } from '../admin/admin-actor';
import { OperatorMemberService } from './operator-member.service';
import type {
  AcceptMemberInvitationInput,
  AdminMemberListQuery,
  InviteMemberInput,
} from './operator-member.validation';

const actorOf = (req: Request) => ({ id: req.user!.id, role: req.user!.role });
const reasonOf = (req: Request) => (req.body as { reason?: string } | undefined)?.reason;
const memberIdOf = (req: Request) => req.params.memberId as string;

const ok = (res: Response, message: string, data: unknown, statusCode = 200): void => {
  sendResponse(res, { statusCode, success: true, message, data });
};

const ownerChange = (action: 'suspend' | 'reactivate' | 'deactivate' | 'remove') =>
  catchAsync(async (req, res) => {
    const member = await OperatorMemberService.ownerChange(
      actorOf(req),
      memberIdOf(req),
      action,
      reasonOf(req),
    );
    ok(res, 'Fleet Manager membership updated', member);
  });

export const OperatorMemberController = {
  invite: catchAsync(async (req, res) => {
    const result = await OperatorMemberService.invite(actorOf(req), req.body as InviteMemberInput);
    ok(res, 'Fleet Manager invited', result, 201);
  }),
  resend: catchAsync(async (req, res) => {
    const result = await OperatorMemberService.resendInvitation(actorOf(req), memberIdOf(req));
    ok(res, 'Invitation sent again', result);
  }),
  suspend: ownerChange('suspend'),
  reactivate: ownerChange('reactivate'),
  deactivate: ownerChange('deactivate'),
  remove: ownerChange('remove'),
  accept: catchAsync(async (req, res) => {
    const result = await OperatorMemberService.accept(req.body as AcceptMemberInvitationInput);
    ok(res, 'Invitation accepted. You can now sign in.', result);
  }),
  reject: catchAsync(async (req, res) => {
    const result = await OperatorMemberService.reject((req.body as { token: string }).token);
    ok(res, 'Invitation rejected', result);
  }),
  listOwnMemberships: catchAsync(async (req, res) => {
    const result = await OperatorMemberService.listOwnMemberships(req.user!.id);
    ok(res, 'Operator memberships retrieved successfully', result);
  }),
  adminList: catchAsync(async (req, res) => {
    const result = await OperatorMemberService.adminList(
      req.query as unknown as AdminMemberListQuery,
    );
    sendResponse(res, {
      statusCode: 200,
      success: true,
      message: 'Fleet Managers retrieved successfully',
      data: result.items,
      meta: result.meta,
    });
  }),
  adminSuspend: catchAsync(async (req, res) => {
    const member = await OperatorMemberService.adminSuspend(
      adminActionContext(req),
      memberIdOf(req),
      reasonOf(req)!,
    );
    ok(res, 'Fleet Manager suspended', member);
  }),
  adminReactivate: catchAsync(async (req, res) => {
    const member = await OperatorMemberService.adminReactivate(
      adminActionContext(req),
      memberIdOf(req),
      reasonOf(req),
    );
    ok(res, 'Fleet Manager reactivated', member);
  }),
};
