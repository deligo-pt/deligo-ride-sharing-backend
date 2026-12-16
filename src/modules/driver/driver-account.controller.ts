import type { Request, Response } from 'express';
import { catchAsync } from '../../utils/catchAsync';
import { sendResponse, type TMeta } from '../../utils/sendResponse';
import { driverAccountError } from './driver-account.errors';
import {
  DriverAccountService,
  type AdminDriverAction,
  type TransitionResult,
} from './driver-account.lifecycle';
import {
  DriverAccountValidation,
  type AdminStatusChangeInput,
  type HistoryQuery,
  type SelfStatusChangeInput,
} from './driver-account.validation';

/** Account standing is personal data: never cached. */
const send = <T>(res: Response, message: string, data: T, meta?: TMeta): void => {
  res.setHeader('Cache-Control', 'no-store');
  sendResponse(res, { statusCode: 200, success: true, message, meta, data });
};

const sendTransition = (res: Response, message: string, result: TransitionResult): void =>
  send(res, result.outcome === 'UNCHANGED' ? 'Nothing to change' : message, result);

const getMine = catchAsync(async (req, res) => {
  send(res, 'Driver account retrieved', await DriverAccountService.getMine(req.user!.id));
});

const deactivationPreview = catchAsync(async (req, res) => {
  send(
    res,
    'Deactivation preview retrieved',
    await DriverAccountService.deactivationPreview(req.user!.id),
  );
});

const assertIdempotencyKey = (req: Request): void => {
  if (!DriverAccountValidation.idempotencyKey.safeParse(req.header('idempotency-key')).success) {
    throw driverAccountError(
      'IDEMPOTENCY_KEY_REQUIRED',
      'Send an Idempotency-Key header of 8 to 128 characters.',
    );
  }
};

const deactivateMine = catchAsync(async (req, res) => {
  assertIdempotencyKey(req);
  const { expectedVersion } = req.body as SelfStatusChangeInput;
  sendTransition(
    res,
    'Driver account deactivated',
    await DriverAccountService.deactivateSelf(req.user!.id, req.auth!.requestId, expectedVersion),
  );
});

const reactivateMine = catchAsync(async (req, res) => {
  const { expectedVersion } = req.body as SelfStatusChangeInput;
  sendTransition(
    res,
    'Driver account reactivated',
    await DriverAccountService.reactivateSelf(req.user!.id, req.auth!.requestId, expectedVersion),
  );
});

const adminChange = (action: AdminDriverAction, message: string) =>
  catchAsync(async (req, res) => {
    sendTransition(
      res,
      message,
      await DriverAccountService.changeByAdmin(
        req.auth!,
        req.params.driverId as string,
        action,
        req.body as AdminStatusChangeInput,
      ),
    );
  });

const adminView = catchAsync(async (req, res) => {
  send(
    res,
    'Driver account retrieved',
    await DriverAccountService.adminView(req.params.driverId as string),
  );
});

const adminHistory = catchAsync(async (req, res) => {
  const { page, limit } = req.query as unknown as HistoryQuery;
  const { items, total } = await DriverAccountService.history(
    req.params.driverId as string,
    page,
    limit,
  );
  send(
    res,
    'Driver account history retrieved',
    { items },
    { page, limit, total, totalPage: Math.ceil(total / limit) || 1 },
  );
});

export const DriverAccountController = {
  getMine,
  deactivationPreview,
  deactivateMine,
  reactivateMine,
  adminSuspend: adminChange('suspend', 'Driver suspended'),
  adminReactivate: adminChange('reactivate', 'Driver reactivated'),
  adminDeactivate: adminChange('deactivate', 'Driver deactivated'),
  adminView,
  adminHistory,
};
