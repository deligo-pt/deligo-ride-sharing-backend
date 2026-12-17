import { z } from 'zod';

const uuid = (field: string): z.ZodString =>
  z.string().uuid(`${field} must be a valid UUID`);

export const latitudeSchema = z
  .number({ error: 'latitude must be a number' })
  .finite('latitude must be finite')
  .min(-90, 'latitude must be >= -90')
  .max(90, 'latitude must be <= 90');

export const longitudeSchema = z
  .number({ error: 'longitude must be a number' })
  .finite('longitude must be finite')
  .min(-180, 'longitude must be >= -180')
  .max(180, 'longitude must be <= 180');

/** Part 15 §5.1 GPS payload. */
export const LocationUpdateSchema = z.object({
  latitude: latitudeSchema,
  longitude: longitudeSchema,
  accuracy: z
    .number({ error: 'accuracy is required and must be a number' })
    .finite('accuracy must be finite')
    .positive('accuracy must be greater than 0'),
  altitude: z.number().finite().optional(),
  heading: z
    .number()
    .finite()
    .min(0, 'heading must be >= 0')
    .max(360, 'heading must be <= 360')
    .optional(),
  speed: z.number().finite().min(0, 'speed must be >= 0').optional(),
  timestamp: z
    .string({ error: 'timestamp is required' })
    .datetime({ offset: true, message: 'timestamp must be a valid ISO 8601 datetime' }),
  sequence: z.number().int().min(0).optional(),
  deviceId: z.string().trim().min(1).max(120).optional(),
  sessionId: z.string().trim().min(1).max(120).optional(),
});
export type LocationUpdateDto = z.infer<typeof LocationUpdateSchema>;

/** Legacy Part 13 endpoint/socket payload `{ lat, lng }` adapted into the same ingestion pipeline. */
export const LegacyLocationUpdateSchema = z.object({
  lat: latitudeSchema.optional(),
  lng: longitudeSchema.optional(),
  latitude: latitudeSchema.optional(),
  longitude: longitudeSchema.optional(),
  accuracy: z.number().finite().positive().optional(),
  altitude: z.number().finite().optional(),
  heading: z.number().finite().min(0).max(360).optional(),
  speed: z.number().finite().min(0).optional(),
  timestamp: z.string().datetime({ offset: true }).optional(),
  sequence: z.number().int().min(0).optional(),
  deviceId: z.string().trim().min(1).max(120).optional(),
  sessionId: z.string().trim().min(1).max(120).optional(),
});
export type LegacyLocationUpdateDto = z.infer<typeof LegacyLocationUpdateSchema>;

export const TrackingPreferenceSchema = z
  .object({
    trackingEnabled: z.boolean().optional(),
    enabled: z.boolean().optional(),
  })
  .refine((value) => value.trackingEnabled !== undefined || value.enabled !== undefined, {
    message: 'trackingEnabled is required',
  });
export type TrackingPreferenceDto = z.infer<typeof TrackingPreferenceSchema>;

export const RideTrackingIdParamSchema = z.object({ rideId: uuid('rideId') });
export const TripIdParamSchema = z.object({ id: uuid('id') });
export const DriverIdParamSchema = z.object({ driverId: uuid('driverId') });
export const GeofenceIdParamSchema = z.object({ geofenceId: uuid('geofenceId') });

const booleanQuery = z.preprocess((value) => {
  if (value === undefined) return undefined;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true' || normalized === '1') return true;
    if (normalized === 'false' || normalized === '0') return false;
  }
  return value;
}, z.boolean().optional());

export const ListLocationsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  online: booleanQuery,
  stale: booleanQuery,
  driverId: uuid('driverId').optional(),
  operatorId: uuid('operatorId').optional(),
});
export type ListLocationsQuery = z.infer<typeof ListLocationsQuerySchema>;

export const ListHistoryQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  rideId: uuid('rideId').optional(),
  fromDate: z.string().datetime().optional(),
  toDate: z.string().datetime().optional(),
  reason: z.string().trim().min(3).max(500).optional(),
});
export type ListHistoryQuery = z.infer<typeof ListHistoryQuerySchema>;

export const GeofenceCreateSchema = z.object({
  name: z.string().trim().min(1).max(120),
  centerLatitude: latitudeSchema,
  centerLongitude: longitudeSchema,
  radiusMeters: z.number().finite().positive().max(100_000),
  type: z
    .enum(['PICKUP', 'DESTINATION', 'SERVICE_AREA', 'RESTRICTED_ZONE', 'OPERATIONAL_AREA', 'OTHER'])
    .optional(),
  status: z.enum(['ACTIVE', 'INACTIVE']).optional(),
  serviceArea: z.string().trim().min(1).max(120).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});
export type GeofenceCreateDto = z.infer<typeof GeofenceCreateSchema>;

export const GeofenceUpdateSchema = GeofenceCreateSchema.partial().refine(
  (value) => Object.keys(value).length > 0,
  { message: 'At least one geofence field is required' },
);
export type GeofenceUpdateDto = z.infer<typeof GeofenceUpdateSchema>;

export const GeofenceListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  status: z.enum(['ACTIVE', 'INACTIVE']).optional(),
});

export const LocationValidation = {
  updateLocation: { body: LocationUpdateSchema },
  legacyUpdateLocation: { body: LegacyLocationUpdateSchema },
  trackingPreference: { body: TrackingPreferenceSchema },
  rideTracking: { params: RideTrackingIdParamSchema },
  driverLocation: { params: DriverIdParamSchema },
  listLocations: { query: ListLocationsQuerySchema },
  listHistory: { params: DriverIdParamSchema, query: ListHistoryQuerySchema },
  geofenceId: { params: GeofenceIdParamSchema },
  createGeofence: { body: GeofenceCreateSchema },
  updateGeofence: { params: GeofenceIdParamSchema, body: GeofenceUpdateSchema },
  listGeofences: { query: GeofenceListQuerySchema },
};

export { RideTrackingIdParamSchema as RideTrackingIdParams };
export const TripRideIdParams = TripIdParamSchema;
