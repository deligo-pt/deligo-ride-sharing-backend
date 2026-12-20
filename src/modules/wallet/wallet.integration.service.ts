import { WalletPaymentService } from './wallet.payment.service';
import { WalletRefundService } from './wallet.refund.service';
import { WalletTopUpService } from './wallet.topup.service';

/**
 * Part 18's inbound side (ADR-004). Each handler re-reads the state it is told about, so a
 * duplicate, delayed or replayed event does nothing twice; a handler that throws makes the outbox
 * relay deliver the event again.
 */

const str = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);

/**
 * Part 17 reports a captured or succeeded payment. A top-up payment credits the wallet; the
 * external part of a split ride payment consumes the reserved wallet funds.
 */
const onPaymentConfirmed = async (payload: Record<string, unknown>): Promise<void> => {
  const paymentId = str(payload.paymentId);
  if (!paymentId) return;
  if (payload.purpose === 'WALLET_TOP_UP') {
    await WalletTopUpService.confirmFromPayment(paymentId);
    return;
  }
  const rideId = str(payload.rideId);
  if (rideId && payload.provider !== 'WALLET') {
    await WalletPaymentService.onExternalCaptured(rideId, str(payload.paymentReference));
  }
};

/** A cancelled or expired payment ends a top-up and releases the wallet part of a split payment. */
const onPaymentFailed = async (eventName: string, payload: Record<string, unknown>): Promise<void> => {
  const paymentId = str(payload.paymentId);
  if (!paymentId) return;
  const terminal = eventName === 'payment.cancelled' || eventName === 'payment.expired';
  if (payload.purpose === 'WALLET_TOP_UP') {
    await WalletTopUpService.failFromPayment(paymentId, terminal);
    return;
  }
  const rideId = str(payload.rideId);
  if (rideId && terminal && payload.provider !== 'WALLET') {
    await WalletPaymentService.onExternalFailed(rideId, eventName.replace('.', '_').toUpperCase());
  }
};

/**
 * Part 21's `refund.requested`. Only a refund destined for the wallet is Part 18's; a refund to the
 * original payment method is Part 17's (ADR-003). Payload: `customerId` (CustomerProfile.id),
 * `refundId`, `amount`, `currency`, `destination: 'WALLET'`, and one of `originalTransactionId` or
 * `rideId`.
 */
const onRefundRequested = async (eventId: string, payload: Record<string, unknown>): Promise<void> => {
  if (payload.destination !== 'WALLET') return;
  const customerId = str(payload.customerId);
  const refundReference = str(payload.refundId) ?? str(payload.refundReference);
  const amount = typeof payload.amount === 'number' ? String(payload.amount) : str(payload.amount);
  const currency = str(payload.currency);
  if (!customerId || !refundReference || !amount || !currency) return;
  await WalletRefundService.credit({
    customerId,
    amount,
    currency,
    refundReference,
    originalTransactionId: str(payload.originalTransactionId),
    rideId: str(payload.rideId),
    idempotencyKey: str(payload.idempotencyKey) ?? `refund.requested:${refundReference}`,
    reasonCode: str(payload.reasonCode),
    correlationId: eventId,
  });
};

/** Part 13/16: the ride is complete and its fare final, so a WALLET ride can be paid. */
const onRideFareFinal = async (payload: Record<string, unknown>, aggregateId: string): Promise<void> => {
  const rideId = str(payload.rideId) ?? aggregateId;
  if (!rideId) return;
  await WalletPaymentService.handleRideFareFinal(rideId);
};

export const WalletIntegrationService = {
  onPaymentConfirmed,
  onPaymentFailed,
  onRefundRequested,
  onRideFareFinal,
};
