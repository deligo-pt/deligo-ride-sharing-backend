import { z } from 'zod';
import { VehicleType } from '@prisma/client';

const moneyAmount = (label: string) =>
  z
    .number({ error: `${label} must be a number` })
    .finite(`${label} must be finite`)
    .min(0, `${label} cannot be negative`);

const optionalDate = z
  .string()
  .datetime({ message: 'must be a valid ISO 8601 datetime string' })
  .transform((value) => new Date(value))
  .nullable()
  .optional();

const TaxPolicySchema = z
  .object({
    mode: z.enum(['EXCLUSIVE', 'INCLUSIVE']),
    rate: z
      .union([z.number(), z.string()])
      .transform((value) => Number(value))
      .refine((value) => Number.isFinite(value) && value >= 0 && value <= 1, {
        message: 'taxPolicy.rate must be a fraction between 0 and 1',
      }),
    label: z.string().trim().max(100).optional(),
    taxableComponents: z.array(z.string().trim().min(1).max(60)).optional(),
  })
  .strict();

export const AdditionalChargeSchema = z
  .object({
    chargeType: z.enum(['AIRPORT_SURCHARGE', 'SPECIAL_SERVICE_FEE', 'ADDITIONAL_STOP', 'OTHER']),
    description: z.string().trim().min(1).max(200),
    amount: moneyAmount('amount'),
    calculationMethod: z.enum([
      'FLAT',
      'PER_KM',
      'PER_MINUTE',
      'PER_STOP',
      'PERCENTAGE',
      'MULTIPLIER',
    ]),
    applicability: z.record(z.string(), z.unknown()).optional().nullable(),
    effectiveFrom: optionalDate,
    effectiveUntil: optionalDate,
    currency: z.string().trim().min(3).max(3).optional(),
    taxTreatment: z.string().trim().max(100).optional().nullable(),
    evidenceRequired: z.boolean().optional().default(false),
    isActive: z.boolean().optional().default(true),
  })
  .strict();

const baseFields = {
  name: z.string().trim().min(1, 'name is required').max(120),
  serviceType: z.string().trim().min(1).max(60).optional().nullable(),
  vehicleCategory: z.nativeEnum(VehicleType).optional().nullable(),
  serviceAreaId: z.string().uuid('serviceAreaId must be a valid UUID').optional().nullable(),
  baseFare: moneyAmount('baseFare'),
  pricePerKm: moneyAmount('pricePerKm'),
  pricePerMinute: moneyAmount('pricePerMinute'),
  minimumFare: moneyAmount('minimumFare'),
  waitingChargePerMinute: moneyAmount('waitingChargePerMinute'),
  freeWaitingMinutes: z.number().int().min(0).max(1440),
  bookingFee: moneyAmount('bookingFee').optional().default(0),
  surgeMultiplier: z.number().min(1).max(10).optional().default(1),
  surgeEnabled: z.boolean().optional().default(false),
  surgeEligibleComponents: z
    .array(
      z.enum([
        'BASE_FARE',
        'DISTANCE_FARE',
        'TIME_FARE',
        'MINIMUM_FARE_ADJUSTMENT',
        'WAITING_CHARGE',
        'ADDITIONAL_CHARGE',
        'SURGE_ADJUSTMENT',
        'BOOKING_FEE',
      ]),
    )
    .optional()
    .default([]),
  currency: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{3}$/, 'currency must be a 3-letter ISO 4217 code')
    .optional()
    .default('EUR'),
  taxPolicy: TaxPolicySchema.nullable().optional(),
  effectiveFrom: z
    .string()
    .datetime({ message: 'effectiveFrom must be a valid ISO 8601 datetime string' })
    .transform((value) => new Date(value)),
  effectiveUntil: optionalDate,
  additionalCharges: z.array(AdditionalChargeSchema).max(50).optional().default([]),
  reason: z.string().trim().min(3, 'reason is required').max(500),
};

export const CreatePricingConfigSchema = z
  .object(baseFields)
  .strict()
  .superRefine((value, ctx) => {
    if (value.effectiveUntil && value.effectiveUntil <= value.effectiveFrom) {
      ctx.addIssue({
        code: 'custom',
        path: ['effectiveUntil'],
        message: 'effectiveUntil must be after effectiveFrom',
      });
    }
    if (value.surgeEnabled && value.surgeEligibleComponents.length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['surgeEligibleComponents'],
        message: 'surgeEligibleComponents is required when surge pricing is enabled',
      });
    }
    for (const [index, charge] of value.additionalCharges.entries()) {
      if (
        charge.effectiveUntil &&
        charge.effectiveFrom &&
        charge.effectiveUntil <= charge.effectiveFrom
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['additionalCharges', index, 'effectiveUntil'],
          message: 'effectiveUntil must be after effectiveFrom',
        });
      }
    }
  });

export const UpdatePricingConfigSchema = z
  .object({
    name: baseFields.name.optional(),
    serviceType: baseFields.serviceType,
    vehicleCategory: baseFields.vehicleCategory,
    serviceAreaId: baseFields.serviceAreaId,
    baseFare: moneyAmount('baseFare').optional(),
    pricePerKm: moneyAmount('pricePerKm').optional(),
    pricePerMinute: moneyAmount('pricePerMinute').optional(),
    minimumFare: moneyAmount('minimumFare').optional(),
    waitingChargePerMinute: moneyAmount('waitingChargePerMinute').optional(),
    freeWaitingMinutes: z.number().int().min(0).max(1440).optional(),
    bookingFee: moneyAmount('bookingFee').optional(),
    surgeMultiplier: z.number().min(1).max(10).optional(),
    surgeEnabled: z.boolean().optional(),
    surgeEligibleComponents: baseFields.surgeEligibleComponents.optional(),
    currency: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{3}$/, 'currency must be a 3-letter ISO 4217 code')
      .optional(),
    taxPolicy: TaxPolicySchema.nullable().optional(),
    effectiveFrom: z
      .string()
      .datetime({ message: 'effectiveFrom must be a valid ISO 8601 datetime string' })
      .transform((value) => new Date(value))
      .optional(),
    effectiveUntil: optionalDate,
    additionalCharges: z.array(AdditionalChargeSchema).max(50).optional(),
    reason: z.string().trim().min(3, 'reason is required').max(500),
  })
  .strict();

export const ActivatePricingConfigSchema = z
  .object({
    reason: z.string().trim().min(3, 'reason is required').max(500),
  })
  .strict();

export const DeactivatePricingConfigSchema = z
  .object({
    reason: z.string().trim().min(3, 'reason is required').max(500),
  })
  .strict();

export const PricingConfigIdParamSchema = z.object({
  configId: z.string().uuid('configId must be a valid UUID'),
});

export const ListPricingConfigsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z.enum(['DRAFT', 'ACTIVE', 'INACTIVE', 'SCHEDULED', 'ARCHIVED']).optional(),
  vehicleCategory: z.nativeEnum(VehicleType).optional(),
  serviceType: z.string().trim().min(1).max(60).optional(),
  serviceAreaId: z.string().uuid().optional(),
});

export const ListPricingHistoryQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  pricingConfigId: z.string().uuid().optional(),
  action: z
    .enum(['CREATED', 'UPDATED', 'ACTIVATED', 'DEACTIVATED', 'SCHEDULED', 'ARCHIVED'])
    .optional(),
});

export type CreatePricingConfigInput = z.infer<typeof CreatePricingConfigSchema>;
export type UpdatePricingConfigInput = z.infer<typeof UpdatePricingConfigSchema>;
export type ListPricingConfigsQuery = z.infer<typeof ListPricingConfigsQuerySchema>;
export type ListPricingHistoryQuery = z.infer<typeof ListPricingHistoryQuerySchema>;
