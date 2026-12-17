import type { Request } from 'express';
import { adminActionContext } from '../admin/admin-actor';
import { sendResponse } from '../../utils/sendResponse';
import { catchAsync } from '../../utils/catchAsync';
import { PricingAdjustmentService } from './pricing.adjustment.service';
import type {
  CreateFareAdjustmentInput,
  ListFareAdjustmentsQuery,
} from './pricing.adjustment.validation';

const idempotencyKeyFrom = (req: Request): string | undefined => {
  const raw = req.headers['idempotency-key'];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
};

const createAdjustment = catchAsync(async (req, res) => {
  const result = await PricingAdjustmentService.createAdjustment(
    adminActionContext(req),
    String(req.params.rideId),
    req.body as CreateFareAdjustmentInput,
    idempotencyKeyFrom(req),
  );
  sendResponse(res, {
    statusCode: result.replayed ? 200 : 201,
    success: true,
    message: result.replayed ? 'Fare adjustment replayed' : 'Fare adjustment recorded successfully',
    data: { adjustment: result },
  });
});

const listAdjustments = catchAsync(async (req, res) => {
  const result = await PricingAdjustmentService.listAdjustmentsForRide(
    String(req.params.rideId),
    req.query as unknown as ListFareAdjustmentsQuery,
  );
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Fare adjustments retrieved successfully',
    meta: result.meta,
    data: { adjustments: result.adjustments },
  });
});

const getAdjustment = catchAsync(async (req, res) => {
  const adjustment = await PricingAdjustmentService.getAdjustment(
    String(req.params.rideId),
    String(req.params.adjustmentId),
  );
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Fare adjustment retrieved successfully',
    data: { adjustment },
  });
});

export const PricingAdjustmentController = {
  createAdjustment,
  listAdjustments,
  getAdjustment,
};
