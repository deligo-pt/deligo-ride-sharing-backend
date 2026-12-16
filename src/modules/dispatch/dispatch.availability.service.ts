import { randomUUID } from 'crypto';
import prisma from '../../config/db';
import { DispatchRedis } from '../../utils/redis';
import { asDriverId } from '../../types/identity';
import { hasFreshDriverLocation, isDriverMarkedAvailable } from './dispatch.redis';
import { EligibilityService } from '../driver/eligibility.service';
import { dispatchRuntimeConfig } from './dispatch.config';
import { enqueueDispatchEvent, flushDispatchEvents } from './dispatch.events';
import { DispatchMetrics, logDispatch } from './dispatch.observability';

export interface DriverDispatchStatus {
  userId: string;
  driverProfileId: string | null;
  isAvailable: boolean;
  eligibilityStatus: string;
  eligible: boolean;
  eligibleForDispatch: boolean;
  reasonCodes: string[];
  reasons: Array<{ code: string; message: string }>;
  hasFreshLocation: boolean;
  redisAvailable: boolean;
  activeOfferCount: number;
  activeRideId: string | null;
  offerTimeoutSeconds: number;
}

export const getDriverDispatchStatus = async (
  driverUserId: string,
): Promise<DriverDispatchStatus> => {
  const profile = await prisma.driverProfile.findUnique({
    where: { userId: driverUserId },
    select: { id: true, isAvailable: true },
  });

  let eligibilityStatus = 'NOT_ELIGIBLE';
  let eligible = false;
  let eligibleForDispatch = false;
  let reasonCodes: string[] = [];
  let reasons: Array<{ code: string; message: string }> = [];
  try {
    const result = await EligibilityService.evaluateOne(prisma, driverUserId);
    eligibilityStatus = result.status;
    eligible = result.eligible;
    eligibleForDispatch = result.qualified;
    reasonCodes = result.reasonCodes;
    reasons = result.canonicalReasons.map((reason) => ({
      code: reason.code,
      message: reason.message,
    }));
  } catch (err) {
    logDispatch('error', {
      operation: 'driver_status:eligibility',
      actorId: driverUserId,
      code: 'ELIGIBILITY_UNAVAILABLE',
      metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
    });
  }

  let hasFreshLocation = false;
  let redisAvailable = true;
  let activeOfferCount = 0;
  try {
    const [fresh, offers, redisAvailableFlag] = await Promise.all([
      hasFreshDriverLocation(profile ? asDriverId(profile.id) : null, driverUserId),
      prisma.rideOffer.count({
        where: {
          driverProfileId: profile?.id ?? '',
          status: { in: ['PENDING', 'SENT'] },
          OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
        },
      }),
      isDriverMarkedAvailable(profile ? asDriverId(profile.id) : null, driverUserId),
    ]);
    hasFreshLocation = fresh;
    activeOfferCount = offers;
    void redisAvailableFlag;
  } catch (err) {
    redisAvailable = false;
    DispatchMetrics.increment('redisFailures');
    logDispatch('warn', {
      operation: 'driver_status:redis',
      actorId: driverUserId,
      code: 'DISPATCH_REDIS_UNAVAILABLE',
      metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
    });
  }

  const activeRide = await prisma.ride.findFirst({
    where: {
      driverProfileId: profile?.id ?? '',
      status: {
        in: [
          'DRIVER_ASSIGNED',
          'DRIVER_ARRIVING',
          'DRIVER_ARRIVED',
          'IN_PROGRESS',
          'ACCEPTED',
          'EMERGENCY',
        ],
      },
      isDeleted: false,
    },
    select: { id: true },
  });

  return {
    userId: driverUserId,
    driverProfileId: profile?.id ?? null,
    isAvailable: profile?.isAvailable ?? false,
    eligibilityStatus,
    eligible,
    eligibleForDispatch,
    reasonCodes,
    reasons,
    hasFreshLocation,
    redisAvailable,
    activeOfferCount,
    activeRideId: activeRide?.id ?? null,
    offerTimeoutSeconds: dispatchRuntimeConfig.offerTimeoutSeconds,
  };
};

/**
 * Driver availability switch. Delegates to the centralized EligibilityService (DB is the source
 * of truth) and records the availability-change event. Going offline clears dispatch Redis state;
 * going online never bypasses eligibility and requires a fresh location to be discoverable.
 */
export const updateDriverDispatchAvailability = async (input: {
  driverUserId: string;
  isAvailable: boolean;
  correlationId?: string | null;
}): Promise<DriverDispatchStatus> => {
  await EligibilityService.setAvailability(input.driverUserId, input.isAvailable);

  const profile = await prisma.driverProfile.findUnique({
    where: { userId: input.driverUserId },
    select: { id: true },
  });

  if (!input.isAvailable) {
    try {
      await DispatchRedis.clear(profile ? asDriverId(profile.id) : null, input.driverUserId);
    } catch (err) {
      logDispatch('warn', {
        operation: 'availability:redis_clear',
        actorId: input.driverUserId,
        code: 'DISPATCH_REDIS_UNAVAILABLE',
        metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
      });
    }
  }

  if (profile) {
    try {
      await enqueueDispatchEvent(prisma, {
        eventType: 'DRIVER_AVAILABILITY_CHANGED',
        driverProfileId: profile.id,
        idempotencyKey: `driver.availability.changed:${profile.id}:${randomUUID()}`,
        payload: {
          version: 1,
          timestamp: new Date().toISOString(),
          correlationId: input.correlationId ?? null,
          driverProfileId: profile.id,
          isAvailable: input.isAvailable,
        },
        correlationId: input.correlationId ?? null,
      });
      void flushDispatchEvents({ limit: 10 }).catch(() => undefined);
    } catch (err) {
      logDispatch('warn', {
        operation: 'availability:event',
        actorId: input.driverUserId,
        code: 'DISPATCH_EVENT_ENQUEUE_FAILED',
        metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
      });
    }
  }

  return getDriverDispatchStatus(input.driverUserId);
};
