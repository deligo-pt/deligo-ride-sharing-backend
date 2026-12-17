import type { Request } from 'express';
import type { UserRole } from '@prisma/client';
import prisma from '../../config/db';
import { catchAsync } from '../../utils/catchAsync';
import { sendResponse } from '../../utils/sendResponse';
import { adminActionContext } from '../admin/admin-actor';
import { LocationIngestionService } from './location.ingestion.service';
import { LocationTrackingService } from './location.tracking.service';
import { LocationQueryService } from './location.query.service';
import { LocationGeofenceService } from './location.geofence.service';
import { recordAdminLocationAudit, recordLocationAudit } from './location.audit';
import type {
  GeofenceCreateDto,
  GeofenceUpdateDto,
  ListHistoryQuery,
  ListLocationsQuery,
  TrackingPreferenceDto,
} from './location.validation';

const requestMeta = (req: Request): { ipAddress: string | null; userAgent: string | null } => ({
  ipAddress: req.ip ?? null,
  userAgent:
    typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'].slice(0, 500) : null,
});

const auditOperatorAccess = async (
  req: Request,
  input: { action: string; driverId: string; count?: number },
): Promise<void> => {
  await recordLocationAudit(prisma, {
    actorId: req.user?.id ?? null,
    actorRole: req.user?.role as UserRole | undefined,
    action: input.action,
    resourceType: 'DRIVER_LOCATION',
    resourceId: input.driverId,
    description: 'Privileged location access',
    metadata: {
      operatorId: req.operatorId ?? null,
      permission: req.user?.role === 'FLEET_MANAGER' ? 'DRIVER_VIEW' : 'ALL',
      ...(input.count !== undefined ? { resultCount: input.count } : {}),
    },
    ...requestMeta(req),
  });
};

const submitDriverLocation = catchAsync(async (req, res) => {
  const result = await LocationIngestionService.ingestForUserId(req.user!.id, req.body, {
    transport: 'HTTP',
    source: 'GPS',
    correlationId: req.auth?.correlationId ?? null,
  });
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Location updated successfully',
    data: { ...result, location: result },
  });
});

const getDriverCurrentLocation = catchAsync(async (req, res) => {
  const driverId = await LocationIngestionService.resolveDriverProfileIdByUserId(req.user!.id);
  const current = await LocationIngestionService.getDriverCurrentLocation(driverId);
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: current.available ? 'Current location retrieved successfully' : 'No location recorded yet',
    data: { ...current, currentLocation: current.location },
  });
});

const getDriverTrackingStatus = catchAsync(async (req, res) => {
  const driverId = await LocationIngestionService.resolveDriverProfileIdByUserId(req.user!.id);
  const status = await LocationIngestionService.getDriverTrackingStatus(driverId);
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Location tracking status retrieved successfully',
    data: { status },
  });
});

const updateDriverTrackingPreference = catchAsync(async (req, res) => {
  const body = req.body as TrackingPreferenceDto;
  const driverId = await LocationIngestionService.resolveDriverProfileIdByUserId(req.user!.id);
  const trackingEnabled = body.trackingEnabled ?? body.enabled!;
  const preference = await LocationIngestionService.updateTrackingPreference(driverId, trackingEnabled);
  const status = await LocationIngestionService.getDriverTrackingStatus(driverId);
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Location tracking preference updated successfully',
    data: { preference, status },
  });
});

const customerTracking = catchAsync(async (req, res) => {
  const snapshot = await LocationTrackingService.getCustomerTrackingSnapshot(
    req.user!.id,
    String(req.params.rideId),
  );
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Ride tracking retrieved successfully',
    data: snapshot,
  });
});

const customerTrackingStatus = catchAsync(async (req, res) => {
  const status = await LocationTrackingService.getCustomerTrackingStatus(
    req.user!.id,
    String(req.params.rideId),
  );
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Ride tracking status retrieved successfully',
    data: status,
  });
});

const operatorListLocations = catchAsync(async (req, res) => {
  const query = req.query as unknown as ListLocationsQuery;
  const result = await LocationQueryService.listOperatorDriverLocations(req.operatorId!, query);
  await auditOperatorAccess(req, {
    action: 'DRIVER_LOCATIONS_VIEWED',
    driverId: query.driverId ?? 'list',
    count: result.rows.length,
  });
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Driver locations retrieved successfully',
    meta: result.meta,
    data: { locations: result.rows },
  });
});

const operatorGetLocation = catchAsync(async (req, res) => {
  const row = await LocationQueryService.getOperatorDriverLocation(
    req.operatorId!,
    String(req.params.driverId),
  );
  await auditOperatorAccess(req, {
    action: 'DRIVER_LOCATION_VIEWED',
    driverId: String(req.params.driverId),
  });
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Driver location retrieved successfully',
    data: { location: row },
  });
});

const adminListLocations = catchAsync(async (req, res) => {
  const query = req.query as unknown as ListLocationsQuery;
  const result = await LocationQueryService.listAdminDriverLocations(query);
  await recordAdminLocationAudit(adminActionContext(req), {
    eventType: 'location.driver.viewed',
    permissionCode: 'admin:driver-location:view',
    resourceType: 'DRIVER_LOCATION',
    resourceId: query.driverId ?? 'list',
    changedFields: ['location'],
    after: { resultCount: result.rows.length },
  });
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Driver locations retrieved successfully',
    meta: result.meta,
    data: { locations: result.rows },
  });
});

const adminGetHistory = catchAsync(async (req, res) => {
  const query = req.query as unknown as ListHistoryQuery;
  const driverId = String(req.params.driverId);
  const result = await LocationQueryService.getDriverLocationHistory(driverId, query);
  await recordAdminLocationAudit(adminActionContext(req), {
    eventType: 'location.driver.history.viewed',
    permissionCode: 'admin:driver-location:history-view',
    resourceType: 'LOCATION_HISTORY',
    resourceId: driverId,
    reason: query.reason ?? 'Authorized access to Driver location history',
    after: { resultCount: result.rows.length },
  });
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Driver location history retrieved successfully',
    meta: result.meta,
    data: { driverId: result.driverId, history: result.rows },
  });
});

const adminMonitoring = catchAsync(async (req, res) => {
  const snapshot = await LocationQueryService.getMonitoringSnapshot();
  await recordAdminLocationAudit(adminActionContext(req), {
    eventType: 'location.monitoring.viewed',
    permissionCode: 'admin:location:monitoring-view',
    resourceType: 'LOCATION_MONITORING',
    resourceId: 'monitoring',
  });
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Location monitoring retrieved successfully',
    data: snapshot,
  });
});

const adminListGeofences = catchAsync(async (req, res) => {
  const query = req.query as unknown as { page?: number; limit?: number; status?: 'ACTIVE' | 'INACTIVE' };
  const result = await LocationGeofenceService.listGeofences({
    page: query.page,
    limit: query.limit,
    status: query.status,
  });
  await recordAdminLocationAudit(adminActionContext(req), {
    eventType: 'location.geofence.viewed',
    permissionCode: 'admin:geofence:view',
    resourceType: 'GEOFENCE',
    resourceId: 'list',
    after: { resultCount: result.rows.length },
  });
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Geofences retrieved successfully',
    meta: {
      page: query.page ?? 1,
      limit: query.limit ?? 50,
      total: result.total,
      totalPage: Math.ceil(result.total / (query.limit ?? 50)),
    },
    data: { geofences: result.rows },
  });
});

const adminCreateGeofence = catchAsync(async (req, res) => {
  const geofence = await LocationGeofenceService.createGeofence(req.body as GeofenceCreateDto);
  await recordAdminLocationAudit(adminActionContext(req), {
    eventType: 'location.geofence.created',
    permissionCode: 'admin:geofence:manage',
    resourceType: 'GEOFENCE',
    resourceId: geofence.id,
    reason: 'Authorized geofence configuration change',
    changedFields: Object.keys(req.body as Record<string, unknown>),
  });
  sendResponse(res, {
    statusCode: 201,
    success: true,
    message: 'Geofence created successfully',
    data: { geofence },
  });
});

const adminUpdateGeofence = catchAsync(async (req, res) => {
  const geofence = await LocationGeofenceService.updateGeofence(
    String(req.params.geofenceId),
    req.body as GeofenceUpdateDto,
  );
  await recordAdminLocationAudit(adminActionContext(req), {
    eventType: 'location.geofence.updated',
    permissionCode: 'admin:geofence:manage',
    resourceType: 'GEOFENCE',
    resourceId: geofence.id,
    reason: 'Authorized geofence configuration change',
    changedFields: Object.keys(req.body as Record<string, unknown>),
  });
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Geofence updated successfully',
    data: { geofence },
  });
});

export const LocationController = {
  submitDriverLocation,
  getDriverCurrentLocation,
  getDriverTrackingStatus,
  updateDriverTrackingPreference,
  customerTracking,
  customerTrackingStatus,
  operatorListLocations,
  operatorGetLocation,
  adminListLocations,
  adminGetHistory,
  adminMonitoring,
  adminListGeofences,
  adminCreateGeofence,
  adminUpdateGeofence,
};
