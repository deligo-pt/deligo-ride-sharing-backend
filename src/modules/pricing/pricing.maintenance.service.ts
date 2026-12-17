import { Prisma } from '@prisma/client';
import prisma from '../../config/db';
import { enqueueOutboxEvent } from '../../utils/outbox';
import { roundMoney, toMoneyNumber } from '../../utils/money';
import { loadPricingConfig } from './pricing.config';
import { PricingConfigService } from './pricing.config.service';
import { PricingQuoteService } from './pricing.quote.service';
import { PricingFinalFareService } from './pricing.final.service';
import { PRICING_EVENT_NAMES } from './pricing.constants';
import { PricingMetrics, logPricing } from './pricing.observability';

export interface PricingMaintenanceResult {
  quotesExpired: number;
  scheduledConfigsActivated: number;
  scheduledConfigsFailed: number;
  recoveredFinalFares: number;
  recoveryAttempts: number;
  adjustmentsRepaired: number;
  reconciliationIssuesCreated: number;
  reconciliationChecked: number;
  workerErrors: number;
}

const recordIssueOnce = async (
  rideId: string,
  rideFareId: string | null,
  issueType: string,
  details: Record<string, unknown>,
): Promise<boolean> => {
  const existing = await prisma.fareReconciliationIssue.findFirst({
    where: { rideId, issueType, resolved: false },
    select: { id: true },
  });
  if (existing) return false;
  await prisma.fareReconciliationIssue.create({
    data: {
      rideId,
      rideFareId,
      issueType,
      details: JSON.parse(JSON.stringify(details)) as Prisma.InputJsonValue,
    },
  });
  PricingMetrics.increment('reconciliationIssues');
  logPricing('warn', {
    operation: 'reconcile',
    rideId,
    rideFareId: rideFareId ?? undefined,
    code: issueType,
  });
  return true;
};

/** Ensures every approved adjustment has its `fare.adjusted` outbox event (repair, idempotent). */
const repairAdjustmentEvents = async (limit: number): Promise<number> => {
  const adjustments = await prisma.fareAdjustment.findMany({
    where: { approvalStatus: 'APPROVED' },
    orderBy: { createdAt: 'asc' },
    take: limit,
    select: {
      id: true,
      rideId: true,
      rideFareId: true,
      adjustmentType: true,
      originalAmount: true,
      adjustmentAmount: true,
      adjustedAmount: true,
      currency: true,
      approvalStatus: true,
      actorId: true,
      paymentReference: true,
      idempotencyKey: true,
    },
  });
  let repaired = 0;
  for (const adjustment of adjustments) {
    const event = await prisma.outboxEvent.findFirst({
      where: { eventName: PRICING_EVENT_NAMES.ADJUSTED, aggregateId: adjustment.id },
      select: { id: true },
    });
    if (event) continue;
    await prisma.$transaction(async (tx) => {
      await enqueueOutboxEvent(tx, {
        eventName: PRICING_EVENT_NAMES.ADJUSTED,
        aggregateType: 'FARE_ADJUSTMENT',
        aggregateId: adjustment.id,
        actorType: 'SYSTEM',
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
    });
    repaired += 1;
  }
  return repaired;
};

/** Compares final fare records with payment rows and downstream events (Part 16 §24.4). */
const reconcile = async (limit: number): Promise<{ checked: number; issues: number }> => {
  let checked = 0;
  let issues = 0;
  const fares = await prisma.rideFare.findMany({
    orderBy: { calculatedAt: 'asc' },
    take: limit,
    include: {
      ride: { select: { id: true, payment: { select: { amount: true, status: true } } } },
    },
  });
  for (const fare of fares) {
    checked += 1;
    const event = await prisma.outboxEvent.findFirst({
      where: { eventName: PRICING_EVENT_NAMES.FINAL_CALCULATED, aggregateId: fare.rideId },
      select: { id: true },
    });
    if (!event) {
      const created = await recordIssueOnce(fare.rideId, fare.id, 'MISSING_FARE_CALCULATED_EVENT', {
        rideFareId: fare.id,
      });
      if (created) issues += 1;
    }
    const payment = fare.ride.payment;
    if (payment) {
      const fareAmount = roundMoney(fare.finalPayableAmount);
      const paymentAmount = roundMoney(String(payment.amount));
      if (!fareAmount.equals(paymentAmount)) {
        const created = await recordIssueOnce(fare.rideId, fare.id, 'PAYMENT_AMOUNT_MISMATCH', {
          rideFareFinalPayableAmount: toMoneyNumber(fare.finalPayableAmount),
          paymentAmount: toMoneyNumber(payment.amount),
          currency: fare.currency,
        });
        if (created) issues += 1;
      }
    }
  }
  const adjustments = await prisma.fareAdjustment.findMany({
    where: { approvalStatus: 'APPROVED' },
    take: limit,
    select: { id: true, rideId: true, rideFareId: true },
  });
  for (const adjustment of adjustments) {
    const event = await prisma.outboxEvent.findFirst({
      where: { eventName: PRICING_EVENT_NAMES.ADJUSTED, aggregateId: adjustment.id },
      select: { id: true },
    });
    if (!event) {
      const created = await recordIssueOnce(
        adjustment.rideId,
        adjustment.rideFareId,
        'MISSING_FARE_ADJUSTED_EVENT',
        {
          adjustmentId: adjustment.id,
        },
      );
      if (created) issues += 1;
    }
  }
  return { checked, issues };
};

export const runPricingMaintenance = async (
  options: { now?: Date; limit?: number } = {},
): Promise<PricingMaintenanceResult> => {
  const now = options.now ?? new Date();
  const limit = Math.max(1, options.limit ?? 100);
  const result: PricingMaintenanceResult = {
    quotesExpired: 0,
    scheduledConfigsActivated: 0,
    scheduledConfigsFailed: 0,
    recoveredFinalFares: 0,
    recoveryAttempts: 0,
    adjustmentsRepaired: 0,
    reconciliationIssuesCreated: 0,
    reconciliationChecked: 0,
    workerErrors: 0,
  };

  try {
    result.quotesExpired = await PricingQuoteService.expireActiveQuotes(now);
  } catch (err) {
    result.workerErrors += 1;
    logPricing('error', {
      operation: 'maintenance:quote-expire',
      metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
    });
  }

  try {
    const activation = await PricingConfigService.activateDueScheduledConfigs(now);
    result.scheduledConfigsActivated = activation.activated;
    result.scheduledConfigsFailed = activation.failed;
  } catch (err) {
    result.workerErrors += 1;
    logPricing('error', {
      operation: 'maintenance:config-activation',
      metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
    });
  }

  try {
    const runtime = await loadPricingConfig();
    if (runtime.recoveryEnabled) {
      const reviewRideIds = (
        await prisma.fareCalculationIssue.findMany({
          where: { status: 'NEEDS_REVIEW' },
          select: { rideId: true },
        })
      ).map((row) => row.rideId);
      const rides = await prisma.ride.findMany({
        where: {
          status: 'COMPLETED',
          isDeleted: false,
          rideFare: { is: null },
          ...(reviewRideIds.length > 0 ? { id: { notIn: reviewRideIds } } : {}),
        },
        orderBy: { completedAt: 'asc' },
        take: limit,
        select: { id: true },
      });
      for (const ride of rides) {
        result.recoveryAttempts += 1;
        const recovered = await PricingFinalFareService.recoverFinalFareForRide(ride.id);
        if (recovered && !recovered.existing) {
          result.recoveredFinalFares += 1;
        }
      }
    }
  } catch (err) {
    result.workerErrors += 1;
    logPricing('error', {
      operation: 'maintenance:recovery',
      metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
    });
  }

  try {
    result.adjustmentsRepaired = await repairAdjustmentEvents(limit);
  } catch (err) {
    result.workerErrors += 1;
    logPricing('error', {
      operation: 'maintenance:adjustments',
      metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
    });
  }

  try {
    const runtime = await loadPricingConfig();
    if (runtime.reconciliationEnabled) {
      const reconciliation = await reconcile(limit);
      result.reconciliationChecked = reconciliation.checked;
      result.reconciliationIssuesCreated = reconciliation.issues;
    }
  } catch (err) {
    result.workerErrors += 1;
    logPricing('error', {
      operation: 'maintenance:reconciliation',
      metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
    });
  }

  if (result.workerErrors > 0)
    PricingMetrics.increment('backgroundJobFailures', result.workerErrors);
  return result;
};

export const PricingMaintenance = { run: runPricingMaintenance };
