import { z } from 'zod';
import { VehicleType } from '@prisma/client';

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
  address: z.string().trim().min(1).max(500).optional(),
  lat: latField('stop.lat'),
  lng: lngField('stop.lng'),
});

const LocationSchema = z.object({
  address: z.string().trim().min(1).max(500).optional(),
  lat: latField('lat'),
  lng: lngField('lng'),
});

export const EstimateFareQuoteSchema = z
  .object({
    pickup: LocationSchema.optional(),
    destination: LocationSchema.optional(),
    pickupLat: latField('pickupLat').optional(),
    pickupLng: lngField('pickupLng').optional(),
    pickupAddress: z.string().trim().min(1).max(500).optional(),
    dropoffLat: latField('dropoffLat').optional(),
    dropoffLng: lngField('dropoffLng').optional(),
    dropoffAddress: z.string().trim().min(1).max(500).optional(),
    vehicleType: z
      .nativeEnum(VehicleType, {
        error: `vehicleType must be one of: ${Object.values(VehicleType).join(', ')}`,
      })
      .optional(),
    serviceType: z.string().trim().min(1).max(60).optional(),
    serviceAreaId: z.string().uuid('serviceAreaId must be a valid UUID').optional(),
    promoCode: z
      .string()
      .trim()
      .max(60)
      .transform((value) => value.toUpperCase() || undefined)
      .optional(),
    stops: z.array(StopSchema).max(5, 'A maximum of 5 intermediate stops is allowed').optional(),
  })
  .superRefine((value, ctx) => {
    const pickup = value.pickup ?? {
      lat: value.pickupLat,
      lng: value.pickupLng,
    };
    const destination = value.destination ?? {
      lat: value.dropoffLat,
      lng: value.dropoffLng,
    };
    if (pickup.lat === undefined || pickup.lng === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['pickup'],
        message: 'pickup is required: send pickup { lat, lng } or pickupLat and pickupLng',
      });
    }
    if (destination.lat === undefined || destination.lng === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['destination'],
        message:
          'destination is required: send destination { lat, lng } or dropoffLat and dropoffLng',
      });
    }
  })
  .transform((value) => {
    const pickup = value.pickup ?? {
      lat: value.pickupLat!,
      lng: value.pickupLng!,
      address: value.pickupAddress,
    };
    const destination = value.destination ?? {
      lat: value.dropoffLat!,
      lng: value.dropoffLng!,
      address: value.dropoffAddress,
    };
    return {
      pickupLat: pickup.lat,
      pickupLng: pickup.lng,
      pickupAddress: pickup.address ?? value.pickupAddress,
      dropoffLat: destination.lat,
      dropoffLng: destination.lng,
      dropoffAddress: destination.address ?? value.dropoffAddress,
      vehicleType: value.vehicleType,
      serviceType: value.serviceType,
      serviceAreaId: value.serviceAreaId,
      promoCode: value.promoCode,
      stops: value.stops,
    };
  });

export const QuoteIdParamSchema = z.object({
  quoteId: z.string().uuid('quoteId must be a valid UUID'),
});

export type EstimateFareQuoteDto = z.infer<typeof EstimateFareQuoteSchema>;
