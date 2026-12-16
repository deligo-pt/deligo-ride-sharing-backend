import { Router } from 'express';
import { z } from 'zod';
import { authenticate, authorize } from '../../middlewares/auth';
import { requireAdminPermissionBy } from '../../middlewares/adminPermission';
import { adminRoute } from '../../middlewares/protect';
import { validateRequest } from '../../middlewares/validateRequest';
import { catchAsync } from '../../utils/catchAsync';
import { sendResponse } from '../../utils/sendResponse';
import { approvalDecisionLimiter, decisions } from '../approvals/approval.http';
import { ApprovalBodies } from '../approvals/approval.validation';
import {
  isSettingKey,
  SettingChangeService,
  SETTING_UPDATE_CODE,
  SETTING_UPDATE_SENSITIVE_CODE,
} from './setting.change.service';
import { settingDefinition } from './setting.definitions';

/**
 * Administration of settings (Global Settings spec 7.2), mounted at /admin/settings. The
 * `/changes/:changeId/*` routes are facades over the one approval engine (ADR-006).
 */
const router: Router = Router();

const UPDATE_CODES = [SETTING_UPDATE_CODE, SETTING_UPDATE_SENSITIVE_CODE];

const ChangeBody = z.object({
  value: z.unknown(),
  expectedVersion: z.number().int().min(0),
  reason: z.string().trim().min(3).max(500),
});
const ByKey = z.object({ key: z.string().min(3).max(200) });
const ByChange = z.object({ changeId: z.string().uuid('changeId must be a valid UUID') });

router.get(
  '/',
  ...adminRoute('admin:setting:view'),
  catchAsync(async (_req, res) => {
    sendResponse(res, {
      statusCode: 200,
      success: true,
      message: 'Settings retrieved successfully',
      data: await SettingChangeService.list(),
    });
  }),
);

router.put(
  '/:key',
  authenticate,
  authorize('ADMIN', 'SUPER_ADMIN'),
  // A governed key needs the sensitive code, any other the plain one.
  requireAdminPermissionBy(UPDATE_CODES, (req) => {
    const key = String(req.params.key);
    if (!isSettingKey(key)) return Promise.resolve(null);
    return Promise.resolve(
      settingDefinition(key).requiresApproval ? SETTING_UPDATE_SENSITIVE_CODE : SETTING_UPDATE_CODE,
    );
  }),
  validateRequest({ params: ByKey, body: ChangeBody }),
  catchAsync(async (req, res) => {
    const auth = req.auth!;
    const result = await SettingChangeService.change(
      {
        userId: auth.userId,
        role: req.user!.role as 'ADMIN' | 'SUPER_ADMIN',
        sessionId: auth.sessionId,
        requestId: auth.requestId,
        stepUp: auth.stepUp
          ? { scope: auth.stepUp.scope, verifiedAt: auth.stepUp.verifiedAt }
          : null,
      },
      String(req.params.key),
      req.body as z.infer<typeof ChangeBody> & { value: unknown },
      req.get('idempotency-key') ?? null,
    );
    sendResponse(res, {
      statusCode: result.applied ? 200 : 202,
      success: true,
      message: result.applied ? 'Setting updated' : 'The change is awaiting a second approval',
      data: result,
    });
  }),
);

const checker = [...adminRoute('admin:setting:approve'), approvalDecisionLimiter] as const;

router.post(
  '/changes/:changeId/approve',
  ...checker,
  validateRequest({ params: ByChange, body: ApprovalBodies.approve }),
  catchAsync(async (req, res) => {
    const approvalId = await SettingChangeService.approvalIdOf(String(req.params.changeId));
    sendResponse(res, {
      statusCode: 200,
      success: true,
      message: 'Setting change approved',
      data: await decisions.approve(req, approvalId),
    });
  }),
);

router.post(
  '/changes/:changeId/reject',
  ...checker,
  validateRequest({ params: ByChange, body: ApprovalBodies.reject }),
  catchAsync(async (req, res) => {
    await decisions.reject(
      req,
      await SettingChangeService.approvalIdOf(String(req.params.changeId)),
    );
    sendResponse(res, { statusCode: 200, success: true, message: 'Setting change rejected' });
  }),
);

router.post(
  '/changes/:changeId/cancel',
  ...adminRoute(UPDATE_CODES, { mode: 'ANY' }),
  validateRequest({ params: ByChange, body: ApprovalBodies.cancel }),
  catchAsync(async (req, res) => {
    const approvalId = await SettingChangeService.approvalIdOf(String(req.params.changeId));
    sendResponse(res, {
      statusCode: 200,
      success: true,
      message: 'Setting change closed',
      data: { status: await decisions.cancel(req, approvalId) },
    });
  }),
);

export const adminSettingRouter = router;
