import type {
  DispatchAttempt,
  DispatchHistory,
  DispatchSession,
  RideOffer,
} from '@prisma/client';

type SessionWithRelations = DispatchSession & {
  ride?: {
    id: string;
    rideReference: string;
    status: string;
    vehicleType: string;
    vehicleClass?: string;
    passengerCount?: number;
  } | null;
  _count?: { attempts: number; offers: number };
  attempts?: AttemptWithRelations[];
  offers?: RideOffer[];
  history?: DispatchHistory[];
};

type AttemptWithRelations = DispatchAttempt & {
  driverProfile?: { id: string; userId: string | null } | null;
  dispatchSession?: { id: string; status: string; searchRound: number } | null;
  offer?: RideOffer | null;
};

export const presentOfferAdmin = (offer: RideOffer) => ({
  id: offer.id,
  rideId: offer.rideId,
  driverProfileId: offer.driverProfileId,
  dispatchSessionId: offer.dispatchSessionId,
  status: offer.status,
  deliveryStatus: offer.deliveryStatus,
  offeredAt: offer.offeredAt,
  sentAt: offer.sentAt,
  expiresAt: offer.expiresAt,
  respondedAt: offer.respondedAt,
  withdrawnAt: offer.withdrawnAt,
  rejectionReason: offer.rejectionReason,
  deliveryAttemptedAt: offer.deliveryAttemptedAt,
  deliveredAt: offer.deliveredAt,
  acknowledgedAt: offer.acknowledgedAt,
  createdAt: offer.createdAt,
  updatedAt: offer.updatedAt,
});

export const presentAttemptAdmin = (attempt: AttemptWithRelations) => ({
  id: attempt.id,
  dispatchSessionId: attempt.dispatchSessionId,
  rideId: attempt.rideId,
  driverProfileId: attempt.driverProfileId,
  driverUserId: attempt.driverProfile?.userId ?? null,
  offerId: attempt.offerId,
  status: attempt.status,
  searchRound: attempt.searchRound,
  distanceKm: attempt.distanceKm,
  sentAt: attempt.sentAt,
  respondedAt: attempt.respondedAt,
  expiresAt: attempt.expiresAt,
  rejectionReason: attempt.rejectionReason,
  metadata: attempt.metadata,
  createdAt: attempt.createdAt,
  updatedAt: attempt.updatedAt,
  ...(attempt.offer ? { offer: presentOfferAdmin(attempt.offer) } : {}),
  ...(attempt.dispatchSession
    ? {
        dispatchSession: {
          id: attempt.dispatchSession.id,
          status: attempt.dispatchSession.status,
          searchRound: attempt.dispatchSession.searchRound,
        },
      }
    : {}),
});

export const presentHistoryAdmin = (entry: DispatchHistory) => ({
  id: entry.id,
  dispatchSessionId: entry.dispatchSessionId,
  rideId: entry.rideId,
  attemptId: entry.attemptId,
  offerId: entry.offerId,
  action: entry.action,
  fromStatus: entry.fromStatus,
  toStatus: entry.toStatus,
  actorId: entry.actorId,
  actorRole: entry.actorRole,
  reason: entry.reason,
  metadata: entry.metadata,
  correlationId: entry.correlationId,
  createdAt: entry.createdAt,
});

export const presentSessionAdmin = (session: SessionWithRelations) => ({
  id: session.id,
  rideId: session.rideId,
  status: session.status,
  searchRound: session.searchRound,
  currentRadiusKm: session.currentRadiusKm,
  startedAt: session.startedAt,
  completedAt: session.completedAt,
  failureReason: session.failureReason,
  lastActionAt: session.lastActionAt,
  nextActionAt: session.nextActionAt,
  leaseExpiresAt: session.leaseExpiresAt,
  correlationId: session.correlationId,
  restartedFromSessionId: session.restartedFromSessionId,
  previousDriverProfileId: session.previousDriverProfileId,
  metadata: session.metadata,
  createdAt: session.createdAt,
  updatedAt: session.updatedAt,
  ...(session.ride ? { ride: session.ride } : {}),
  ...(session._count
    ? { attemptCount: session._count.attempts, offerCount: session._count.offers }
    : {}),
  ...(session.attempts
    ? { attempts: session.attempts.map((attempt) => presentAttemptAdmin(attempt)) }
    : {}),
  ...(session.offers ? { offers: session.offers.map((offer) => presentOfferAdmin(offer)) } : {}),
  ...(session.history
    ? { history: session.history.map((entry) => presentHistoryAdmin(entry)) }
    : {}),
});
