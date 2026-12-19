import { Prisma, type PricingConfigStatus, type VehicleType } from '@prisma/client';
import prisma from '../../config/db';
import type { TransactionClient } from '../../config/db';
import { isPointInPolygon, parsePolygon } from '../../utils/geo.utils';
import { AppError } from '../../utils/errors';
import { PricingErrorCodes, PricingErrors } from './pricing.errors';

type Db = TransactionClient | typeof prisma;

export interface ResolvePricingConfigOptions {
  vehicleType: string;
  serviceType?: string | null;
  /**
   * Where the Ride starts. The service area(s) are derived from this point on the server; a
   * client-supplied area is never used to select a configuration (Part 16 §5.3).
   */
  pickup?: { lat: number; lng: number } | null;
  now?: Date;
  db?: Db;
}

/** Ids of every active Zone whose polygon contains the point (the service areas of a pickup). */
export const findServiceAreaIdsForPoint = async (
  point: { lat: number; lng: number },
  db: Db = prisma,
): Promise<string[]> => {
  const zones = await db.zone.findMany({
    where: { isActive: true },
    select: { id: true, polygon: true },
    orderBy: { id: 'asc' },
  });
  return zones
    .filter((zone) => {
      const polygon = parsePolygon(zone.polygon);
      return polygon.length >= 3 && isPointInPolygon(point.lat, point.lng, polygon);
    })
    .map((zone) => zone.id);
};

/**
 * A service type is a customer-selectable product. It must be one an ACTIVE or SCHEDULED
 * configuration is scoped to, so an unknown value is rejected instead of silently falling back to
 * the generic configuration.
 */
export const assertKnownServiceType = async (
  serviceType: string | null | undefined,
  db: Db = prisma,
): Promise<string | null> => {
  const value = serviceType?.trim() || null;
  if (value === null) return null;
  const known = await db.pricingConfig.findFirst({
    where: { serviceType: value, status: { in: ['ACTIVE', 'SCHEDULED'] } },
    select: { id: true },
  });
  if (!known) throw PricingErrors.serviceTypeInvalid(value);
  return value;
};

const categoryValue = (vehicleType: string): VehicleType | null => {
  const values: string[] = ['SUV', 'Sedan', 'Hatchback', 'Micro', 'Motorcycle', 'PickupTruck'];
  return values.includes(vehicleType) ? (vehicleType as VehicleType) : null;
};

const scopeMatches = (
  config: {
    serviceType: string | null;
    vehicleCategory: VehicleType | null;
    serviceAreaId: string | null;
  },
  requested: {
    serviceType: string | null;
    vehicleCategory: VehicleType | null;
    serviceAreaIds: string[];
  },
): boolean => {
  if (config.serviceType !== null && config.serviceType !== requested.serviceType) return false;
  if (config.vehicleCategory !== null && config.vehicleCategory !== requested.vehicleCategory)
    return false;
  if (config.serviceAreaId !== null && !requested.serviceAreaIds.includes(config.serviceAreaId))
    return false;
  return true;
};

const specificityScore = (
  config: {
    serviceType: string | null;
    vehicleCategory: VehicleType | null;
    serviceAreaId: string | null;
  },
  requested: {
    serviceType: string | null;
    vehicleCategory: VehicleType | null;
    serviceAreaIds: string[];
  },
): number => {
  let score = 0;
  if (config.serviceAreaId !== null && requested.serviceAreaIds.includes(config.serviceAreaId))
    score += 4;
  if (config.vehicleCategory !== null && config.vehicleCategory === requested.vehicleCategory)
    score += 2;
  if (config.serviceType !== null && config.serviceType === requested.serviceType) score += 1;
  return score;
};

/**
 * Resolves the single applicable ACTIVE pricing configuration (Part 16 §5.3).
 * Fail-closed when none is applicable or when two equally specific configurations could apply.
 */
export const resolveApplicablePricingConfig = async (options: ResolvePricingConfigOptions) => {
  const db = options.db ?? prisma;
  const now = options.now ?? new Date();
  const requested = {
    serviceType: options.serviceType?.trim() || null,
    vehicleCategory: categoryValue(options.vehicleType),
    serviceAreaIds: options.pickup ? await findServiceAreaIdsForPoint(options.pickup, db) : [],
  };

  const candidates = await db.pricingConfig.findMany({
    where: {
      status: 'ACTIVE' as PricingConfigStatus,
      effectiveFrom: { lte: now },
      OR: [{ effectiveUntil: null }, { effectiveUntil: { gt: now } }],
      AND: [
        {
          OR: [
            { serviceType: null },
            ...(requested.serviceType ? [{ serviceType: requested.serviceType }] : []),
          ],
        },
        {
          OR: [
            { vehicleCategory: null },
            ...(requested.vehicleCategory ? [{ vehicleCategory: requested.vehicleCategory }] : []),
          ],
        },
        {
          OR: [
            { serviceAreaId: null },
            ...(requested.serviceAreaIds.length > 0
              ? [{ serviceAreaId: { in: requested.serviceAreaIds } }]
              : []),
          ],
        },
      ],
    },
    include: {
      additionalCharges: {
        where: { isActive: true },
        orderBy: { chargeType: 'asc' },
      },
    },
    orderBy: [{ version: 'desc' }, { createdAt: 'desc' }],
  });

  const matched = candidates.filter((config) => scopeMatches(config, requested));
  if (matched.length === 0) {
    throw PricingErrors.configNotApplicable({
      vehicleType: options.vehicleType,
      serviceType: requested.serviceType,
      serviceAreaIds: requested.serviceAreaIds,
    });
  }
  const scored = matched
    .map((config) => ({ config, score: specificityScore(config, requested) }))
    .sort((a, b) => b.score - a.score);
  const topScore = scored[0].score;
  const top = scored.filter((entry) => entry.score === topScore);
  if (top.length > 1) {
    throw PricingErrors.configScopeConflict(
      'Multiple equally applicable ACTIVE pricing configurations exist for this scope.',
    );
  }
  return top[0].config;
};

/**
 * The configurations an estimate prices against. With a vehicle type that is the single most
 * specific applicable configuration; without one, one per live vehicle category. The service area
 * always comes from the pickup point, never from the request.
 */
export const resolveEstimateConfigs = async (options: {
  vehicleType?: string | null;
  serviceType?: string | null;
  pickup: { lat: number; lng: number };
  now?: Date;
  db?: Db;
}) => {
  const db = options.db ?? prisma;
  const now = options.now ?? new Date();
  if (options.vehicleType) {
    return [
      await resolveApplicablePricingConfig({
        vehicleType: options.vehicleType,
        serviceType: options.serviceType,
        pickup: options.pickup,
        now,
        db,
      }),
    ];
  }
  const live = await db.pricingConfig.findMany({
    where: {
      status: 'ACTIVE',
      effectiveFrom: { lte: now },
      OR: [{ effectiveUntil: null }, { effectiveUntil: { gt: now } }],
    },
    select: { vehicleCategory: true },
    distinct: ['vehicleCategory'],
    orderBy: { vehicleCategory: 'asc' },
  });
  const resolved = new Map<string, Awaited<ReturnType<typeof resolveApplicablePricingConfig>>>();
  for (const { vehicleCategory } of live) {
    try {
      const config = await resolveApplicablePricingConfig({
        // 'ANY' is not a vehicle category, so only configurations without one can match it.
        vehicleType: vehicleCategory ?? 'ANY',
        serviceType: options.serviceType,
        pickup: options.pickup,
        now,
        db,
      });
      resolved.set(config.id, config);
    } catch (err) {
      if (err instanceof AppError && err.code === PricingErrorCodes.PRICING_CONFIG_NOT_APPLICABLE) {
        continue;
      }
      throw err;
    }
  }
  return [...resolved.values()];
};

export const resolvePricingConfigById = async (id: string, db: Db = prisma) => {
  const config = await db.pricingConfig.findUnique({
    where: { id },
    include: { additionalCharges: { where: { isActive: true }, orderBy: { chargeType: 'asc' } } },
  });
  if (!config) throw PricingErrors.configNotFound(id);
  return config;
};

export const toCalculatorConfig = (
  config: Awaited<ReturnType<typeof resolvePricingConfigById>>,
) => ({
  ...config,
  additionalCharges: config.additionalCharges
    .filter((charge) => {
      const now = new Date();
      if (charge.effectiveFrom && charge.effectiveFrom > now) return false;
      if (charge.effectiveUntil && charge.effectiveUntil <= now) return false;
      return true;
    })
    .map((charge) => ({
      ...charge,
      chargeType: charge.chargeType,
    })),
});

export const listActiveConfigs = async (now = new Date(), db: Db = prisma) =>
  db.pricingConfig.findMany({
    where: {
      status: 'ACTIVE',
      effectiveFrom: { lte: now },
      OR: [{ effectiveUntil: null }, { effectiveUntil: { gt: now } }],
      serviceType: null,
      serviceAreaId: null,
    },
    include: { additionalCharges: { where: { isActive: true }, orderBy: { chargeType: 'asc' } } },
    orderBy: [{ vehicleCategory: 'asc' }, { version: 'desc' }],
  });

export const snapshotOfConfig = (config: Awaited<ReturnType<typeof resolvePricingConfigById>>) => {
  const snapshot = {
    id: config.id,
    name: config.name,
    version: config.version,
    vehicleCategory: config.vehicleCategory,
    currency: config.currency,
    status: config.status,
    effectiveFrom: config.effectiveFrom.toISOString(),
    effectiveUntil: config.effectiveUntil ? config.effectiveUntil.toISOString() : null,
    baseFare: config.baseFare.toString(),
    pricePerKm: config.pricePerKm.toString(),
    pricePerMinute: config.pricePerMinute.toString(),
    minimumFare: config.minimumFare.toString(),
    waitingChargePerMinute: config.waitingChargePerMinute.toString(),
    freeWaitingMinutes: config.freeWaitingMinutes,
    bookingFee: config.bookingFee.toString(),
    surgeMultiplier: config.surgeMultiplier.toString(),
    surgeEnabled: config.surgeEnabled,
    surgeEligibleComponents: config.surgeEligibleComponents,
    taxPolicy: config.taxPolicy,
    additionalCharges: config.additionalCharges.map((charge) => ({
      id: charge.id,
      chargeType: charge.chargeType,
      description: charge.description,
      amount: charge.amount.toString(),
      calculationMethod: charge.calculationMethod,
      eligibility: charge.applicability,
      value: charge.amount.toString(),
      applicability: charge.applicability,
      effectiveFrom: charge.effectiveFrom ? charge.effectiveFrom.toISOString() : null,
      effectiveUntil: charge.effectiveUntil ? charge.effectiveUntil.toISOString() : null,
      currency: charge.currency,
      taxTreatment: charge.taxTreatment,
      evidenceRequired: charge.evidenceRequired,
    })),
  };
  return snapshot as Prisma.InputJsonValue;
};
