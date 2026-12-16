import { EligibilityService } from '../driver/eligibility.service';
import { releaseRidesOfIneligibleDrivers } from '../ride/ride.suspension.service';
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

export const registerDomainEventSubscribers = (): void => {
  subscribeDomainEvent('driver.account.status.changed', onDriverAccountStatusChanged);
  subscribeDomainEvent('driver.eligibility.changed', onDriverEligibilityChanged);
};
