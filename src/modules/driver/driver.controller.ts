import { DriverService } from './driver.service';
import { EligibilityService } from './eligibility.service';
import prisma from '../../config/db';
import { TripHistoryQuery } from './driver.validation';
import { sendResponse } from '../../utils/sendResponse';
import { catchAsync } from '../../utils/catchAsync';

const getMyDashboard = catchAsync(async (req, res) => {
  const profile = await DriverService.getDriverDashboard(req.user!.id);

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Driver dashboard retrieved successfully',
    data: { profile },
  });
});

const getMyEligibility = catchAsync(async (req, res) => {
  const result = await EligibilityService.evaluateOne(prisma, req.user!.id);
  await EligibilityService.observe([result], 'MANUAL_CHECK');

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: result.eligible
      ? 'Driver is eligible for dispatch'
      : 'Driver is not eligible for dispatch',
    data: {
      status: result.status,
      eligible: result.eligible,
      qualified: result.qualified,
      isAvailable: result.isAvailable,
      reasonCodes: result.reasonCodes,
      canonicalReasons: result.canonicalReasons,
      reasons: result.reasons.map(({ code, message }) => ({ code, message })),
      // Gaps that do not block dispatch but that the Driver should resolve, e.g. a pending
      // association termination request (still operational until confirmed).
      warnings: result.warnings.map(({ code, message }) => ({ code, message })),
      // Active administrative overrides that changed this verdict.
      appliedOverrides: result.appliedOverrides.map(({ id, kind, reason, expiresAt }) => ({
        id,
        kind,
        reason,
        expiresAt,
      })),
      calculatedAt: result.calculatedAt,
    },
  });
});

const getTripHistory = catchAsync(async (req, res) => {
  const result = await DriverService.getDriverTripHistory(
    req.user!.id,
    req.query as unknown as TripHistoryQuery,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Trip history retrieved successfully',
    data: result,
  });
});

export const DriverController = {
  getMyDashboard,
  getMyEligibility,
  getTripHistory,
};
