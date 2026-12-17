import { Prisma, type PricingConfigStatus, type VehicleType } from '@prisma/client';
import prisma from '../../config/db';
import type { TransactionClient } from '../../config/db';
import { PricingErrors } from './pricing.errors';

type Db = TransactionClient | typeof prisma;

export interface ResolvePricingConfigOptions {
  vehicleType: string;
  serviceType?: string | null;
  serviceAreaId?: string | null;
  now?: Date;
  db?: Db;
}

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
    serviceAreaId: string | null;
  },
): boolean => {
  if (config.serviceType !== null && config.serviceType !== requested.serviceType) return false;
  if (config.vehicleCategory !== null && config.vehicleCategory !== requested.vehicleCategory)
    return false;
  if (config.serviceAreaId !== null && config.serviceAreaId !== requested.serviceAreaId)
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
    serviceAreaId: string | null;
  },
): number => {
  let score = 0;
  if (config.serviceAreaId !== null && config.serviceAreaId === requested.serviceAreaId) score += 4;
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
    serviceAreaId: options.serviceAreaId?.trim() || null,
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
            ...(requested.serviceAreaId ? [{ serviceAreaId: requested.serviceAreaId }] : []),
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
      serviceAreaId: requested.serviceAreaId,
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
