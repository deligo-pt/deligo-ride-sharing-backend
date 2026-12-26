import { adminActionContext } from '../admin/admin-actor';
import type { Request, Response } from 'express';
import { RideService } from './ride.service';
import { RecurringService } from './recurring.service';
import {
  AdminCancelRideInput,
  TerminateRideInput,
  CancelRideDto,
  CompleteRideDto,
  DriverLocationDto,
  EstimateFareDto,
  ListRidesQuery,
  RecurringProfileDto,
  RequestRideDto,
  SearchRideDto,
  UpdateLocationDto,
  UpdateRideStatusDto,
} from './ride.validation';
import { RideTerminationService } from './ride.termination.service';
import { sendResponse } from '../../utils/sendResponse';
import { catchAsync } from '../../utils/catchAsync';

const listRides = catchAsync(async (req, res) => {
  const { rides, meta } = await RideService.listRides(
    { id: req.user!.id, role: req.user!.role, operatorId: req.operatorId },
    req.query as unknown as ListRidesQuery,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Rides retrieved successfully',
    meta,
    data: { rides },
  });
});

const getRide = catchAsync(async (req, res) => {
  const ride = await RideService.getRide(
    { id: req.user!.id, role: req.user!.role, operatorId: req.operatorId },
    String(req.params.id),
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Ride retrieved successfully',
    data: { ride },
  });
});

const getRideByRideId = catchAsync(async (req, res) => {
  const ride = await RideService.getRide(
    { id: req.user!.id, role: req.user!.role, operatorId: req.operatorId },
    String(req.params.rideId),
  );
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Ride retrieved successfully',
    data: { ride },
  });
});

const getRideHistoryByRideId = catchAsync(async (req, res) => {
  const history = await RideService.getRideHistory(String(req.params.rideId));
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Ride history retrieved successfully',
    data: { history },
  });
});

const adminReassignRide = catchAsync(async (req, res) => {
  const result = await RideService.reassignRideByAdmin(
    String(req.params.rideId),
    req.body as { driverId: string; reason: string },
    adminActionContext(req),
  );
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Ride reassigned successfully',
    data: { ride: result.ride, reassigned: result.reassigned },
  });
});

const adminRideMetrics = catchAsync(async (_req, res) => {
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Ride metrics retrieved successfully',
    data: await RideService.getRideMetrics(),
  });
});

const updateLocation = catchAsync(async (req, res) => {
  await RideService.updateDriverLocation(req.user!.id, req.body as UpdateLocationDto);

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Location updated successfully',
    data: { message: 'Location updated successfully.' },
  });
});

const searchRide = catchAsync(async (req, res) => {
  const drivers = await RideService.findNearbyDrivers(req.body as SearchRideDto);

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Nearby drivers retrieved successfully',
    data: drivers,
  });
});

const estimateFare = catchAsync(async (req, res) => {
  const estimates = await RideService.estimateFare(req.user!.id, req.body as EstimateFareDto);

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Fare estimates retrieved successfully',
    data: estimates,
  });
});

const idempotencyKeyFrom = (req: Request): string | undefined => {
  const header = req.headers['idempotency-key'];
  const value = Array.isArray(header) ? header[0] : header;
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
};

/** False only when a promotion covered the whole fare. */
const isPaymentRequired = (ride: { estimatedFare: unknown; promoDiscount?: unknown }): boolean =>
  !(Number(ride.estimatedFare) === 0 && Number(ride.promoDiscount) > 0);

const requestRide = catchAsync(async (req, res) => {
  const result = await RideService.requestRide(req.user!.id, req.body as RequestRideDto, {
    idempotencyKey: idempotencyKeyFrom(req),
  });

  if (result.replayed) res.setHeader('Idempotent-Replay', 'true');

  if (result.scheduled) {
    sendResponse(res, {
      statusCode: 201,
      success: true,
      message: 'Ride scheduled successfully',
      data: {
        ride: result.ride,
        scheduled: true,
        message: `Ride scheduled for ${result.ride.scheduledAt?.toISOString()}. Driver search will begin 30 minutes before pickup.`,
        dispatchedDriverIds: [],
        paymentRequired: isPaymentRequired(result.ride),
      },
    });
    return;
  }

  sendResponse(res, {
    statusCode: 201,
    success: true,
    message: 'Ride requested successfully',
    data: {
      ride: result.ride,
      scheduled: false,
      dispatchedDriverIds: result.dispatchedDriverIds,
      paymentRequired: isPaymentRequired(result.ride),
    },
  });
});

const driverCurrentRide = catchAsync(async (req, res) => {
  const ride = await RideService.getCurrentDriverRide(req.user!.id);
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: ride ? 'Current ride retrieved successfully' : 'No current ride',
    data: { ride },
  });
});

const driverRideHistory = catchAsync(async (req, res) => {
  const { rides, meta } = await RideService.listRides(
    { id: req.user!.id, role: req.user!.role, operatorId: req.operatorId },
    req.query as unknown as ListRidesQuery,
  );
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Driver ride history retrieved successfully',
    meta,
    data: { rides },
  });
});

const driverArriving = catchAsync(async (req, res) => {
  const ride = await RideService.driverArriving(
    req.user!.id,
    String(req.params.rideId),
    req.body as DriverLocationDto,
  );
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Driver is on the way to the pickup location',
    data: { ride },
  });
});

const driverArrived = catchAsync(async (req, res) => {
  const ride = await RideService.driverArrived(
    req.user!.id,
    String(req.params.rideId),
    req.body as DriverLocationDto,
  );
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Driver arrival confirmed',
    data: { ride },
  });
});

const driverStart = catchAsync(async (req, res) => {
  const { ride } = await RideService.driverStartRide(
    req.user!.id,
    String(req.params.rideId),
    req.body as DriverLocationDto,
  );
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Ride started successfully',
    data: { ride },
  });
});

const driverComplete = catchAsync(async (req, res) => {
  const result = await RideService.driverCompleteRide(
    req.user!.id,
    String(req.params.rideId),
    req.body as CompleteRideDto,
  );
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: result.alreadyCompleted
      ? 'Ride was already completed'
      : 'Ride completed successfully',
    data: {
      ride: result.ride,
      fareBreakdown: result.fareBreakdown,
      alreadyCompleted: result.alreadyCompleted,
    },
  });
});

/** 202 when the cancellation policy needs an administrator first: the ride is unchanged until then. */
const sendCancellation = (
  res: Response,
  { ride, pendingApproval }: { ride: unknown; pendingApproval: boolean },
): void =>
  sendResponse(res, {
    statusCode: pendingApproval ? 202 : 200,
    success: true,
    message: pendingApproval
      ? 'Cancellation request received and waiting for review'
      : 'Ride cancelled successfully',
    data: { ride, pendingApproval },
  });

const adminCancelRideByRideId = catchAsync(async (req, res) => {
  const result = await RideService.cancelRideByAdmin(
    String(req.params.rideId),
    req.body as AdminCancelRideInput,
    { id: req.user!.id, role: req.user!.role },
    { ipAddress: req.ip, userAgent: req.headers['user-agent'] },
  );
  sendCancellation(res, result);
});

/** ADR-015: only asks. A second administrator approves at /admin/approvals. */
const adminTerminateRide = catchAsync(async (req, res) => {
  const auth = req.auth!;
  const { approvalId, status, expiresAt, payloadHash } = await RideTerminationService.request(
    {
      userId: auth.userId,
      sessionId: auth.sessionId,
      requestId: auth.requestId,
      stepUp: auth.stepUp
        ? { scope: auth.stepUp.scope, verifiedAt: auth.stepUp.verifiedAt }
        : null,
    },
    String(req.params.rideId),
    req.body as TerminateRideInput,
    req.get('idempotency-key') ?? null,
  );
  sendResponse(res, {
    statusCode: 202,
    success: true,
    message: 'The termination is awaiting a second approval',
    data: { approvalId, status, expiresAt, payloadHash },
  });
});

const driverCancelRide = catchAsync(async (req, res) => {
  const result = await RideService.cancelRide(
    req.user!.id,
    String(req.params.rideId),
    req.body as CancelRideDto,
    { ipAddress: req.ip, userAgent: req.headers['user-agent'] },
  );
  sendCancellation(res, result);
});

const rideTracking = catchAsync(async (req, res) => {
  const tracking = await RideService.getRideTracking(req.user!.id, String(req.params.id));
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Ride tracking retrieved successfully',
    data: tracking,
  });
});

const rideStatusHistory = catchAsync(async (req, res) => {
  const history = await RideService.getRideHistory(String(req.params.id));
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Ride history retrieved successfully',
    data: { history },
  });
});

const acceptRide = catchAsync(async (req, res) => {
  const ride = await RideService.acceptRide(req.user!.id, String(req.params.id));

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Ride accepted successfully',
    data: { ride },
  });
});

const updateRideStatus = catchAsync(async (req, res) => {
  const result = await RideService.updateRideStatus(
    req.user!.id,
    String(req.params.id),
    req.body as UpdateRideStatusDto,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Ride status updated successfully',
    data: result,
  });
});

const cancelRide = catchAsync(async (req, res) => {
  const result = await RideService.cancelRide(
    req.user!.id,
    String(req.params.id),
    req.body as CancelRideDto,
    { ipAddress: req.ip, userAgent: req.headers['user-agent'] },
  );

  sendCancellation(res, result);
});

const shareRide = catchAsync(async (req, res) => {
  const result = await RideService.shareRide(req.user!.id, String(req.params.id));

  sendResponse(res, {
    statusCode: 201,
    success: true,
    message: 'Ride shared successfully',
    data: result,
  });
});

const createRecurringProfile = catchAsync(async (req, res) => {
  const profile = await RecurringService.createRecurringProfile(
    req.user!.id,
    req.body as RecurringProfileDto,
  );

  sendResponse(res, {
    statusCode: 201,
    success: true,
    message: 'Recurring ride profile created successfully',
    data: { profile },
  });
});

const getMyRecurringProfiles = catchAsync(async (req, res) => {
  const profiles = await RecurringService.getMyRecurringProfiles(req.user!.id);

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Recurring ride profiles retrieved successfully',
    data: { profiles, total: profiles.length },
  });
});

const deactivateRecurringProfile = catchAsync(async (req, res) => {
  const profile = await RecurringService.deactivateRecurringProfile(
    req.user!.id,
    String(req.params.id),
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Recurring ride profile deactivated successfully',
    data: { profile },
  });
});

const triggerRecurringEvaluate = catchAsync(async (_req, res) => {
  const result = await RecurringService.evaluateRecurringProfiles();

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Recurring rides evaluated successfully',
    data: result,
  });
});

const adminCancelRide = catchAsync(async (req, res) => {
  const result = await RideService.cancelRideByAdmin(
    String(req.params.id),
    req.body as AdminCancelRideInput,
    { id: req.user!.id, role: req.user!.role },
    { ipAddress: req.ip, userAgent: req.headers['user-agent'] },
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Ride cancelled successfully',
    data: result,
  });
});

export const RideController = {
  adminCancelRide,
  listRides,
  getRide,
  getRideByRideId,
  getRideHistoryByRideId,
  adminReassignRide,
  adminRideMetrics,
  adminCancelRideByRideId,
  adminTerminateRide,
  driverCancelRide,
  rideTracking,
  updateLocation,
  searchRide,
  estimateFare,
  requestRide,
  createRide: requestRide,
  driverCurrentRide,
  driverRideHistory,
  driverArriving,
  driverArrived,
  driverStart,
  driverComplete,
  rideStatusHistory,
  acceptRide,
  updateRideStatus,
  cancelRide,
  shareRide,
  createRecurringProfile,
  getMyRecurringProfiles,
  deactivateRecurringProfile,
  triggerRecurringEvaluate,
};
