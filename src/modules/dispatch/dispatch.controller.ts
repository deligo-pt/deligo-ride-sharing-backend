import { adminActionContext } from '../admin/admin-actor';
import { catchAsync } from '../../utils/catchAsync';
import { sendResponse } from '../../utils/sendResponse';
import { correlationIdFrom } from '../ride/ride.observability';
import {
  getDispatchRideAttemptsAdmin,
  getDispatchSessionAdmin,
  listDispatchSessionsAdmin,
  retryDispatchForRideAdmin,
  stopDispatchForRideAdmin,
} from './dispatch.admin.service';
import {
  getDriverDispatchStatus,
  updateDriverDispatchAvailability,
} from './dispatch.availability.service';
import {
  acceptDispatchOffer,
  listOwnActiveDispatchOffers,
  rejectDispatchOffer,
} from './dispatch.offer.service';
import { advanceDispatchForRide } from './dispatch.orchestrator.service';
import { logDispatch } from './dispatch.observability';
import type {
  AdminDispatchRideActionDto,
  ListDispatchSessionsQuery,
  RejectDispatchOfferDto,
  UpdateDispatchAvailabilityDto,
} from './dispatch.validation';
import { buildPaginationMeta } from '../../types/api.types';

const listDriverOffers = catchAsync(async (req, res) => {
  const offers = await listOwnActiveDispatchOffers(req.user!.id);
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Active dispatch offers retrieved successfully',
    data: { offers },
  });
});

const acceptOffer = catchAsync(async (req, res) => {
  const correlationId = correlationIdFrom(req);
  const result = await acceptDispatchOffer({
    driverUserId: req.user!.id,
    offerId: String(req.params.offerId),
    correlationId,
  });
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: result.alreadyAccepted
      ? 'Dispatch offer already accepted'
      : 'Dispatch offer accepted successfully',
    data: { ride: result.ride, offer: result.offer, alreadyAccepted: result.alreadyAccepted },
  });
});

const rejectOffer = catchAsync(async (req, res) => {
  const correlationId = correlationIdFrom(req);
  const body = req.body as RejectDispatchOfferDto;
  const result = await rejectDispatchOffer({
    driverUserId: req.user!.id,
    offerId: String(req.params.offerId),
    rejectionReason: body.rejectionReason ?? null,
    correlationId,
  });
  if (!result.alreadyRejected) {
    await advanceDispatchForRide(result.rideId, { correlationId }).catch((err: unknown) => {
      logDispatch('warn', {
        operation: 'reject_offer:advance',
        rideId: result.rideId,
        offerId: String(req.params.offerId),
        correlationId,
        metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
      });
    });
  }
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: result.alreadyRejected
      ? 'Dispatch offer already rejected'
      : 'Dispatch offer rejected successfully',
    data: { offer: result.offer, alreadyRejected: result.alreadyRejected },
  });
});

const getDriverStatus = catchAsync(async (req, res) => {
  const status = await getDriverDispatchStatus(req.user!.id);
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Dispatch status retrieved successfully',
    data: { status },
  });
});

const updateAvailability = catchAsync(async (req, res) => {
  const body = req.body as UpdateDispatchAvailabilityDto;
  const status = await updateDriverDispatchAvailability({
    driverUserId: req.user!.id,
    isAvailable: body.isAvailable,
    correlationId: correlationIdFrom(req),
  });
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Dispatch availability updated successfully',
    data: { status },
  });
});

const listAdminSessions = catchAsync(async (req, res) => {
  const query = req.query as unknown as ListDispatchSessionsQuery;
  const result = await listDispatchSessionsAdmin(query);
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Dispatch sessions retrieved successfully',
    meta: buildPaginationMeta(result.total, query.page, query.limit),
    data: { sessions: result.sessions },
  });
});

const getAdminSession = catchAsync(async (req, res) => {
  const session = await getDispatchSessionAdmin(String(req.params.sessionId));
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Dispatch session retrieved successfully',
    data: { session },
  });
});

const getAdminRideAttempts = catchAsync(async (req, res) => {
  const result = await getDispatchRideAttemptsAdmin(String(req.params.rideId));
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Dispatch attempts retrieved successfully',
    data: result,
  });
});

const retryAdminRideDispatch = catchAsync(async (req, res) => {
  const body = req.body as AdminDispatchRideActionDto;
  const session = await retryDispatchForRideAdmin({
    rideId: String(req.params.rideId),
    actor: adminActionContext(req),
    reason: body.reason,
    correlationId: correlationIdFrom(req),
  });
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Dispatch retry authorized successfully',
    data: { session },
  });
});

const cancelAdminRideDispatch = catchAsync(async (req, res) => {
  const body = req.body as AdminDispatchRideActionDto;
  const session = await stopDispatchForRideAdmin({
    rideId: String(req.params.rideId),
    actor: adminActionContext(req),
    reason: body.reason,
    correlationId: correlationIdFrom(req),
  });
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Dispatch stopped successfully',
    data: { session },
  });
});

export const DriverDispatchController = {
  listDriverOffers,
  acceptOffer,
  rejectOffer,
  getDriverStatus,
  updateAvailability,
};

export const AdminDispatchController = {
  listAdminSessions,
  getAdminSession,
  getAdminRideAttempts,
  retryAdminRideDispatch,
  cancelAdminRideDispatch,
};
