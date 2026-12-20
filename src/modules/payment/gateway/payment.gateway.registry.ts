import { config } from '../../../config';
import { mockPaymentGateway } from './mock-payment.gateway';
import { reduniqAdapter } from './reduniq/reduniq.adapter';
import { stripeAdapter } from './stripe/stripe.adapter';
import type { PaymentGateway } from './payment.gateway';
import { PaymentErrors } from '../payment.errors';

const gateways = new Map<string, PaymentGateway>([
  ['REDUNIQ', reduniqAdapter],
  ['STRIPE', stripeAdapter],
]);

// The mock gateway approves every payment and accepts self-signed webhooks, so it must not exist
// in a production process at all: no registration means no provider lookup can resolve to it.
if (!config.isProduction) {
  gateways.set('MOCK', mockPaymentGateway);
}

let overrideGateway: PaymentGateway | null = null;

export const registerPaymentGateway = (gateway: PaymentGateway): void => {
  if (config.isProduction && gateway.provider.toUpperCase() === 'MOCK') return;
  gateways.set(gateway.provider.toUpperCase(), gateway);
};

export const getRegisteredPaymentGateway = (provider: string): PaymentGateway | null =>
  gateways.get(provider.trim().toUpperCase()) ?? null;

export const getPaymentGateway = (provider?: string | null): PaymentGateway => {
  const key = (provider ?? config.payment.defaultProvider).trim().toUpperCase();
  if (overrideGateway && !config.isProduction) return overrideGateway;
  const gateway = gateways.get(key);
  if (!gateway) throw PaymentErrors.providerUnknown(key);
  return gateway;
};

export const getWebhookGateway = (provider: string): PaymentGateway => {
  const key = provider.trim().toUpperCase();
  if (overrideGateway && !config.isProduction && overrideGateway.provider.toUpperCase() === key) {
    return overrideGateway;
  }
  const gateway = gateways.get(key);
  if (!gateway) throw PaymentErrors.webhookUnknownProvider(key);
  return gateway;
};

export const setPaymentGatewayOverride = (gateway: PaymentGateway | null): void => {
  overrideGateway = gateway;
};

export const getPaymentGatewayOverride = (): PaymentGateway | null => overrideGateway;
