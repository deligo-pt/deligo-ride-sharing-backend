import type { Request } from 'express';
import { EligibilityManagementService } from './eligibility.service';
import { EligibilityAccess } from './eligibility.access';
import type {
  EligibilityAuditQuery,
  EligibilityComplianceInput,
  EligibilityHistoryQuery,
  EligibilityListQuery,
  EligibilityOverrideInput,
  EligibilityRecheckInput,
  RevokeEligibilityOverrideInput,
} from './eligibility.validation';
import { sendResponse } from '../../utils/sendResponse';
import { catchAsync } from '../../utils/catchAsync';

const actorFromRequest = (req: Request) => ({
  id: req.user!.id,
  role: req.user!.role,
  operatorId: req.operatorId,
  sessionId: req.user!.sessionId,
  requestId: req.auth?.requestId || null,
  correlationId: req.auth?.correlationId || undefined,
});

// ---------------------------------------------------------------------------------------------
// Admin
// ---------------------------------------------------------------------------------------------

const adminList = catchAsync(async (req, res) => {
  const result = await EligibilityManagementService.list(
    req.query as unknown as EligibilityListQuery,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Driver eligibility retrieved successfully',
    meta: result.meta,
    data: { drivers: result.items, total: result.meta.total },
  });
});

const adminGet = catchAsync(async (req, res) => {
  const result = await EligibilityManagementService.get(req.params.driverProfileId as string);

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Driver eligibility retrieved successfully',
    data: result,
  });
});

const adminHistory = catchAsync(async (req, res) => {
  const result = await EligibilityManagementService.getHistory(
    req.params.driverProfileId as string,
    req.query as unknown as EligibilityHistoryQuery,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Driver eligibility history retrieved successfully',
    meta: result.meta,
    data: {
      driverProfileId: result.driverProfileId,
      driverUserId: result.driverUserId,
      history: result.items,
      total: result.meta.total,
    },
  });
});

const adminAudit = catchAsync(async (req, res) => {
  const result = await EligibilityManagementService.getAudit(
    req.params.driverProfileId as string,
    req.query as unknown as EligibilityAuditQuery,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Driver eligibility audit trail retrieved successfully',
    meta: result.meta,
    data: {
      driverProfileId: result.driverProfileId,
      driverUserId: result.driverUserId,
      audit: result.items,
      total: result.meta.total,
    },
  });
});

const adminRecheck = catchAsync(async (req, res) => {
  const result = await EligibilityManagementService.recheck(
    actorFromRequest(req),
    req.params.driverProfileId as string,
    req.body as EligibilityRecheckInput,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Driver eligibility rechecked successfully',
    data: result,
  });
});

const adminVerifyCompliance = catchAsync(async (req, res) => {
  const result = await EligibilityManagementService.verifyCompliance(
    actorFromRequest(req),
    req.params.driverProfileId as string,
    req.body as EligibilityComplianceInput,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Driver compliance verification recorded successfully',
    data: result,
  });
});

const adminCreateOverride = catchAsync(async (req, res) => {
  const result = await EligibilityManagementService.createOverride(
    actorFromRequest(req),
    req.params.driverProfileId as string,
    req.body as EligibilityOverrideInput,
  );

  sendResponse(res, {
    statusCode: 201,
    success: true,
    message: 'Driver eligibility override created successfully',
    data: result,
  });
});

const adminRevokeOverride = catchAsync(async (req, res) => {
  const result = await EligibilityManagementService.revokeOverride(
    actorFromRequest(req),
    req.params.driverProfileId as string,
    req.params.overrideId as string,
    req.body as RevokeEligibilityOverrideInput,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Driver eligibility override revoked successfully',
    data: result,
  });
});

// ---------------------------------------------------------------------------------------------
// Operator / Fleet Manager (DRIVER_VIEW)
// ---------------------------------------------------------------------------------------------

const operatorList = catchAsync(async (req, res) => {
  const context = await EligibilityAccess.getOperatorContext(actorFromRequest(req));
  const result = await EligibilityManagementService.list(
    req.query as unknown as EligibilityListQuery,
    context.operatorId,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Driver eligibility retrieved successfully',
    meta: result.meta,
    data: { drivers: result.items, total: result.meta.total },
  });
});

const operatorGet = catchAsync(async (req, res) => {
  const context = await EligibilityAccess.getOperatorContext(actorFromRequest(req));
  const result = await EligibilityManagementService.get(
    req.params.driverProfileId as string,
    context.operatorId,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Driver eligibility retrieved successfully',
    data: result,
  });
});

const operatorHistory = catchAsync(async (req, res) => {
  const context = await EligibilityAccess.getOperatorContext(actorFromRequest(req));
  const result = await EligibilityManagementService.getHistory(
    req.params.driverProfileId as string,
    req.query as unknown as EligibilityHistoryQuery,
    context.operatorId,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Driver eligibility history retrieved successfully',
    meta: result.meta,
    data: {
      driverProfileId: result.driverProfileId,
      driverUserId: result.driverUserId,
      history: result.items,
      total: result.meta.total,
    },
  });
});

const operatorAudit = catchAsync(async (req, res) => {
  const context = await EligibilityAccess.getOperatorContext(actorFromRequest(req));
  const result = await EligibilityManagementService.getAudit(
    req.params.driverProfileId as string,
    req.query as unknown as EligibilityAuditQuery,
    context.operatorId,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Driver eligibility audit trail retrieved successfully',
    meta: result.meta,
    data: {
      driverProfileId: result.driverProfileId,
      driverUserId: result.driverUserId,
      audit: result.items,
      total: result.meta.total,
    },
  });
});

const operatorRecheck = catchAsync(async (req, res) => {
  const context = await EligibilityAccess.getOperatorContext(actorFromRequest(req));
  const result = await EligibilityManagementService.recheck(
    actorFromRequest(req),
    req.params.driverProfileId as string,
    req.body as EligibilityRecheckInput,
    context.operatorId,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Driver eligibility rechecked successfully',
    data: result,
  });
});

// ---------------------------------------------------------------------------------------------
// Driver self
// ---------------------------------------------------------------------------------------------

const driverHistory = catchAsync(async (req, res) => {
  const result = await EligibilityManagementService.getDriverHistory(
    req.user!.id,
    req.query as unknown as EligibilityHistoryQuery,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Your eligibility history retrieved successfully',
    meta: result.meta,
    data: {
      driverProfileId: result.driverProfileId,
      history: result.items,
      total: result.meta.total,
    },
  });
});

export const EligibilityController = {
  adminList,
  adminGet,
  adminHistory,
  adminAudit,
  adminRecheck,
  adminVerifyCompliance,
  adminCreateOverride,
  adminRevokeOverride,
  operatorList,
  operatorGet,
  operatorHistory,
  operatorAudit,
  operatorRecheck,
  driverHistory,
};
