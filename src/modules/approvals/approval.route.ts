import { Router, type Request } from 'express';
import type { UserRole } from '@prisma/client';
import prisma from '../../config/db';
import { authenticate, authorize } from '../../middlewares/auth';
import { requireAdminPermissionBy } from '../../middlewares/adminPermission';
import { adminRoute } from '../../middlewares/protect';
import { validateRequest } from '../../middlewares/validateRequest';
import { catchAsync } from '../../utils/catchAsync';
import { sendResponse } from '../../utils/sendResponse';
import './approval.executors';
import { approvalDecisionLimiter, decisions } from './approval.http';
import { ApprovalQueries } from './approval.queries';
import { ApprovalValidation, type ApprovalListQuery } from './approval.validation';

/**
 * Maker-checker (Admin spec 9.5), mounted at /admin/approvals. Requests are created only by the
 * action that is gated, so that there is no generic POST here.
 */
const router: Router = Router();

/** The checker's code depends on the request; SUPER_ADMIN-only rules use `admin:permission:manage`. */
const CHECKER_CODES = [
  'admin:setting:approve',
  'admin:ride:terminate-approve',
  'admin:permission:manage',
  'admin:pricing-config:approve',
  'admin:refund:approve',
  'admin:financial-adjustment:approve',
  'admin:earning:release',
  'admin:payout:approve',
  'admin:payout:override',
  'admin:settlement:approve',
  'admin:operator-hold:release',
  'admin:operator-agreement:approve',
];
const checkerGuard = [
  authenticate,
  authorize('ADMIN', 'SUPER_ADMIN'),
  approvalDecisionLimiter,
  requireAdminPermissionBy(CHECKER_CODES, async (req) => {
    const request = await prisma.makerCheckerRequest.findUnique({
      where: { id: String(req.params.approvalId) },
      select: { checkerRule: true },
    });
    if (!request) return null;
    return request.checkerRule === 'SUPER_ADMIN' ? 'admin:permission:manage' : request.checkerRule;
  }),
];

const viewer = (req: Request) => ({ userId: req.user!.id, role: req.user!.role as UserRole });

router.get(
  '/',
  ...adminRoute('admin:approval:view'),
  validateRequest(ApprovalValidation.list),
  catchAsync(async (req, res) => {
    const result = await ApprovalQueries.list(
      viewer(req),
      req.query as unknown as ApprovalListQuery,
    );
    sendResponse(res, {
      statusCode: 200,
      success: true,
      message: 'Approval requests retrieved successfully',
      ...result,
    });
  }),
);

router.get(
  '/policies',
  ...adminRoute('admin:approval:view'),
  catchAsync(async (_req, res) => {
    sendResponse(res, {
      statusCode: 200,
      success: true,
      message: 'Approval policies retrieved successfully',
      data: await ApprovalQueries.policies(),
    });
  }),
);

router.get(
  '/:approvalId',
  ...adminRoute('admin:approval:view'),
  validateRequest(ApprovalValidation.byId),
  catchAsync(async (req, res) => {
    sendResponse(res, {
      statusCode: 200,
      success: true,
      message: 'Approval request retrieved successfully',
      data: await ApprovalQueries.get(viewer(req), String(req.params.approvalId)),
    });
  }),
);

router.post(
  '/:approvalId/approve',
  ...checkerGuard,
  validateRequest(ApprovalValidation.approve),
  catchAsync(async (req, res) => {
    sendResponse(res, {
      statusCode: 200,
      success: true,
      message: 'Request approved',
      data: await decisions.approve(req, String(req.params.approvalId)),
    });
  }),
);

router.post(
  '/:approvalId/reject',
  ...checkerGuard,
  validateRequest(ApprovalValidation.reject),
  catchAsync(async (req, res) => {
    await decisions.reject(req, String(req.params.approvalId));
    sendResponse(res, { statusCode: 200, success: true, message: 'Request rejected' });
  }),
);

router.post(
  '/:approvalId/cancel',
  ...adminRoute(
    [
      'admin:approval:view',
      'admin:setting:update-sensitive',
      'admin:ride:terminate',
      'admin:permission:manage',
      'admin:pricing-config:approve',
      'admin:refund:initiate',
      'admin:financial-adjustment:create',
      'admin:earning:release',
      'admin:payout:approve',
      'admin:payout:override',
      'admin:settlement:approve',
      'admin:operator-hold:release',
      'admin:operator-agreement:manage',
    ],
    { mode: 'ANY' },
  ),
  validateRequest(ApprovalValidation.cancel),
  catchAsync(async (req, res) => {
    sendResponse(res, {
      statusCode: 200,
      success: true,
      message: 'Request closed',
      data: { status: await decisions.cancel(req, String(req.params.approvalId)) },
    });
  }),
);

export const approvalRouter = router;
