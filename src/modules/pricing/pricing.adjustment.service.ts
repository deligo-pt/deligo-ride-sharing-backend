import { Prisma, type FareAdjustmentType } from '@prisma/client';
import prisma from '../../config/db';
import { buildPaginationMeta } from '../../types/api.types';
import { enqueueOutboxEvent } from '../../utils/outbox';
import { roundMoney, toMoneyNumber } from '../../utils/money';
import type { AdminActionContext } from '../admin/admin-actor';
import { AdminAuditService } from '../admin/admin-audit.service';
import { PricingErrors } from './pricing.errors';
import { PRICING_AUDIT_EVENTS, PRICING_EVENT_NAMES } from './pricing.constants';
import { PricingMetrics, logPricing } from './pricing.observability';
import type {
  CreateFareAdjustmentInput,
  ListFareAdjustmentsQuery,
} from './pricing.adjustment.validation';
import './pricing.audit';

const jsonValue = (value: unknown): Prisma.InputJsonValue =>
  JSON.parse(JSON.stringify(value ?? null)) as Prisma.InputJsonValue;

const presentAdjustment = (adjustment: {
  id: string;
  rideId: string;
  rideFareId: string;
  adjustmentType: FareAdjustmentType;
  originalAmount: Prisma.Decimal;
  adjustmentAmount: Prisma.Decimal;
  adjustedAmount: Prisma.Decimal;
  currency: string;
  reason: string;
  actorId: string;
  approvalStatus: string;
  approvedById: string | null;
  evidenceReference: string | null;
  paymentReference: string | null;
  idempotencyKey: string | null;
  createdAt: Date;
  updatedAt: Date;
}) => ({
  id: adjustment.id,
  rideId: adjustment.rideId,
  rideFareId: adjustment.rideFareId,
  adjustmentType: adjustment.adjustmentType,
  originalAmount: toMoneyNumber(adjustment.originalAmount),
  adjustmentAmount: toMoneyNumber(adjustment.adjustmentAmount),
  adjustedAmount: toMoneyNumber(adjustment.adjustedAmount),
  currency: adjustment.currency,
  reason: adjustment.reason,
  actorId: adjustment.actorId,
  approvalStatus: adjustment.approvalStatus,
  approvedById: adjustment.approvedById,
  evidenceReference: adjustment.evidenceReference,
  paymentReference: adjustment.paymentReference,
  idempotencyKey: adjustment.idempotencyKey,
  createdAt: adjustment.createdAt.toISOString(),
  updatedAt: adjustment.updatedAt.toISOString(),
});

/**
 * Records an authorized fare adjustment (Part 16 §19). The original RideFare is never modified:
 * every adjustment is a separate immutable record and emits `fare.adjusted` in the same transaction.
 */
const createAdjustment = async (
  actor: AdminActionContext,
  rideId: string,
  input: CreateFareAdjustmentInput,
  idempotencyKeyHeader?: string,
) => {
  const idempotencyKey = input.idempotencyKey ?? idempotencyKeyHeader ?? null;
  const amount = roundMoney(input.adjustmentAmount);
  if (amount.isZero())
    throw PricingErrors.adjustmentAmountInvalid('Adjustment amount cannot be zero.');
  if (input.reason.trim().length < 3) throw PricingErrors.adjustmentReasonRequired();

  const result = await prisma.$transaction(async (tx) => {
    if (idempotencyKey) {
      const earlier = await tx.fareAdjustment.findUnique({ where: { idempotencyKey } });
      if (earlier) {
        const sameRequest =
          earlier.rideId === rideId &&
          earlier.adjustmentType === input.adjustmentType &&
          roundMoney(earlier.adjustmentAmount).equals(amount);
        if (!sameRequest) {
          throw PricingErrors.adjustmentInvalid(
            'This idempotency key was already used for a different fare adjustment.',
            undefined,
          );
        }
        return { adjustment: earlier, replayed: true };
      }
    }

    const ride = await tx.ride.findFirst({
      where: { id: rideId, isDeleted: false },
      select: {
        id: true,
        customerProfile: { select: { userId: true } },
        driverProfile: { select: { userId: true } },
      },
    });
    if (!ride) throw PricingErrors.adjustmentInvalid('Ride not found', { rideId });
    const rideFare = await tx.rideFare.findUnique({ where: { rideId } });
    if (!rideFare) throw PricingErrors.adjustmentFareRequired();

    // Serialise concurrent adjustments for one fare.
    await tx.$executeRaw`SELECT 1 FROM "ride_fares" WHERE "id" = ${rideFare.id} FOR UPDATE`;
    const latestApproved = await tx.fareAdjustment.findFirst({
      where: { rideFareId: rideFare.id, approvalStatus: 'APPROVED' },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { adjustedAmount: true },
    });
    const originalAmount = rideFare.finalPayableAmount;
    const currentAdjustedAmount = latestApproved
      ? roundMoney(latestApproved.adjustedAmount)
      : roundMoney(originalAmount);
    const adjustedAmount = roundMoney(currentAdjustedAmount.plus(amount));
    if (adjustedAmount.isNegative()) {
      throw PricingErrors.adjustmentAmountInvalid(
        'The adjusted payable amount cannot be negative.',
      );
    }
    if (adjustedAmount.greaterThan(new Prisma.Decimal('9999999999.99'))) {
      throw PricingErrors.adjustmentAmountInvalid('The adjusted payable amount is out of range.');
    }

    const adjustment = await tx.fareAdjustment.create({
      data: {
        rideId: ride.id,
        rideFareId: rideFare.id,
        adjustmentType: input.adjustmentType,
        originalAmount,
        adjustmentAmount: amount,
        adjustedAmount,
        currency: rideFare.currency,
        reason: input.reason.trim(),
        actorId: actor.userId,
        approvalStatus: 'APPROVED',
        approvedById: actor.userId,
        evidenceReference: input.evidenceReference ?? null,
        paymentReference: input.paymentReference ?? null,
        idempotencyKey,
      },
    });

    await AdminAuditService.record(tx, {
      actor: {
        type: actor.role,
        userId: actor.userId,
        sessionId: actor.sessionId ?? null,
      },
      module: 'pricing',
      eventType: PRICING_AUDIT_EVENTS.FARE_ADJUSTED,
      action: 'UPDATE',
      resourceType: 'FARE_ADJUSTMENT',
      resourceId: adjustment.id,
      permissionCode: 'admin:fare-adjustment:create',
      stepUp: actor.stepUp ?? null,
      reason: adjustment.reason,
      changedFields: ['adjustmentType', 'adjustmentAmount', 'adjustedAmount', 'approvalStatus'],
      before: {
        rideId: ride.id,
        rideFareId: rideFare.id,
        originalAmount: originalAmount.toString(),
        adjustedAmount: currentAdjustedAmount.toString(),
        currency: rideFare.currency,
      },
      after: {
        rideId: ride.id,
        rideFareId: rideFare.id,
        adjustmentType: adjustment.adjustmentType,
        originalAmount: adjustment.originalAmount.toString(),
        adjustmentAmount: adjustment.adjustmentAmount.toString(),
        adjustedAmount: adjustment.adjustedAmount.toString(),
        currency: adjustment.currency,
        approvalStatus: adjustment.approvalStatus,
      },
      requestId: actor.requestId ?? null,
      correlationId: actor.correlationId ?? undefined,
    });

    await enqueueOutboxEvent(tx, {
      eventName: PRICING_EVENT_NAMES.ADJUSTED,
      aggregateType: 'FARE_ADJUSTMENT',
      aggregateId: adjustment.id,
      actorType: actor.role,
      actorId: actor.userId,
      correlationId: actor.correlationId ?? null,
      payload: {
        adjustmentId: adjustment.id,
        rideId: adjustment.rideId,
        rideFareId: adjustment.rideFareId,
        adjustmentType: adjustment.adjustmentType,
        originalAmount: Number(adjustment.originalAmount),
        adjustmentAmount: Number(adjustment.adjustmentAmount),
        adjustedAmount: Number(adjustment.adjustedAmount),
        currency: adjustment.currency,
        approvalStatus: adjustment.approvalStatus,
        actorId: adjustment.actorId,
        paymentReference: adjustment.paymentReference,
        idempotencyKey: adjustment.idempotencyKey,
      },
    });

    return { adjustment, replayed: false };
  });

  if (!result.replayed) {
    PricingMetrics.increment('fareAdjustmentsCreated');
    logPricing('info', {
      operation: 'adjustment:create',
      rideId,
      adjustmentId: result.adjustment.id,
      actorId: actor.userId,
    });
  }
  return { ...presentAdjustment(result.adjustment), replayed: result.replayed };
};

const listAdjustmentsForRide = async (rideId: string, query: ListFareAdjustmentsQuery) => {
  const where: Prisma.FareAdjustmentWhereInput = {
    rideId,
    ...(query.approvalStatus ? { approvalStatus: query.approvalStatus } : {}),
  };
  const [rows, total] = await prisma.$transaction([
    prisma.fareAdjustment.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (query.page - 1) * query.limit,
      take: query.limit,
    }),
    prisma.fareAdjustment.count({ where }),
  ]);
  return {
    adjustments: rows.map(presentAdjustment),
    meta: buildPaginationMeta(total, query.page, query.limit),
  };
};

const getAdjustment = async (rideId: string, adjustmentId: string) => {
  const adjustment = await prisma.fareAdjustment.findFirst({
    where: { id: adjustmentId, rideId },
  });
  if (!adjustment) throw PricingErrors.adjustmentNotFound();
  return presentAdjustment(adjustment);
};

export const PricingAdjustmentService = {
  createAdjustment,
  listAdjustmentsForRide,
  getAdjustment,
  presentAdjustment,
  jsonValue,
};
