import prisma from '../../config/db';
import { config } from '../../config';
import { getPaymentGateway } from './gateway/payment.gateway.registry';
import type { PaymentGateway } from './gateway/payment.gateway';
import { PaymentErrors } from './payment.errors';
import { logPayment } from './payment.observability';
import { ensureProviderCustomer } from './provider-customer.service';

/** The credentials a mobile Stripe SDK needs. Returned to the owner only, never stored. */
export interface PaymentSheetView {
  paymentIntentId: string;
  clientSecret: string;
  customerId: string | null;
  ephemeralKey: string | null;
  publishableKey: string | null;
}

export interface SetupSheetView {
  setupIntentId: string;
  clientSecret: string;
  customerId: string;
  ephemeralKey: string;
  publishableKey: string | null;
}

const publishableKey = (): string | null => config.payment.stripe.publishableKey ?? null;

const ephemeralKeyFor = async (
  gateway: PaymentGateway,
  providerCustomerId: string,
  apiVersion: string | undefined,
): Promise<string | null> => {
  const key = await gateway.createEphemeralKey?.({ providerCustomerId, apiVersion });
  return key?.ok ? key.data.secret : null;
};

/**
 * Null when there is nothing for the app to confirm, or the provider cannot be reached. The app
 * may repeat its create call to ask again: that returns the same Payment and intent.
 */
const forPayment = async (
  paymentId: string,
  apiVersion?: string,
): Promise<PaymentSheetView | null> => {
  const payment = await prisma.payment.findUnique({
    where: { id: paymentId },
    select: { provider: true, status: true, providerIntentId: true, providerSessionId: true },
  });
  if (!payment || payment.status !== 'REQUIRES_ACTION') return null;
  if (!payment.providerIntentId || payment.providerSessionId) return null;
  const gateway = getPaymentGateway(payment.provider);
  if (!gateway.retrieveClientSecret) return null;
  const intent = await gateway.retrieveClientSecret(payment.providerIntentId);
  if (!intent.ok) {
    logPayment('warn', { operation: 'payment-sheet', paymentId, code: intent.error.code });
    return null;
  }
  if (!intent.data.actionable) return null;
  const customerId = intent.data.providerCustomerId;
  return {
    paymentIntentId: intent.data.intentId,
    clientSecret: intent.data.clientSecret,
    customerId,
    ephemeralKey: customerId ? await ephemeralKeyFor(gateway, customerId, apiVersion) : null,
    publishableKey: publishableKey(),
  };
};

/** A SetupIntent for saving a card natively, without charging it. */
const forCardSetup = async (userId: string, apiVersion?: string): Promise<SetupSheetView> => {
  const profile = await prisma.customerProfile.findUnique({
    where: { userId },
    select: { id: true, accountStatus: true },
  });
  if (!profile || profile.accountStatus === 'DELETED_ANONYMIZED') {
    throw PaymentErrors.customerInvalid();
  }
  const gateway = getPaymentGateway(config.payment.defaultProvider);
  if (!gateway.createSetupIntent || !gateway.createEphemeralKey) {
    throw PaymentErrors.capabilityUnsupported('native card setup');
  }
  const customer = await ensureProviderCustomer(profile.id, gateway);
  if (!customer.ok || !customer.data) {
    if (!customer.ok) {
      logPayment('warn', {
        operation: 'setup-intent-customer',
        provider: gateway.provider,
        code: customer.error.code,
        metadata: { providerCode: customer.error.providerCode },
      });
    }
    throw PaymentErrors.providerUnavailable();
  }
  const intent = await gateway.createSetupIntent({ providerCustomerId: customer.data });
  if (!intent.ok) {
    logPayment('warn', {
      operation: 'setup-intent',
      provider: gateway.provider,
      code: intent.error.code,
      metadata: { providerCode: intent.error.providerCode },
    });
    throw PaymentErrors.providerUnavailable();
  }
  const ephemeralKey = await ephemeralKeyFor(gateway, customer.data, apiVersion);
  if (!ephemeralKey) throw PaymentErrors.providerUnavailable();
  return {
    setupIntentId: intent.data.setupIntentId,
    clientSecret: intent.data.clientSecret,
    customerId: customer.data,
    ephemeralKey,
    publishableKey: publishableKey(),
  };
};

/** What the app needs to configure the SDK before any payment exists. */
const clientConfig = (): Record<string, unknown> => ({
  provider: config.payment.defaultProvider,
  publishableKey: publishableKey(),
  supportedCurrencies: config.payment.supportedCurrencies,
  nativeSheetSupported: Boolean(
    getPaymentGateway(config.payment.defaultProvider).retrieveClientSecret && publishableKey(),
  ),
});

export const PaymentSheetService = { forPayment, forCardSetup, clientConfig };
