import { EligibilityService } from '../driver/eligibility.service';
import { releaseRidesOfSuspendedDrivers, SUSPENSION_CODES } from '../ride/ride.suspension.service';
import { subscribeDomainEvent, type DomainEventEnvelope } from './outbox.relay';

/** The platform's own consumers of its domain events. Each re-reads state before acting. */

const payloadOf = (event: DomainEventEnvelope): Record<string, unknown> =>
  (event.payload ?? {}) as Record<string, unknown>;

/**
 * Part 9 recalculates on every account change, whichever path made it (a User cascade and a role
 * revocation are database triggers, so no service call announces them).
 */
const onDriverAccountStatusChanged = async (event: DomainEventEnvelope): Promise<void> => {
  const { driverId, toStatus } = payloadOf(event);
  if (typeof driverId !== 'string') return;
  await EligibilityService.observeDriverByProfileId(driverId, 'USER_STATUS_CHANGE');
  if (toStatus !== 'ACTIVE') await releaseRidesOfSuspendedDrivers([driverId]);
};

/** Vehicle and Operator suspensions reach the Driver as eligibility reasons. */
const onDriverEligibilityChanged = async (event: DomainEventEnvelope): Promise<void> => {
  const { driverId, reasonCodes } = payloadOf(event);
  if (typeof driverId !== 'string' || !Array.isArray(reasonCodes)) return;
  if (!reasonCodes.some((code) => SUSPENSION_CODES.has(String(code)))) return;
  await releaseRidesOfSuspendedDrivers([driverId]);
};

export const registerDomainEventSubscribers = (): void => {
  subscribeDomainEvent('driver.account.status.changed', onDriverAccountStatusChanged);
  subscribeDomainEvent('driver.eligibility.changed', onDriverEligibilityChanged);
};
