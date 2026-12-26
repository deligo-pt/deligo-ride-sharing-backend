import { EligibilityService } from '../driver/eligibility.service';
import { releaseRidesOfIneligibleDrivers } from '../ride/ride.suspension.service';
import { DispatchLocationIntegration } from '../dispatch/dispatch.location.integration';
import { LocationTrackingService } from '../location/location.tracking.service';
import { PricingFinalFareService } from '../pricing/pricing.final.service';
import { PaymentService } from '../payment/payment.service';
import { WalletIntegrationService } from '../wallet/wallet.integration.service';
import { EarningIntegrationService } from '../earning/earning.integration.service';
import { EARNING_EVENT_NAMES } from '../earning/earning.constant';
import { OperatorFinanceIntegrationService } from '../operator-finance/operator-finance.integration.service';
import { PAYMENT_EVENT_NAMES } from '../payment/payment.constant';
import { PRICING_EVENT_NAMES } from '../pricing/pricing.constants';
import { RidePrepaymentService } from '../ride/ride.prepayment.service';
import { CancellationRefundIntegrationService } from '../cancellation-refund/cancellation-refund.integration.service';
import { CANCELLATION_EVENTS } from '../cancellation-refund/cancellation-refund.constant';
import { registerInstructionHandler } from '../cancellation-refund/instruction.service';
import { asDriverId } from '../../types/identity';
import { subscribeDomainEvent, type DomainEventEnvelope } from './outbox.relay';

/** The platform's own consumers of its domain events. Each re-reads state before acting. */

const payloadOf = (event: DomainEventEnvelope): Record<string, unknown> =>
  (event.payload ?? {}) as Record<string, unknown>;

const driverIdOf = (event: DomainEventEnvelope): string | null => {
  const payload = payloadOf(event);
  if (typeof payload.driverId === 'string') return payload.driverId;
  if (typeof payload.driverProfileId === 'string') return payload.driverProfileId;
  return null;
};

/**
 * Part 9 recalculates on every account change, whichever path made it (a User cascade and a role
 * revocation are database triggers, so no service call announces them).
 */
const onDriverAccountStatusChanged = async (event: DomainEventEnvelope): Promise<void> => {
  const driverId = driverIdOf(event);
  if (!driverId) return;
  await EligibilityService.observeDriverByProfileId(driverId, 'USER_STATUS_CHANGE');
  await releaseRidesOfIneligibleDrivers([driverId]);
  await LocationTrackingService.handleDriverAvailabilityChanged(driverId);
};

/** Documents, licences, Vehicle and Operator standing all reach the Driver as eligibility. */
const onDriverEligibilityChanged = async (event: DomainEventEnvelope): Promise<void> => {
  const driverId = driverIdOf(event);
  if (!driverId) return;
  await releaseRidesOfIneligibleDrivers([driverId]);
  await LocationTrackingService.handleDriverAvailabilityChanged(driverId);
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
  const driverId = driverIdOf(event);
  if (!driverId) return;
  await DispatchLocationIntegration.onDriverLocationStale(asDriverId(driverId));
};

/**
 * Part 15 §4.7 — when Part 14 marks a Driver offline, the online tracking cache is invalidated and
 * the latest state is marked stale only if the Driver has no active Ride. An active Ride keeps
 * receiving required location updates even while the Driver is offline for new dispatch.
 */
const onDriverAvailabilityChanged = async (event: DomainEventEnvelope): Promise<void> => {
  const driverId = driverIdOf(event);
  if (!driverId) return;
  await LocationTrackingService.handleDriverAvailabilityChanged(driverId);
};

/** Part 16 consumes `ride.completed` as an idempotent final-fare safeguard/recovery trigger. */
const onRideCompletedPricing = async (event: DomainEventEnvelope): Promise<void> => {
  const payload = payloadOf(event);
  const rideId = typeof payload.rideId === 'string' ? payload.rideId : event.aggregateId;
  if (!rideId) return;
  await PricingFinalFareService.handleRideCompletedEvent(rideId);
};

/** Part 17 consumes `ride.completed` and `fare.final.calculated` for post-ride capture/collection. */
const onRideCompletedPayment = async (event: DomainEventEnvelope): Promise<void> => {
  const payload = payloadOf(event);
  const rideId = typeof payload.rideId === 'string' ? payload.rideId : event.aggregateId;
  if (!rideId) return;
  await PaymentService.handleRideCompletedEvent(rideId);
};

const onFinalFareCalculatedPayment = async (event: DomainEventEnvelope): Promise<void> => {
  await PaymentService.handleFinalFareEvent(payloadOf(event));
};

/** Part 18 consumes Part 17 payment outcomes (top-ups, split payments) and Part 21 wallet refunds. */
const onPaymentConfirmedWallet = async (event: DomainEventEnvelope): Promise<void> => {
  await WalletIntegrationService.onPaymentConfirmed(payloadOf(event));
};

const onPaymentFailedWallet = async (event: DomainEventEnvelope): Promise<void> => {
  await WalletIntegrationService.onPaymentFailed(event.eventName, payloadOf(event));
};

const onRefundRequestedWallet = async (event: DomainEventEnvelope): Promise<void> => {
  await WalletIntegrationService.onRefundRequested(event.eventId, payloadOf(event));
};

const onRideFareFinalWallet = async (event: DomainEventEnvelope): Promise<void> => {
  await WalletIntegrationService.onRideFareFinal(payloadOf(event), event.aggregateId);
};

/** Prepaid-only: the Driver search starts once the Ride is paid for. */
const onPaymentSecuredRide = async (event: DomainEventEnvelope): Promise<void> => {
  await RidePrepaymentService.onPaymentSecured(payloadOf(event));
};

/** Part 21 settles a Ride that ended without a trip, and follows the refunds Part 17 executes. */
const onRideEndedOrPaid = async (event: DomainEventEnvelope): Promise<void> => {
  await CancellationRefundIntegrationService.onRideEndedOrPaid(payloadOf(event));
};

const onRideCompletedCancellation = async (event: DomainEventEnvelope): Promise<void> => {
  await CancellationRefundIntegrationService.onRideCompleted(payloadOf(event));
};

const onPaymentRefundResult = async (event: DomainEventEnvelope): Promise<void> => {
  await CancellationRefundIntegrationService.onPaymentRefundResult(payloadOf(event));
};

const onDriverArrivedNoShow = async (event: DomainEventEnvelope): Promise<void> => {
  await CancellationRefundIntegrationService.onDriverArrived(payloadOf(event));
};

const onCancellationRecorded = async (event: DomainEventEnvelope): Promise<void> => {
  await CancellationRefundIntegrationService.onCancellationRecorded(payloadOf(event));
};

/** Part 19 consumes Ride completion, the final fare, fare adjustments, refunds and account changes. */
const onRideCompletedEarning = async (event: DomainEventEnvelope): Promise<void> => {
  await EarningIntegrationService.onRideCompleted(payloadOf(event), event.aggregateId);
};

const onRefundSucceededEarning = async (event: DomainEventEnvelope): Promise<void> => {
  await EarningIntegrationService.onRefundSucceeded(payloadOf(event));
};

const onFareAdjustedEarning = async (event: DomainEventEnvelope): Promise<void> => {
  await EarningIntegrationService.onFareAdjusted(payloadOf(event));
};

const onDriverAccountStatusEarning = async (event: DomainEventEnvelope): Promise<void> => {
  await EarningIntegrationService.onDriverAccountStatusChanged(payloadOf(event));
};

/** Part 20 consumes Ride completion, the final fare, Driver earnings and payment changes. */
const onRideInformationOperator = async (event: DomainEventEnvelope): Promise<void> => {
  await OperatorFinanceIntegrationService.onRideInformation(payloadOf(event), event.aggregateId);
};

const onPaymentChangedOperator = async (event: DomainEventEnvelope): Promise<void> => {
  await OperatorFinanceIntegrationService.onPaymentChanged(payloadOf(event), event.aggregateId);
};

const onRefundSucceededOperator = async (event: DomainEventEnvelope): Promise<void> => {
  await OperatorFinanceIntegrationService.onRefundSucceeded(payloadOf(event));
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
  subscribeDomainEvent('ride.completed', onRideCompletedPricing);
  subscribeDomainEvent('ride.completed', onRideCompletedPayment);
  subscribeDomainEvent('fare.final.calculated', onFinalFareCalculatedPayment);
  subscribeDomainEvent('payment.captured', onPaymentConfirmedWallet);
  subscribeDomainEvent('payment.succeeded', onPaymentConfirmedWallet);
  subscribeDomainEvent('payment.failed', onPaymentFailedWallet);
  subscribeDomainEvent('payment.cancelled', onPaymentFailedWallet);
  subscribeDomainEvent('payment.expired', onPaymentFailedWallet);
  subscribeDomainEvent('refund.requested', onRefundRequestedWallet);
  subscribeDomainEvent('fare.final.calculated', onRideFareFinalWallet);
  subscribeDomainEvent('ride.completed', onRideFareFinalWallet);
  subscribeDomainEvent('ride.completed', onRideCompletedEarning);
  subscribeDomainEvent('fare.final.calculated', onRideCompletedEarning);
  subscribeDomainEvent(PAYMENT_EVENT_NAMES.REFUND_SUCCEEDED, onRefundSucceededEarning);
  subscribeDomainEvent(PRICING_EVENT_NAMES.ADJUSTED, onFareAdjustedEarning);
  for (const eventName of [
    PAYMENT_EVENT_NAMES.AUTHORIZED,
    PAYMENT_EVENT_NAMES.CAPTURED,
    PAYMENT_EVENT_NAMES.SUCCEEDED,
  ]) {
    subscribeDomainEvent(eventName, onPaymentSecuredRide);
    subscribeDomainEvent(eventName, onRideEndedOrPaid);
  }
  for (const eventName of ['ride.cancelled', 'ride.no_driver_found', 'ride.expired']) {
    subscribeDomainEvent(eventName, onRideEndedOrPaid);
  }
  subscribeDomainEvent('ride.completed', onRideCompletedCancellation);
  subscribeDomainEvent(PAYMENT_EVENT_NAMES.REFUND_SUCCEEDED, onPaymentRefundResult);
  subscribeDomainEvent(PAYMENT_EVENT_NAMES.REFUND_FAILED, onPaymentRefundResult);
  subscribeDomainEvent('ride.driver.arrived', onDriverArrivedNoShow);
  subscribeDomainEvent(CANCELLATION_EVENTS.RECORDED, onCancellationRecorded);
  registerInstructionHandler('DRIVER_EARNING', EarningIntegrationService.onCancellationInstruction);
  registerInstructionHandler(
    'OPERATOR_REVENUE',
    OperatorFinanceIntegrationService.onCancellationInstruction,
  );
  subscribeDomainEvent('driver.account.status.changed', onDriverAccountStatusEarning);
  subscribeDomainEvent('ride.completed', onRideInformationOperator);
  subscribeDomainEvent('fare.final.calculated', onRideInformationOperator);
  subscribeDomainEvent(EARNING_EVENT_NAMES.CREATED, onRideInformationOperator);
  for (const eventName of [
    PAYMENT_EVENT_NAMES.CAPTURED,
    PAYMENT_EVENT_NAMES.SUCCEEDED,
    PAYMENT_EVENT_NAMES.REFUND_SUCCEEDED,
    PAYMENT_EVENT_NAMES.DISPUTED,
  ]) {
    subscribeDomainEvent(eventName, onPaymentChangedOperator);
  }
  subscribeDomainEvent('refund.succeeded', onRefundSucceededOperator);
};
