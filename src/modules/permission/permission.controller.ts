import type { Request, Response } from 'express';
import prisma from '../../config/db';
import { catchAsync } from '../../utils/catchAsync';
import { NotFoundError } from '../../utils/errors';
import { sendResponse } from '../../utils/sendResponse';
import { ADMIN_PERMISSION_CATALOGUE } from '../admin/admin-permission-catalogue';
import { PermissionService } from './permission.service';
import type { SetAdminPermissionsDto } from './permission.validation';

const catalogue = (_req: Request, res: Response): void => {
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Permission catalogue retrieved successfully',
    data: ADMIN_PERMISSION_CATALOGUE.map((entry) => ({
      code: entry.code,
      area: entry.area,
      description: entry.purpose,
      tier: entry.tier,
      superAdminOnly: entry.superAdminOnly,
      stepUp: entry.stepUp,
    })),
  });
};

const listForUser = catchAsync(async (req, res) => {
  const userId = req.params.userId as string;
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true } });
  if (!user) throw new NotFoundError('User');
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Permissions retrieved successfully',
    data: { userId, permissionCodes: await PermissionService.listAdminPermissionCodes(userId) },
  });
});

const replaceForUser = catchAsync(async (req, res) => {
  const { permissionCodes, reason } = req.body as SetAdminPermissionsDto;
  const auth = req.auth!;
  const result = await PermissionService.setAdminPermissions({
    userId: req.params.userId as string,
    permissionCodes,
    reason,
    actorUserId: auth.userId,
    sessionId: auth.sessionId,
    requestId: auth.requestId,
    idempotencyKey: req.get('idempotency-key') ?? null,
    stepUp: auth.stepUp
      ? { scope: auth.stepUp.scope, verifiedAt: auth.stepUp.verifiedAt }
      : null,
  });
  if (result.pendingApproval) {
    const { approvalId, status, expiresAt, payloadHash } = result.pendingApproval;
    sendResponse(res, {
      statusCode: 202,
      success: true,
      message: 'The change is awaiting approval by a second SUPER_ADMIN',
      data: { approvalId, status, expiresAt, payloadHash },
    });
    return;
  }
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Permissions updated successfully',
    data: {
      userId: req.params.userId as string,
      changed: result.changed,
      granted: result.granted,
      revoked: result.revoked,
      permissionCodes: result.permissionCodes,
    },
  });
});

export const PermissionController = { catalogue, listForUser, replaceForUser };
