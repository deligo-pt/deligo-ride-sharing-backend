import { EligibilityService } from '../driver/eligibility.service';
import { releaseRidesOfIneligibleDrivers } from '../ride/ride.suspension.service';
import { DispatchLocationIntegration } from '../dispatch/dispatch.location.integration';
import { LocationTrackingService } from '../location/location.tracking.service';
import { asDriverId } from '../../types/identity';
import { subscribeDomainEvent, type DomainEventEnvelope } from './outbox.relay';

/** The platform's own consumers of its domain events. Each re-reads state before acting. */

const payloadOf = (event: DomainEventEnvelope): Record<string, unknown> =>
  (event.payload ?? {}) as Record<string, unknown>;

/**
 * Part 9 recalculates on every account change, whichever path made it (a User cascade and a role
 * revocation are database triggers, so no service call announces them).
 */
const onDriverAccountStatusChanged = async (event: DomainEventEnvelope): Promise<void> => {
  const { driverId } = payloadOf(event);
  if (typeof driverId !== 'string') return;
  await EligibilityService.observeDriverByProfileId(driverId, 'USER_STATUS_CHANGE');
  await releaseRidesOfIneligibleDrivers([driverId]);
};

/** Documents, licences, Vehicle and Operator standing all reach the Driver as eligibility. */
const onDriverEligibilityChanged = async (event: DomainEventEnvelope): Promise<void> => {
  const { driverId } = payloadOf(event);
  if (typeof driverId !== 'string') return;
  await releaseRidesOfIneligibleDrivers([driverId]);
};

/**
 * Part 15: the tracking session follows the authoritative Ride events. Every handler re-reads the
 * Ride and is idempotent; the lazy revocation path in the tracking service is the safety net if an
 * event is delayed.
 */
const onRideTrackingEvent = async (event: DomainEventEnvelope): Promise<void> => {
  await LocationTrackingService.syncFromRideEvent(event.eventName, payloadOf(event));
};

const onDriverLocationStale = async (event: DomainEventEnvelope): Promise<void> => {
  const { driverId } = payloadOf(event);
  if (typeof driverId !== 'string') return;
  await DispatchLocationIntegration.onDriverLocationStale(asDriverId(driverId));
};

/**
 * Part 15 §4.7 — when Part 14 marks a Driver offline, the online tracking cache is invalidated and
 * the latest state is marked stale only if the Driver has no active Ride. An active Ride keeps
 * receiving required location updates even while the Driver is offline for new dispatch.
 */
const onDriverAvailabilityChanged = async (event: DomainEventEnvelope): Promise<void> => {
  const { driverId } = payloadOf(event);
  if (typeof driverId !== 'string') return;
  await LocationTrackingService.handleDriverAvailabilityChanged(driverId);
};

export const registerDomainEventSubscribers = (): void => {
  subscribeDomainEvent('driver.account.status.changed', onDriverAccountStatusChanged);
  subscribeDomainEvent('driver.eligibility.changed', onDriverEligibilityChanged);
  subscribeDomainEvent('driver.location.stale', onDriverLocationStale);
  subscribeDomainEvent('driver.availability.changed', onDriverAvailabilityChanged);
  for (const eventName of [
    'ride.driver.assigned',
    'ride.driver.reassigned',
    'ride.started',
    'ride.completed',
    'ride.cancelled',
    'ride.no_driver_found',
    'ride.expired',
  ]) {
    subscribeDomainEvent(eventName, onRideTrackingEvent);
  }
};
