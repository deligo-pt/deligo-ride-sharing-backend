import { Prisma } from '@prisma/client';
import prisma from '../../config/db';
import type { RideOutboxRow } from '../ride/ride.events';
import {
  cleanupRedisForRideOffers,
  syncDispatchAfterAssignment,
  syncDispatchAfterTerminal,
  syncDispatchCancellationInTx,
} from './dispatch.sync.service';
import { startDispatchForRide } from './dispatch.orchestrator.service';
import { logDispatch } from './dispatch.observability';

const CONSUMER = 'dispatch-ride-events';

const markProcessed = async (eventId: string): Promise<boolean> => {
  try {
    await prisma.domainEventInbox.create({ data: { eventId, consumer: CONSUMER } });
    return true;
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') return false;
    throw err;
  }
};

const alreadyProcessed = async (eventId: string): Promise<boolean> => {
  const existing = await prisma.domainEventInbox.findUnique({
    where: { eventId_consumer: { eventId, consumer: CONSUMER } },
    select: { id: true },
  });
  return existing !== null;
};

export const consumeRideDomainEvent = async (event: RideOutboxRow): Promise<void> => {
  if (await alreadyProcessed(event.id)) return;

  switch (event.eventType) {
    case 'RIDE_REQUESTED':
    case 'RIDE_SEARCH_STARTED': {
      const ride = await prisma.ride.findUnique({
        where: { id: event.rideId },
        select: { id: true, status: true, isDeleted: true },
      });
      if (ride && !ride.isDeleted && ride.status === 'SEARCHING') {
        await startDispatchForRide(ride.id, { correlationId: null });
      }
      break;
    }
    case 'RIDE_CANCELLED': {
      const payload = (event.payload ?? {}) as { reason?: string };
      const reason = payload.reason ?? 'Ride cancelled';
      const result = await prisma.$transaction(async (tx) => {
        const latest = await tx.rideOffer.findMany({
          where: { rideId: event.rideId },
          select: { id: true, driverProfileId: true },
        });
        const sync = await syncDispatchCancellationInTx(tx, {
          rideId: event.rideId,
          reason,
          actorRole: 'SYSTEM',
        });
        return { sync, offers: latest };
      });
      await cleanupRedisForRideOffers(
        event.rideId,
        result.offers.map((offer) => ({
          offerId: offer.id,
          driverProfileId: offer.driverProfileId,
        })),
      );
      break;
    }
    case 'RIDE_NO_DRIVER_FOUND':
    case 'RIDE_EXPIRED': {
      const payload = (event.payload ?? {}) as { reason?: string };
      const ride = await prisma.ride.findUnique({
        where: { id: event.rideId },
        select: { status: true },
      });
      await syncDispatchAfterTerminal({
        rideId: event.rideId,
        rideStatus: event.eventType === 'RIDE_EXPIRED' ? 'EXPIRED' : 'NO_DRIVER_FOUND',
        reason: payload.reason ?? null,
      });
      void ride;
      break;
    }
    case 'RIDE_DRIVER_ASSIGNED':
    case 'RIDE_DRIVER_REASSIGNED': {
      const ride = await prisma.ride.findUnique({
        where: { id: event.rideId },
        select: { id: true, driverProfileId: true },
      });
      if (ride?.driverProfileId) {
        await syncDispatchAfterAssignment({
          rideId: ride.id,
          winningDriverProfileId: ride.driverProfileId,
        });
      }
      break;
    }
    default:
      break;
  }

  await markProcessed(event.id);
  logDispatch('info', {
    operation: 'consume_ride_event',
    rideId: event.rideId,
    eventId: event.id,
    metadata: { eventType: event.eventType },
  });
};
