import { z } from 'zod';
import { PaymentMethodKind, RideStatus, VehicleClass, VehicleType } from '@prisma/client';
import { MAX_PASSENGERS, VEHICLE_PASSENGER_CAPACITY } from './ride.constant';

const latField = (name: string) =>
  z
    .number({ error: `${name} must be a number` })
    .min(-90, `${name} must be >= -90`)
    .max(90, `${name} must be <= 90`);

const lngField = (name: string) =>
  z
    .number({ error: `${name} must be a number` })
    .min(-180, `${name} must be >= -180`)
    .max(180, `${name} must be <= 180`);

const StopSchema = z.object({
  address: z.string({ error: 'address is required' }).min(1, 'address cannot be empty'),
  lat: latField('stop.lat'),
  lng: lngField('stop.lng'),
});
export type StopDto = z.infer<typeof StopSchema>;

const UpdateLocationSchema = z.object({
  lat: latField('lat'),
  lng: lngField('lng'),
});
export type UpdateLocationDto = z.infer<typeof UpdateLocationSchema>;

const SearchRideSchema = z.object({
  pickupLat: latField('pickupLat'),
  pickupLng: lngField('pickupLng'),
});
export type SearchRideDto = z.infer<typeof SearchRideSchema>;

const EstimateFareSchema = z.object({
  pickupLat: latField('pickupLat'),
  pickupLng: lngField('pickupLng'),
  dropoffLat: latField('dropoffLat'),
  dropoffLng: lngField('dropoffLng'),
  vehicleType: z
    .nativeEnum(VehicleType, {
      error: `vehicleType must be one of: ${Object.values(VehicleType).join(', ')}`,
    })
    .optional(),
  promoCode: z.string().optional(),
  stops: z.array(StopSchema).max(5, 'A maximum of 5 intermediate stops is allowed').optional(),
});
export type EstimateFareDto = z.infer<typeof EstimateFareSchema>;

const rideCoordinate = (name: string) => z.number({ error: `${name} must be a number` });

const RideLocationSchema = z.object({
  address: z.string({ error: 'address is required' }).min(1, 'address cannot be empty'),
  // Range validation is done in the service so the standardized INVALID_PICKUP_LOCATION /
  // INVALID_DESTINATION codes are returned instead of a generic 422.
  lat: rideCoordinate('lat'),
  lng: rideCoordinate('lng'),
  placeReference: z.string().max(200).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});
const CATEGORY_DEFAULT_VEHICLE: Record<VehicleClass, VehicleType> = {
  ECONOMY: 'Hatchback',
  COMFORT: 'Sedan',
  PREMIUM: 'SUV',
};

const scheduledField = (name: string) =>
  z
    .string()
    .datetime({ message: `${name} must be a valid ISO 8601 datetime string` })
    .refine((v) => new Date(v).getTime() > Date.now() + 31 * 60 * 1000, {
      message: `${name} must be at least 30 minutes in the future`,
    })
    .transform((v) => new Date(v))
    .optional();

/**
 * Part 13 Ride request. Accepts the flat pre-Part-13 shape and the nested
 * `pickup`/`destination` shape; the output is always the canonical flat DTO the services use.
 */
/**
 * Canonical Ride request DTO. The optional fields are omitted by older callers that only send the
 * core flat body, so the interface (not the inferred transform shape) is the public type.
 */
export interface CreateRideDto {
  pickupAddress: string;
  pickupLat: number;
  pickupLng: number;
  pickupPlaceReference?: string;
  pickupMetadata?: Record<string, unknown>;
  dropoffAddress: string;
  dropoffLat: number;
  dropoffLng: number;
  dropoffPlaceReference?: string;
  dropoffMetadata?: Record<string, unknown>;
  vehicleType: VehicleType;
  vehicleCategory?: VehicleClass;
  rideType?: string;
  passengerCount: number;
  customerInstructions?: string;
  paymentMethod?: PaymentMethodKind;
  paymentMethodReference?: string;
  estimatedFare?: number;
  quoteId?: string;
  promoCode?: string;
  stops?: StopDto[];
  scheduledPickupAt?: Date;
  serviceArea?: string;
  idempotencyKey?: string;
}

const CreateRideSchema = z
  .object({
    pickup: RideLocationSchema.optional(),
    destination: RideLocationSchema.optional(),

    pickupAddress: z.string().min(1, 'pickupAddress cannot be empty').optional(),
    pickupLat: rideCoordinate('pickupLat').optional(),
    pickupLng: rideCoordinate('pickupLng').optional(),
    pickupPlaceReference: z.string().max(200).optional(),
    dropoffAddress: z.string().min(1, 'dropoffAddress cannot be empty').optional(),
    dropoffLat: rideCoordinate('dropoffLat').optional(),
    dropoffLng: rideCoordinate('dropoffLng').optional(),
    dropoffPlaceReference: z.string().max(200).optional(),

    vehicleType: z
      .nativeEnum(VehicleType, {
        error: `vehicleType must be one of: ${Object.values(VehicleType).join(', ')}`,
      })
      .optional(),
    vehicleCategory: z
      .nativeEnum(VehicleClass, {
        error: `vehicleCategory must be one of: ${Object.values(VehicleClass).join(', ')}`,
      })
      .optional(),
    rideType: z.string().trim().min(1).max(50).optional(),

    passengerCount: z.coerce
      .number({ error: 'passengerCount must be a number' })
      .int('passengerCount must be an integer')
      .min(1, 'passengerCount must be at least 1')
      .max(MAX_PASSENGERS, `passengerCount cannot exceed ${MAX_PASSENGERS}`)
      .default(1),
    customerInstructions: z.string().max(1000).optional(),

    paymentMethod: z.nativeEnum(PaymentMethodKind).optional(),
    paymentMethodReference: z.string().trim().min(1).max(200).optional(),
    // Zero is valid: a flat promo can cover the whole fare.
    estimatedFare: z
      .number({ error: 'estimatedFare must be a number' })
      .nonnegative('estimatedFare cannot be negative')
      .optional(),
    quoteId: z.string().uuid('quoteId must be a valid UUID').optional(),
    promoCode: z
      .string()
      .trim()
      .transform((v) => v.toUpperCase() || undefined)
      .optional(),
    stops: z.array(StopSchema).max(5, 'A maximum of 5 intermediate stops is allowed').optional(),

    scheduledPickupAt: scheduledField('scheduledPickupAt'),
    // Pre-Part-13 name, still accepted.
    scheduledAt: scheduledField('scheduledAt'),

    serviceArea: z.string().trim().min(1).max(120).optional(),
    idempotencyKey: z.string().trim().min(8).max(128).optional(),
  })
  .superRefine((value, ctx) => {
    const pickup = value.pickup ?? {
      address: value.pickupAddress,
      lat: value.pickupLat,
      lng: value.pickupLng,
    };
    const destination = value.destination ?? {
      address: value.dropoffAddress,
      lat: value.dropoffLat,
      lng: value.dropoffLng,
    };

    if (!pickup.address || pickup.lat === undefined || pickup.lng === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['pickup'],
        message:
          'pickup is required: send { address, lat, lng } or pickupAddress, pickupLat and pickupLng',
      });
    }
    if (!destination.address || destination.lat === undefined || destination.lng === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['destination'],
        message:
          'destination is required: send { address, lat, lng } or dropoffAddress, dropoffLat and dropoffLng',
      });
    }
    if (!value.vehicleType && !value.vehicleCategory) {
      ctx.addIssue({
        code: 'custom',
        path: ['vehicleType'],
        message: 'vehicleType or vehicleCategory is required',
      });
    }
    if (value.scheduledPickupAt && value.scheduledAt) {
      ctx.addIssue({
        code: 'custom',
        path: ['scheduledPickupAt'],
        message: 'Send scheduledPickupAt or scheduledAt, not both',
      });
    }
  })
  .transform((value): CreateRideDto => {
    const pickup = value.pickup ?? {
      address: value.pickupAddress!,
      lat: value.pickupLat!,
      lng: value.pickupLng!,
      placeReference: value.pickupPlaceReference,
    };
    const destination = value.destination ?? {
      address: value.dropoffAddress!,
      lat: value.dropoffLat!,
      lng: value.dropoffLng!,
      placeReference: value.dropoffPlaceReference,
    };

    const vehicleType =
      value.vehicleType ?? CATEGORY_DEFAULT_VEHICLE[value.vehicleCategory ?? 'ECONOMY'];

    return {
      pickupAddress: pickup.address,
      pickupLat: pickup.lat,
      pickupLng: pickup.lng,
      pickupPlaceReference: pickup.placeReference,
      pickupMetadata: pickup.metadata,
      dropoffAddress: destination.address,
      dropoffLat: destination.lat,
      dropoffLng: destination.lng,
      dropoffPlaceReference: destination.placeReference,
      dropoffMetadata: destination.metadata,
      vehicleType,
      vehicleCategory: value.vehicleCategory,
      rideType: value.rideType ?? 'STANDARD',
      passengerCount: value.passengerCount,
      customerInstructions: value.customerInstructions,
      paymentMethod: value.paymentMethod,
      paymentMethodReference: value.paymentMethodReference,
      estimatedFare: value.estimatedFare,
      quoteId: value.quoteId,
      promoCode: value.promoCode,
      stops: value.stops,
      scheduledPickupAt: value.scheduledPickupAt ?? value.scheduledAt,
      serviceArea: value.serviceArea,
      idempotencyKey: value.idempotencyKey,
    };
  })
  .superRefine((value, ctx) => {
    const capacity = VEHICLE_PASSENGER_CAPACITY[value.vehicleType];
    if (capacity !== undefined && value.passengerCount > capacity) {
      ctx.addIssue({
        code: 'custom',
        path: ['passengerCount'],
        message: `passengerCount for ${value.vehicleType} cannot exceed ${capacity}`,
      });
    }
  });

/** Backward-compatible name used by the pre-Part-13 route and service. */
const RequestRideSchema = CreateRideSchema;
export type RequestRideDto = CreateRideDto;

const UpdateRideStatusSchema = z.object({
  status: z.enum(['DRIVER_ARRIVED', 'IN_PROGRESS', 'COMPLETED'], {
    error: 'status must be one of: DRIVER_ARRIVED, IN_PROGRESS, COMPLETED',
  }),
  finalDistanceKm: z.number({ error: 'finalDistanceKm must be a number' }).positive().optional(),
  finalDurationMinutes: z
    .number({ error: 'finalDurationMinutes must be a number' })
    .int()
    .positive()
    .optional(),
  actualDistanceKm: z.number({ error: 'actualDistanceKm must be a number' }).positive().optional(),
  actualDurationMinutes: z
    .number({ error: 'actualDurationMinutes must be a number' })
    .positive()
    .optional(),
  tolls: z.number({ error: 'tolls must be a number' }).min(0).optional(),
  waitingTimeMinutes: z.number({ error: 'waitingTimeMinutes must be a number' }).min(0).optional(),
});
export type UpdateRideStatusDto = z.infer<typeof UpdateRideStatusSchema>;

const cancellationReasonCode = z
  .string()
  .regex(/^[A-Z][A-Z0-9_]{1,63}$/, 'reasonCode must be one of the available cancellation reasons');

const reasonGiven: [
  (body: { reason?: string; reasonCode?: string }) => boolean,
  { message: string; path: string[] },
] = [
  (body) => body.reason !== undefined || body.reasonCode !== undefined,
  { message: 'reason is required', path: ['reason'] },
];

const CancelRideSchema = z
  .object({
    /** A code from the public setting `cancellation.reasons.customer` or `.driver`. */
    reasonCode: cancellationReasonCode.optional(),
    reason: z.string().trim().min(1, 'reason cannot be empty').max(500).optional(),
    note: z.string().max(1000).optional(),
  })
  .refine(...reasonGiven);
export type CancelRideDto = z.infer<typeof CancelRideSchema>;

const RecurringProfileSchema = z.object({
  vehicleType: z.enum(
    ['Hatchback', 'Micro', 'Sedan', 'SUV', 'Motorcycle', 'PickupTruck'] as const,
    {
      error: 'vehicleType must be a valid VehicleType',
    },
  ),

  pickupAddress: z.string().min(1, 'pickupAddress is required'),
  pickupLat: z.number().min(-90).max(90),
  pickupLng: z.number().min(-180).max(180),

  dropoffAddress: z.string().min(1, 'dropoffAddress is required'),
  dropoffLat: z.number().min(-90).max(90),
  dropoffLng: z.number().min(-180).max(180),

  daysOfWeek: z.array(z.int().min(1).max(7)).min(1, 'At least one day of week is required').max(7),

  timeOfDay: z.string().regex(/^\d{2}:\d{2}$/, 'timeOfDay must be in HH:MM format'),

  startDate: z
    .string()
    .datetime({ message: 'startDate must be a valid ISO 8601 datetime' })
    .transform((v) => new Date(v)),

  endDate: z
    .string()
    .datetime({ message: 'endDate must be a valid ISO 8601 datetime' })
    .transform((v) => new Date(v)),
});

export type RecurringProfileDto = z.infer<typeof RecurringProfileSchema>;

const ListRidesQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z.nativeEnum(RideStatus).optional(),
  userId: z.string().min(1).optional(),
  rideReference: z.string().trim().min(1).max(50).optional(),
  customerId: z.string().uuid().optional(),
  driverId: z.string().uuid().optional(),
  operatorId: z.string().uuid().optional(),
  fromDate: z.string().datetime().optional(),
  toDate: z.string().datetime().optional(),
  search: z.string().trim().min(1).max(100).optional(),
});
export type ListRidesQuery = z.infer<typeof ListRidesQuerySchema>;

const RideIdParamSchema = z.object({
  id: z.string().uuid('id must be a valid UUID'),
});

const DriverRideIdParamSchema = z.object({
  rideId: z.string().uuid('rideId must be a valid UUID'),
});

const DriverLocationBodySchema = z
  .object({
    lat: latField('lat').optional(),
    lng: lngField('lng').optional(),
  })
  .refine((value) => (value.lat === undefined) === (value.lng === undefined), {
    message: 'lat and lng must be sent together',
  })
  .optional()
  .default({});

const CompleteRideBodySchema = z.object({
  finalDistanceKm: z.number({ error: 'finalDistanceKm must be a number' }).positive().optional(),
  finalDurationMinutes: z
    .number({ error: 'finalDurationMinutes must be a number' })
    .int()
    .positive()
    .optional(),
  actualDistanceKm: z.number({ error: 'actualDistanceKm must be a number' }).positive().optional(),
  actualDurationMinutes: z
    .number({ error: 'actualDurationMinutes must be a number' })
    .int()
    .positive()
    .optional(),
  tolls: z.number({ error: 'tolls must be a number' }).min(0).optional(),
  waitingTimeMinutes: z.number({ error: 'waitingTimeMinutes must be a number' }).min(0).optional(),
  endLocation: DriverLocationBodySchema,
});
export type CompleteRideDto = z.infer<typeof CompleteRideBodySchema>;
export type DriverLocationDto = z.infer<typeof DriverLocationBodySchema>;

const AdminCancelRideSchema = z
  .object({
    /** A code from the setting `cancellation.reasons.admin`. */
    reasonCode: cancellationReasonCode.optional(),
    reason: z.string().trim().min(5).max(500).optional(),
    note: z.string().max(1000).optional(),
    cancellationFeeReference: z.string().max(200).optional(),
  })
  .refine(...reasonGiven);
export type AdminCancelRideInput = z.infer<typeof AdminCancelRideSchema>;

const TerminateRideSchema = z
  .object({
    outcome: z.enum(['CANCELLED', 'COMPLETED']),
    reason: z.string().trim().min(5).max(500),
    finalDistanceKm: z.number().positive().optional(),
    finalDurationMinutes: z.number().positive().optional(),
  })
  .strict();
export type TerminateRideInput = z.infer<typeof TerminateRideSchema>;

const AdminReassignRideSchema = z.object({
  driverId: z.string().uuid('driverId must be a valid DriverProfile id'),
  reason: z.string().trim().min(5, 'reason must be at least 5 characters').max(500),
});
export type AdminReassignRideInput = z.infer<typeof AdminReassignRideSchema>;

const AdminRideIdParamSchema = z.object({
  rideId: z.string().uuid('rideId must be a valid UUID'),
});

export const RideValidation = {
  adminCancelRide: { params: RideIdParamSchema, body: AdminCancelRideSchema },
  listRides: { query: ListRidesQuerySchema },
  getRide: { params: RideIdParamSchema },
  updateLocation: { body: UpdateLocationSchema },
  searchRide: { body: SearchRideSchema },
  estimateFare: { body: EstimateFareSchema },
  createRide: { body: CreateRideSchema },
  requestRide: { body: RequestRideSchema },
  updateRideStatus: { body: UpdateRideStatusSchema },
  driverRideAction: { params: DriverRideIdParamSchema, body: DriverLocationBodySchema },
  completeRide: { params: DriverRideIdParamSchema, body: CompleteRideBodySchema },
  adminRide: { params: AdminRideIdParamSchema },
  adminCancelRideByRideId: {
    params: AdminRideIdParamSchema,
    body: AdminCancelRideSchema,
  },
  adminReassignRide: { params: AdminRideIdParamSchema, body: AdminReassignRideSchema },
  terminateRide: { params: AdminRideIdParamSchema, body: TerminateRideSchema },
  cancelRide: { body: CancelRideSchema },
  createRecurringProfile: { body: RecurringProfileSchema },
};
