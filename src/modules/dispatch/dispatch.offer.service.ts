import {
  Prisma,
  type DispatchAttemptStatus,
  type Ride,
  type RideOffer,
  type RideOfferStatus,
} from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { DispatchRedis } from '../../utils/redis';
import { NotificationService, logNotificationFailure } from '../notification/notification.service';
import { NotificationType } from '@prisma/client';
import { assignDriver } from '../ride/ride.assignment.service';
import { RideErrors } from '../ride/ride.errors';
import { ACTIVE_DRIVER_RIDE_STATUSES } from '../ride/ride.constant';
import { NotFoundError } from '../../utils/errors';
import { driverDispatchRoom } from '../../sockets/socket.control';
import { loadDispatchConfig } from './dispatch.config';
import { DispatchErrors } from './dispatch.errors';
import {
  enqueueDispatchEvent,
  flushDispatchEvents,
  recordDispatchHistory,
} from './dispatch.events';
import { DispatchMetrics, logDispatch } from './dispatch.observability';
import {
  ACTIVE_DISPATCH_SESSION_STATUSES,
  computeRadiusForRound,
  transitionSession,
} from './dispatch.session.service';
import type { DispatchCandidate } from './dispatch.discovery.service';
import { syncDispatchAfterAssignment } from './dispatch.sync.service';
import { driverUserId } from '../driver/driver.identity';

type Db = TransactionClient | typeof prisma;

export const OFFER_STATUS_TERMINAL: readonly RideOfferStatus[] = [
  'ACCEPTED',
  'REJECTED',
  'TIMED_OUT',
  'WITHDRAWN',
  'FAILED',
];

export interface SerializedDispatchOffer {
  offerId: string;
  rideId: string;
  status: RideOfferStatus;
  deliveryStatus: string;
  offeredAt: string;
  sentAt: string | null;
  expiresAt: string | null;
  respondedAt: string | null;
  rejectionReason: string | null;
  ride: {
    rideReference: string;
    pickup: { address: string; lat: number; lng: number };
    dropoff: { address: string; lat: number; lng: number };
    vehicleType: string;
    vehicleClass: string;
    passengerCount: number;
    estimatedDistance: number | null;
    estimatedDuration: number | null;
    estimatedFare: number;
    currency: string;
    pickupPlaceReference?: string | null;
    dropoffPlaceReference?: string | null;
    pickupMetadata?: Prisma.JsonValue | null;
    dropoffMetadata?: Prisma.JsonValue | null;
    [key: string]: unknown;
  };
}

export const serializeOfferForDriver = (
  offer: Pick<
    RideOffer,
    | 'id'
    | 'rideId'
    | 'status'
    | 'deliveryStatus'
    | 'offeredAt'
    | 'sentAt'
    | 'expiresAt'
    | 'respondedAt'
    | 'rejectionReason'
  >,
  ride: Ride,
  disclosure: 'MINIMAL' | 'STANDARD',
): SerializedDispatchOffer => {
  const base = {
    offerId: offer.id,
    rideId: offer.rideId,
    status: offer.status,
    deliveryStatus: offer.deliveryStatus,
    offeredAt: offer.offeredAt.toISOString(),
    sentAt: offer.sentAt?.toISOString() ?? null,
    expiresAt: offer.expiresAt?.toISOString() ?? null,
    respondedAt: offer.respondedAt?.toISOString() ?? null,
    rejectionReason: offer.rejectionReason,
    ride: {
      rideReference: ride.rideReference,
      pickup: {
        address: ride.pickupAddress,
        lat: ride.pickupLatitude,
        lng: ride.pickupLongitude,
      },
      dropoff: {
        address: ride.dropoffAddress,
        lat: ride.dropoffLatitude,
        lng: ride.dropoffLongitude,
      },
      vehicleType: ride.vehicleType,
      vehicleClass: ride.vehicleClass,
      passengerCount: ride.passengerCount,
      estimatedDistance: ride.estimatedDistance,
      estimatedDuration: ride.estimatedDuration,
      estimatedFare: Number(ride.estimatedFare),
      currency: ride.currency,
    },
  };
  if (disclosure === 'STANDARD') {
    (base.ride as Record<string, unknown>).pickupPlaceReference = ride.pickupPlaceReference;
    (base.ride as Record<string, unknown>).dropoffPlaceReference = ride.dropoffPlaceReference;
    (base.ride as Record<string, unknown>).pickupMetadata = ride.pickupMetadata;
    (base.ride as Record<string, unknown>).dropoffMetadata = ride.dropoffMetadata;
  }
  return base;
};

const activeDriverProfile = async (driverUserId: string) => {
  const profile = await prisma.driverProfile.findUnique({
    where: { userId: driverUserId },
    select: {
      id: true,
      userId: true,
      isAvailable: true,
      isDeleted: true,
      user: { select: { status: true, isDeleted: true, role: true } },
    },
  });
  if (!profile || profile.isDeleted || !profile.user) {
    throw new NotFoundError('Driver profile', {
      message: 'Driver profile not found for this user. Complete driver onboarding first.',
    });
  }
  if (
    profile.user.status !== 'ACTIVE' ||
    profile.user.isDeleted ||
    profile.user.role !== 'DRIVER'
  ) {
    throw DispatchErrors.driverNotEligible();
  }
  return profile;
};

export const createPendingDispatchOffer = async (input: {
  ride: Pick<
    Ride,
    | 'id'
    | 'rideReference'
    | 'pickupAddress'
    | 'pickupLatitude'
    | 'pickupLongitude'
    | 'dropoffAddress'
    | 'dropoffLatitude'
    | 'dropoffLongitude'
    | 'vehicleType'
    | 'vehicleClass'
    | 'passengerCount'
    | 'estimatedDistance'
    | 'estimatedDuration'
    | 'estimatedFare'
    | 'currency'
  >;
  session: { id: string; rideId: string; status: string; searchRound: number };
  candidate: DispatchCandidate;
  correlationId?: string | null;
}): Promise<{
  offerId: string;
  attemptId: string;
  driverProfileId: string;
  driverUserId: string;
} | null> => {
  const dispatchConfig = await loadDispatchConfig();
  const now = new Date();
  const result = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`dispatch:ride:${input.ride.id}`}))`;

    const ride = await tx.ride.findUnique({
      where: { id: input.ride.id },
      select: { id: true, status: true, isDeleted: true },
    });
    if (!ride || ride.isDeleted || ride.status !== 'SEARCHING') return null;

    const session = await tx.dispatchSession.findUnique({
      where: { id: input.session.id },
      select: { id: true, rideId: true, status: true, searchRound: true, currentRadiusKm: true },
    });
    if (!session || !ACTIVE_DISPATCH_SESSION_STATUSES.includes(session.status)) {
      return null;
    }

    const profile = await tx.driverProfile.findUnique({
      where: { id: input.candidate.driverProfileId },
      select: {
        id: true,
        userId: true,
        isAvailable: true,
        isDeleted: true,
        user: { select: { status: true, isDeleted: true, role: true } },
      },
    });
    if (
      !profile ||
      profile.isDeleted ||
      !profile.user ||
      !profile.isAvailable ||
      profile.user.status !== 'ACTIVE' ||
      profile.user.isDeleted ||
      profile.user.role !== 'DRIVER'
    ) {
      return null;
    }

    const activeRide = await tx.ride.findFirst({
      where: {
        id: { not: input.ride.id },
        driverProfileId: profile.id,
        status: { in: [...ACTIVE_DRIVER_RIDE_STATUSES] },
        isDeleted: false,
      },
      select: { id: true },
    });
    if (activeRide) return null;

    const liveOffersForDriver = await tx.rideOffer.count({
      where: {
        driverProfileId: profile.id,
        status: { in: ['PENDING', 'SENT'] },
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      },
    });
    if (liveOffersForDriver >= dispatchConfig.maxOffersPerDriver) return null;

    const existingOffer = await tx.rideOffer.findUnique({
      where: {
        rideId_driverProfileId: { rideId: input.ride.id, driverProfileId: profile.id },
      },
    });
    if (
      existingOffer &&
      ['PENDING', 'SENT', 'ACCEPTED', 'REJECTED', 'TIMED_OUT', 'FAILED'].includes(
        existingOffer.status,
      )
    ) {
      return null;
    }

    const offer = existingOffer
      ? await tx.rideOffer.update({
          where: { id: existingOffer.id },
          data: {
            dispatchSessionId: session.id,
            status: 'PENDING',
            deliveryStatus: 'PERSISTED',
            offeredAt: now,
            sentAt: null,
            expiresAt: null,
            respondedAt: null,
            withdrawnAt: null,
            rejectionReason: null,
            deliveryAttemptedAt: null,
            deliveredAt: null,
            acknowledgedAt: null,
          },
        })
      : await tx.rideOffer.create({
          data: {
            rideId: input.ride.id,
            driverProfileId: profile.id,
            dispatchSessionId: session.id,
            status: 'PENDING',
            deliveryStatus: 'PERSISTED',
            offeredAt: now,
          },
        });

    let attempt;
    try {
      attempt = await tx.dispatchAttempt.create({
        data: {
          dispatchSessionId: session.id,
          rideId: input.ride.id,
          driverProfileId: profile.id,
          offerId: offer.id,
          status: 'PENDING',
          searchRound: session.searchRound,
          distanceKm: Number.isFinite(input.candidate.distanceKm)
            ? Math.round(input.candidate.distanceKm * 100) / 100
            : null,
          metadata: {
            etaSeconds: input.candidate.etaSeconds,
            rankingMode: dispatchConfig.rankingMode,
          },
        },
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        return null;
      }
      throw err;
    }

    const transitioned = await transitionSession(
      tx,
      { id: session.id, rideId: session.rideId, status: session.status },
      'OFFER_SENT',
      {
        reason: 'Dispatch offer persisted',
        actorRole: 'DISPATCH',
        correlationId: input.correlationId ?? null,
        action: 'OFFER_CREATED',
        offerId: offer.id,
        attemptId: attempt.id,
        nextActionAt: null,
        metadata: { driverProfileId: profile.id, searchRound: session.searchRound },
      },
    );
    if (!transitioned) {
      throw DispatchErrors.conflict('Dispatch session changed while creating an offer.');
    }

    await enqueueDispatchEvent(tx, {
      eventType: 'DRIVER_OFFER_CREATED',
      rideId: input.ride.id,
      sessionId: session.id,
      offerId: offer.id,
      driverProfileId: profile.id,
      idempotencyKey: `driver.offer.created:${attempt.id}`,
      payload: {
        version: 1,
        timestamp: now.toISOString(),
        correlationId: input.correlationId ?? null,
        rideId: input.ride.id,
        sessionId: session.id,
        offerId: offer.id,
        attemptId: attempt.id,
        driverProfileId: profile.id,
      },
      correlationId: input.correlationId ?? null,
    });

    return {
      offerId: offer.id,
      attemptId: attempt.id,
      driverProfileId: profile.id,
      driverUserId: driverUserId(profile),
    };
  });

  if (result) DispatchMetrics.increment('offersCreated');
  return result;
};

interface EmitOfferAckResult {
  attempted: boolean;
  delivered: boolean;
  acknowledged: boolean;
  failed: boolean;
}

const emitDriverOfferSocket = async (
  driverProfileId: string,
  payload: SerializedDispatchOffer,
): Promise<EmitOfferAckResult> => {
  const io = NotificationService.getIo();
  if (!io) return { attempted: false, delivered: false, acknowledged: false, failed: true };

  const room = driverDispatchRoom(driverProfileId);
  type Emitter = {
    in: (room: string) => { fetchSockets: () => Promise<unknown[]> };
    to: (room: string) => {
      timeout: (ms: number) => {
        emit: (
          event: string,
          data: unknown,
          cb?: (err: Error | null, response?: unknown) => void,
        ) => void;
      };
    };
  };
  const server = io as unknown as Emitter;
  // Asked across every API instance: the Driver's socket is rarely in this process when the
  // worker is the one offering. Unknown (no answer in time) still sends.
  const roomSize = await server
    .in(room)
    .fetchSockets()
    .then((sockets) => sockets.length)
    .catch(() => null);
  if (roomSize === 0) {
    return { attempted: true, delivered: false, acknowledged: false, failed: true };
  }

  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: EmitOfferAckResult): void => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    const timer = setTimeout(() => {
      finish({ attempted: true, delivered: true, acknowledged: false, failed: false });
    }, 3_000);
    try {
      server
        .to(room)
        .timeout(3_000)
        .emit('driver_offer', payload, (err: Error | null, response?: unknown) => {
          clearTimeout(timer);
          if (err) {
            finish({ attempted: true, delivered: true, acknowledged: false, failed: false });
            return;
          }
          const ack =
            typeof response === 'object' && response !== null
              ? (response as { acknowledged?: boolean }).acknowledged !== false
              : true;
          finish({ attempted: true, delivered: true, acknowledged: ack, failed: false });
        });
    } catch {
      clearTimeout(timer);
      finish({ attempted: true, delivered: false, acknowledged: false, failed: true });
    }
  });
};

export const deliverDispatchOffer = async (
  offerId: string,
  options: { now?: Date; correlationId?: string | null } = {},
): Promise<SerializedDispatchOffer | null> => {
  const dispatchConfig = await loadDispatchConfig();
  const offer = await prisma.rideOffer.findUnique({
    where: { id: offerId },
    include: {
      ride: true,
      driverProfile: { select: { userId: true } },
      dispatchSession: true,
      attempts: { orderBy: { createdAt: 'desc' }, take: 1 },
    },
  });
  if (!offer) return null;
  if (offer.status !== 'PENDING') {
    return serializeOfferForDriver(offer, offer.ride, dispatchConfig.offerDisclosure);
  }

  const now = options.now ?? new Date();
  const payload = serializeOfferForDriver(offer, offer.ride, dispatchConfig.offerDisclosure);
  const delivery = await emitDriverOfferSocket(offer.driverProfileId, payload);

  const expiresAt = new Date(now.getTime() + dispatchConfig.offerTimeoutSeconds * 1_000);
  const deliveryStatus = delivery.acknowledged
    ? 'ACKNOWLEDGED'
    : delivery.delivered
      ? 'DELIVERED'
      : delivery.failed
        ? 'DELIVERY_FAILED'
        : 'DELIVERY_ATTEMPTED';

  const updated = await prisma.$transaction(async (tx) => {
    const changed = await tx.rideOffer.updateMany({
      where: { id: offer.id, status: 'PENDING' },
      data: {
        status: 'SENT',
        sentAt: now,
        expiresAt,
        deliveryStatus,
        deliveryAttemptedAt: delivery.attempted ? now : null,
        deliveredAt: delivery.delivered ? now : null,
        acknowledgedAt: delivery.acknowledged ? now : null,
      },
    });
    if (changed.count === 0) return null;

    if (offer.dispatchSessionId) {
      await tx.dispatchAttempt.updateMany({
        where: { offerId: offer.id, status: 'PENDING' },
        data: { status: 'SENT', sentAt: now, expiresAt },
      });

      const session = await tx.dispatchSession.findUnique({
        where: { id: offer.dispatchSessionId },
      });
      if (session && ['PENDING', 'SEARCHING', 'OFFER_SENT'].includes(session.status)) {
        await transitionSession(tx, session, 'WAITING_FOR_RESPONSE', {
          reason: 'Offer delivered; waiting for Driver response',
          actorRole: 'DISPATCH',
          correlationId: options.correlationId ?? null,
          action: 'OFFER_SENT',
          offerId: offer.id,
          attemptId: offer.attempts[0]?.id ?? null,
          nextActionAt: expiresAt,
        });
      }

      await recordDispatchHistory(tx, {
        dispatchSessionId: offer.dispatchSessionId,
        rideId: offer.rideId,
        attemptId: offer.attempts[0]?.id ?? null,
        offerId: offer.id,
        action: 'OFFER_SENT',
        fromStatus: 'PENDING',
        toStatus: 'SENT',
        actorRole: 'DISPATCH',
        reason: `Offer delivery ${deliveryStatus}`,
        metadata: { deliveryStatus, expiresAt: expiresAt.toISOString() },
        correlationId: options.correlationId ?? null,
      });

      await enqueueDispatchEvent(tx, {
        eventType: 'DRIVER_OFFER_SENT',
        rideId: offer.rideId,
        sessionId: offer.dispatchSessionId,
        offerId: offer.id,
        driverProfileId: offer.driverProfileId,
        idempotencyKey: `driver.offer.sent:${offer.id}`,
        payload: {
          version: 1,
          timestamp: now.toISOString(),
          correlationId: options.correlationId ?? null,
          rideId: offer.rideId,
          sessionId: offer.dispatchSessionId,
          offerId: offer.id,
          driverProfileId: offer.driverProfileId,
          expiresAt: expiresAt.toISOString(),
          deliveryStatus,
        },
        correlationId: options.correlationId ?? null,
      });
    }

    return tx.rideOffer.findUnique({ where: { id: offer.id }, include: { ride: true } });
  });

  if (!updated) return null;

  DispatchMetrics.increment('offersSent');
  if (delivery.failed) DispatchMetrics.increment('offerDeliveryFailures');

  const ttl = Math.max(
    dispatchConfig.reservationTtlSeconds,
    dispatchConfig.offerTimeoutSeconds + dispatchConfig.reservationGraceSeconds,
  );
  try {
    await Promise.all([
      DispatchRedis.setOffer(
        offer.id,
        offer.driverProfileId,
        { rideId: offer.rideId, expiresAt: expiresAt.toISOString() },
        ttl,
      ),
      offer.dispatchSessionId
        ? DispatchRedis.setRideSession(offer.rideId, offer.dispatchSessionId, ttl)
        : Promise.resolve(),
    ]);
  } catch (err) {
    logDispatch('warn', {
      operation: 'redis:reserve_offer',
      rideId: offer.rideId,
      offerId: offer.id,
      code: 'DISPATCH_REDIS_UNAVAILABLE',
      metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
    });
  }

  const driverUser = driverUserId(offer.driverProfile);
  const channels: Array<'IN_APP' | 'WEBSOCKET' | 'PUSH'> = dispatchConfig.pushFallbackEnabled
    ? ['IN_APP', 'WEBSOCKET', 'PUSH']
    : ['IN_APP', 'WEBSOCKET'];
  void NotificationService.dispatch(
    {
      userId: driverUser,
      type: NotificationType.RIDE_REQUEST,
      title: 'New ride request',
      message: `Pickup: ${offer.ride.pickupAddress}`,
      urgentUntil: expiresAt,
      data: {
        offerId: offer.id,
        rideId: offer.rideId,
        expiresAt: expiresAt.toISOString(),
        vehicleType: offer.ride.vehicleType,
        pickupAddress: offer.ride.pickupAddress,
      },
    },
    channels,
  ).catch(logNotificationFailure('dispatch-offer-sent'));

  void flushDispatchEvents({ rideId: offer.rideId }).catch(() => undefined);
  logDispatch('info', {
    operation: 'deliver_offer',
    rideId: offer.rideId,
    sessionId: offer.dispatchSessionId,
    offerId: offer.id,
    driverProfileId: offer.driverProfileId,
    correlationId: options.correlationId,
    newStatus: 'SENT',
    metadata: { deliveryStatus },
  });
  return serializeOfferForDriver(updated, updated.ride, dispatchConfig.offerDisclosure);
};

export const listOwnActiveDispatchOffers = async (
  driverUserId: string,
): Promise<SerializedDispatchOffer[]> => {
  const dispatchConfig = await loadDispatchConfig();
  const profile = await activeDriverProfile(driverUserId);
  const now = new Date();
  const offers = await prisma.rideOffer.findMany({
    where: {
      driverProfileId: profile.id,
      status: { in: ['PENDING', 'SENT'] },
      OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
    },
    include: { ride: true },
    orderBy: { offeredAt: 'desc' },
  });
  return offers.map((offer) =>
    serializeOfferForDriver(offer, offer.ride, dispatchConfig.offerDisclosure),
  );
};

const findOfferForDriver = async (input: {
  driverUserId: string;
  offerId?: string;
  rideId?: string;
}) => {
  const profile = await activeDriverProfile(input.driverUserId);
  const include = {
    ride: true,
    driverProfile: { select: { userId: true } },
    dispatchSession: true,
    attempts: { orderBy: { createdAt: 'desc' as const }, take: 1 },
  };
  if (input.offerId) {
    const offer = await prisma.rideOffer.findUnique({
      where: { id: input.offerId },
      include,
    });
    if (!offer) throw DispatchErrors.offerNotFound();
    if (offer.driverProfileId !== profile.id) throw DispatchErrors.offerNotOwned();
    return { profile, offer };
  }
  if (input.rideId) {
    const ride = await prisma.ride.findUnique({
      where: { id: input.rideId },
      select: { id: true, status: true, driverProfileId: true, isDeleted: true },
    });
    if (!ride || ride.isDeleted) throw RideErrors.notFound(input.rideId);
    // Takeover / terminal-state errors take precedence even when the compatibility caller never
    // held an offer row, so a second Driver always gets the clear RIDE_ALREADY_ASSIGNED boundary.
    if (
      ride.driverProfileId &&
      ride.driverProfileId !== profile.id &&
      ['DRIVER_ASSIGNED', 'DRIVER_ARRIVING', 'DRIVER_ARRIVED', 'ACCEPTED'].includes(ride.status)
    ) {
      throw RideErrors.alreadyAssigned();
    }
    if (
      ['CANCELLED', 'NO_DRIVER_FOUND', 'EXPIRED', 'COMPLETED', 'IN_PROGRESS'].includes(ride.status)
    ) {
      throw RideErrors.invalidStatus(ride.status, 'accept');
    }
    const offer = await prisma.rideOffer.findFirst({
      where: { rideId: input.rideId, driverProfileId: profile.id },
      include,
    });
    if (!offer) throw RideErrors.accessDenied('This ride was not offered to you.');
    return { profile, offer };
  }
  throw DispatchErrors.offerNotFound();
};

const assertRideAcceptable = (ride: Ride): void => {
  if (ride.driverProfileId) {
    // The caller owns the offer; the takeover distinction is handled below by assignDriver, but a
    // cancelled/terminal Ride must always be rejected with the Part 13 invalid-status code.
  }
  if (
    ['CANCELLED', 'NO_DRIVER_FOUND', 'EXPIRED', 'COMPLETED', 'IN_PROGRESS'].includes(ride.status)
  ) {
    throw RideErrors.invalidStatus(ride.status, 'accept');
  }
  if (!['SEARCHING', 'REQUESTED'].includes(ride.status)) {
    // DRIVER_ASSIGNED / DRIVER_ARRIVING / DRIVER_ARRIVED / ACCEPTED: never a normal accept.
    throw RideErrors.alreadyAssigned();
  }
};

export const expireDispatchOffer = async (
  offerId: string,
  options: { now?: Date; correlationId?: string | null } = {},
): Promise<{
  expired: boolean;
  rideId: string | null;
  sessionId: string | null;
}> => {
  const now = options.now ?? new Date();
  const result = await prisma.$transaction(async (tx) => {
    const offer = await tx.rideOffer.findUnique({
      where: { id: offerId },
      include: { attempts: { orderBy: { createdAt: 'desc' }, take: 1 } },
    });
    if (!offer) return { expired: false, rideId: null, sessionId: null };
    if (
      !['PENDING', 'SENT'].includes(offer.status) ||
      offer.expiresAt === null ||
      offer.expiresAt.getTime() > now.getTime()
    ) {
      return { expired: false, rideId: offer.rideId, sessionId: offer.dispatchSessionId };
    }

    const changed = await tx.rideOffer.updateMany({
      where: { id: offer.id, status: { in: ['PENDING', 'SENT'] }, expiresAt: { lte: now } },
      data: {
        status: 'TIMED_OUT',
        respondedAt: now,
        rejectionReason: 'Offer timed out',
      },
    });
    if (changed.count === 0) {
      return { expired: false, rideId: offer.rideId, sessionId: offer.dispatchSessionId };
    }

    await tx.dispatchAttempt.updateMany({
      where: { offerId: offer.id, status: { in: ['PENDING', 'SENT'] } },
      data: { status: 'TIMED_OUT', respondedAt: now, rejectionReason: 'Offer timed out' },
    });

    const sessionId = offer.dispatchSessionId;
    if (offer.dispatchSessionId) {
      const session = await tx.dispatchSession.findUnique({
        where: { id: offer.dispatchSessionId },
      });
      if (session && ACTIVE_DISPATCH_SESSION_STATUSES.includes(session.status)) {
        await recordDispatchHistory(tx, {
          dispatchSessionId: session.id,
          rideId: offer.rideId,
          attemptId: offer.attempts[0]?.id ?? null,
          offerId: offer.id,
          action: 'OFFER_TIMED_OUT',
          fromStatus: offer.status,
          toStatus: 'TIMED_OUT',
          actorRole: 'SYSTEM',
          reason: 'Offer timed out',
          correlationId: options.correlationId ?? null,
        });
        await enqueueDispatchEvent(tx, {
          eventType: 'DRIVER_OFFER_EXPIRED',
          rideId: offer.rideId,
          sessionId: session.id,
          offerId: offer.id,
          driverProfileId: offer.driverProfileId,
          idempotencyKey: `driver.offer.expired:${offer.id}`,
          payload: {
            version: 1,
            timestamp: now.toISOString(),
            correlationId: options.correlationId ?? null,
            rideId: offer.rideId,
            sessionId: session.id,
            offerId: offer.id,
            driverProfileId: offer.driverProfileId,
            reason: 'TIMED_OUT',
          },
          correlationId: options.correlationId ?? null,
        });

        const remaining = await tx.rideOffer.count({
          where: {
            dispatchSessionId: session.id,
            status: { in: ['PENDING', 'SENT'] },
            OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
          },
        });
        if (remaining === 0) {
          await transitionSession(tx, session, 'SEARCHING', {
            reason: 'Offer timed out; continuing dispatch',
            actorRole: 'SYSTEM',
            correlationId: options.correlationId ?? null,
            action: 'OFFER_TIMEOUT',
            offerId: offer.id,
            attemptId: offer.attempts[0]?.id ?? null,
            nextActionAt: now,
          });
        }
      }
    }

    await tx.dispatchSession.updateMany({
      where: { id: sessionId ?? undefined },
      data: { lastActionAt: now },
    });

    return { expired: true, rideId: offer.rideId, sessionId };
  });

  if (result.expired) {
    DispatchMetrics.increment('offersTimedOut');
    DispatchMetrics.increment('reservationCleanups');
    try {
      await DispatchRedis.clearOffer(offerId);
    } catch {
      // Best effort; expiredAt/status is the durable source of truth.
    }
    if (result.rideId) void flushDispatchEvents({ rideId: result.rideId }).catch(() => undefined);
  }
  return result;
};

export const recoverPendingDispatchOffers = async (
  options: { limit?: number; olderThanSeconds?: number } = {},
): Promise<string[]> => {
  const cutoff = new Date(Date.now() - (options.olderThanSeconds ?? 0) * 1_000);
  const pending = await prisma.rideOffer.findMany({
    where: { status: 'PENDING', offeredAt: { lte: cutoff } },
    orderBy: { offeredAt: 'asc' },
    take: options.limit ?? 100,
    select: { id: true },
  });
  for (const offer of pending) {
    await deliverDispatchOffer(offer.id).catch((err: unknown) => {
      DispatchMetrics.increment('offerDeliveryFailures');
      logDispatch('error', {
        operation: 'recover_pending_offer',
        offerId: offer.id,
        code: 'OFFER_DELIVERY_FAILED',
        metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
      });
    });
  }
  return pending.map((offer) => offer.id);
};

export const expireDueDispatchOffers = async (
  options: { now?: Date; limit?: number } = {},
): Promise<{ expiredOfferIds: string[]; rideIds: string[] }> => {
  const now = options.now ?? new Date();
  const due = await prisma.rideOffer.findMany({
    where: {
      status: { in: ['PENDING', 'SENT'] },
      expiresAt: { not: null, lte: now },
    },
    orderBy: { expiresAt: 'asc' },
    take: options.limit ?? 100,
    select: { id: true },
  });
  const expiredOfferIds: string[] = [];
  const rideIds = new Set<string>();
  for (const offer of due) {
    const result = await expireDispatchOffer(offer.id, { now });
    if (result.expired) expiredOfferIds.push(offer.id);
    if (result.rideId) rideIds.add(result.rideId);
  }
  return { expiredOfferIds, rideIds: [...rideIds] };
};

export const acceptDispatchOffer = async (input: {
  driverUserId: string;
  offerId?: string;
  rideId?: string;
  correlationId?: string | null;
}): Promise<{ ride: Ride; offer: SerializedDispatchOffer | null; alreadyAccepted: boolean }> => {
  const dispatchConfig = await loadDispatchConfig();
  const { profile, offer } = await findOfferForDriver(input);

  if (offer.status === 'ACCEPTED' && offer.ride.driverProfileId === profile.id) {
    return {
      ride: offer.ride,
      offer: serializeOfferForDriver(offer, offer.ride, dispatchConfig.offerDisclosure),
      alreadyAccepted: true,
    };
  }

  if (
    offer.ride.driverProfileId === profile.id &&
    ['DRIVER_ASSIGNED', 'DRIVER_ARRIVING', 'DRIVER_ARRIVED', 'ACCEPTED'].includes(offer.ride.status)
  ) {
    return {
      ride: offer.ride,
      offer: serializeOfferForDriver(offer, offer.ride, dispatchConfig.offerDisclosure),
      alreadyAccepted: true,
    };
  }

  // If the Ride was already assigned to another Driver, reject with the Part 13 takeover error
  // before inspecting offer state, and never mutate the Ride or assignment.
  if (
    offer.ride.driverProfileId &&
    offer.ride.driverProfileId !== profile.id &&
    ['DRIVER_ASSIGNED', 'DRIVER_ARRIVING', 'DRIVER_ARRIVED', 'ACCEPTED'].includes(offer.ride.status)
  ) {
    DispatchMetrics.increment('assignmentFailures');
    throw RideErrors.alreadyAssigned();
  }

  assertRideAcceptable(offer.ride);

  let currentOffer = offer;
  if (currentOffer.status === 'PENDING') {
    await deliverDispatchOffer(currentOffer.id, { correlationId: input.correlationId });
    const reloaded = await prisma.rideOffer.findUnique({
      where: { id: currentOffer.id },
      include: {
        ride: true,
        driverProfile: { select: { userId: true } },
        dispatchSession: true,
        attempts: { orderBy: { createdAt: 'desc' }, take: 1 },
      },
    });
    if (!reloaded) throw DispatchErrors.offerNotFound();
    currentOffer = reloaded;
  }

  if (currentOffer.status === 'TIMED_OUT' || currentOffer.status === 'FAILED') {
    throw DispatchErrors.offerExpired();
  }
  if (currentOffer.status !== 'SENT') {
    if (currentOffer.status === 'ACCEPTED') {
      return {
        ride: currentOffer.ride,
        offer: serializeOfferForDriver(
          currentOffer,
          currentOffer.ride,
          dispatchConfig.offerDisclosure,
        ),
        alreadyAccepted: true,
      };
    }
    throw DispatchErrors.offerNotAcceptable();
  }
  if (currentOffer.expiresAt === null || currentOffer.expiresAt.getTime() <= Date.now()) {
    await expireDispatchOffer(currentOffer.id, { correlationId: input.correlationId });
    DispatchMetrics.increment('assignmentFailures');
    throw DispatchErrors.offerExpired();
  }

  let assignment;
  try {
    assignment = await assignDriver({
      rideId: currentOffer.rideId,
      driverUserId: input.driverUserId,
      actor: { id: input.driverUserId, role: 'DRIVER' },
      source: 'DISPATCH',
      requireOffer: true,
      requireAvailable: true,
      reason: 'Driver accepted the dispatch offer',
      correlationId: input.correlationId ?? undefined,
    });
  } catch (err) {
    DispatchMetrics.increment('assignmentFailures');
    throw err;
  }

  await syncDispatchAfterAssignment({
    rideId: currentOffer.rideId,
    winningDriverProfileId: profile.id,
    correlationId: input.correlationId ?? null,
    actorId: input.driverUserId,
    actorRole: 'DRIVER',
  });

  const acceptedOffer = await prisma.rideOffer.findUnique({
    where: { id: currentOffer.id },
  });
  const ride = await prisma.ride.findUniqueOrThrow({ where: { id: currentOffer.rideId } });
  if (assignment.assignmentId) {
    const searchStartedAt = currentOffer.ride.searchStartedAt ?? currentOffer.ride.requestedAt;
    DispatchMetrics.observeAcceptanceTime(Date.now() - new Date(searchStartedAt).getTime());
  }
  logDispatch('info', {
    operation: 'accept_offer',
    rideId: ride.id,
    sessionId: acceptedOffer?.dispatchSessionId ?? currentOffer.dispatchSessionId,
    offerId: currentOffer.id,
    driverProfileId: profile.id,
    correlationId: input.correlationId,
    newStatus: 'ACCEPTED',
  });

  return {
    ride,
    offer: acceptedOffer
      ? serializeOfferForDriver(acceptedOffer, ride, dispatchConfig.offerDisclosure)
      : serializeOfferForDriver(currentOffer, ride, dispatchConfig.offerDisclosure),
    alreadyAccepted: false,
  };
};

export const rejectDispatchOffer = async (input: {
  driverUserId: string;
  offerId: string;
  rejectionReason?: string | null;
  correlationId?: string | null;
}): Promise<{
  offer: SerializedDispatchOffer;
  rideId: string;
  alreadyRejected: boolean;
}> => {
  const dispatchConfig = await loadDispatchConfig();
  const { profile, offer } = await findOfferForDriver({
    driverUserId: input.driverUserId,
    offerId: input.offerId,
  });

  if (offer.status === 'REJECTED') {
    return {
      offer: serializeOfferForDriver(offer, offer.ride, dispatchConfig.offerDisclosure),
      rideId: offer.rideId,
      alreadyRejected: true,
    };
  }
  if (offer.status === 'ACCEPTED') {
    throw DispatchErrors.offerAlreadyResponded('This offer was already accepted.');
  }
  if (!['PENDING', 'SENT'].includes(offer.status)) {
    if (offer.status === 'TIMED_OUT') throw DispatchErrors.offerExpired();
    throw DispatchErrors.offerNotAcceptable();
  }
  if (offer.expiresAt && offer.expiresAt.getTime() <= Date.now()) {
    await expireDispatchOffer(offer.id, { correlationId: input.correlationId });
    throw DispatchErrors.offerExpired();
  }

  const now = new Date();
  const updated = await prisma.$transaction(async (tx) => {
    const changed = await tx.rideOffer.updateMany({
      where: { id: offer.id, status: { in: ['PENDING', 'SENT'] } },
      data: {
        status: 'REJECTED',
        respondedAt: now,
        rejectionReason: input.rejectionReason?.trim() || null,
      },
    });
    if (changed.count === 0) return null;

    await tx.dispatchAttempt.updateMany({
      where: { offerId: offer.id, status: { in: ['PENDING', 'SENT'] } },
      data: {
        status: 'REJECTED',
        respondedAt: now,
        rejectionReason: input.rejectionReason?.trim() || null,
      },
    });

    if (offer.dispatchSessionId) {
      await recordDispatchHistory(tx, {
        dispatchSessionId: offer.dispatchSessionId,
        rideId: offer.rideId,
        attemptId: offer.attempts[0]?.id ?? null,
        offerId: offer.id,
        action: 'OFFER_REJECTED',
        fromStatus: offer.status,
        toStatus: 'REJECTED',
        actorId: input.driverUserId,
        actorRole: 'DRIVER',
        reason: input.rejectionReason?.trim() || 'Driver rejected the offer',
        correlationId: input.correlationId ?? null,
      });
      await enqueueDispatchEvent(tx, {
        eventType: 'DRIVER_OFFER_REJECTED',
        rideId: offer.rideId,
        sessionId: offer.dispatchSessionId,
        offerId: offer.id,
        driverProfileId: profile.id,
        idempotencyKey: `driver.offer.rejected:${offer.id}`,
        payload: {
          version: 1,
          timestamp: now.toISOString(),
          correlationId: input.correlationId ?? null,
          rideId: offer.rideId,
          sessionId: offer.dispatchSessionId,
          offerId: offer.id,
          driverProfileId: profile.id,
          rejectionReason: input.rejectionReason?.trim() || null,
        },
        correlationId: input.correlationId ?? null,
      });

      const session = await tx.dispatchSession.findUnique({
        where: { id: offer.dispatchSessionId },
      });
      const remaining = await tx.rideOffer.count({
        where: {
          dispatchSessionId: offer.dispatchSessionId,
          status: { in: ['PENDING', 'SENT'] },
          OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
        },
      });
      if (session && ACTIVE_DISPATCH_SESSION_STATUSES.includes(session.status) && remaining === 0) {
        await transitionSession(tx, session, 'SEARCHING', {
          reason: 'Driver rejected the offer; continuing dispatch',
          actorRole: 'SYSTEM',
          correlationId: input.correlationId ?? null,
          action: 'OFFER_REJECTED',
          offerId: offer.id,
          attemptId: offer.attempts[0]?.id ?? null,
          nextActionAt: now,
        });
      }
    }

    return tx.rideOffer.findUnique({ where: { id: offer.id }, include: { ride: true } });
  });

  if (!updated) {
    const latest = await prisma.rideOffer.findUnique({
      where: { id: offer.id },
      include: { ride: true },
    });
    if (latest?.status === 'REJECTED') {
      return {
        offer: serializeOfferForDriver(latest, latest.ride, dispatchConfig.offerDisclosure),
        rideId: latest.rideId,
        alreadyRejected: true,
      };
    }
    throw DispatchErrors.conflict();
  }

  DispatchMetrics.increment('offersRejected');
  try {
    await DispatchRedis.clearOffer(offer.id, offer.driverProfileId);
  } catch {
    // Best effort.
  }
  void flushDispatchEvents({ rideId: offer.rideId }).catch(() => undefined);
  return {
    offer: serializeOfferForDriver(updated, updated.ride, dispatchConfig.offerDisclosure),
    rideId: offer.rideId,
    alreadyRejected: false,
  };
};

export const getOrCreateOfferForReassignment = (offerId: string) =>
  prisma.rideOffer.findUnique({
    where: { id: offerId },
    include: {
      ride: true,
      driverProfile: { select: { userId: true } },
      dispatchSession: true,
    },
  });

export const isActiveSessionStatus = (status: string): boolean =>
  ACTIVE_DISPATCH_SESSION_STATUSES.includes(status as never);

export const computeInitialSessionRadius = async (round = 1): Promise<number> =>
  computeRadiusForRound(round, await loadDispatchConfig());

export type { DispatchAttemptStatus, Db, SerializedDispatchOffer as OfferView };
