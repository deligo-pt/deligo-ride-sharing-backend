import { config } from '../../../config';
import { mockPaymentGateway } from './mock-payment.gateway';
import { reduniqAdapter } from './reduniq/reduniq.adapter';
import { stripeAdapter } from './stripe/stripe.adapter';
import type { PaymentGateway } from './payment.gateway';
import { PaymentErrors } from '../payment.errors';

const gateways = new Map<string, PaymentGateway>([
  ['REDUNIQ', reduniqAdapter],
  ['MOCK', mockPaymentGateway],
  ['STRIPE', stripeAdapter],
]);

let overrideGateway: PaymentGateway | null = null;

export const registerPaymentGateway = (gateway: PaymentGateway): void => {
  gateways.set(gateway.provider.toUpperCase(), gateway);
};

export const getRegisteredPaymentGateway = (provider: string): PaymentGateway | null =>
  gateways.get(provider.trim().toUpperCase()) ?? null;

export const getPaymentGateway = (provider?: string | null): PaymentGateway => {
  const key = (provider ?? config.payment.defaultProvider).trim().toUpperCase();
  if (overrideGateway) return overrideGateway;
  const gateway = gateways.get(key);
  if (!gateway) throw PaymentErrors.providerUnknown(key);
  return gateway;
};

export const getWebhookGateway = (provider: string): PaymentGateway => {
  const key = provider.trim().toUpperCase();
  if (overrideGateway && overrideGateway.provider.toUpperCase() === key) return overrideGateway;
  const gateway = gateways.get(key);
  if (!gateway) throw PaymentErrors.webhookUnknownProvider(key);
  return gateway;
};

export const setPaymentGatewayOverride = (gateway: PaymentGateway | null): void => {
  overrideGateway = gateway;
};

export const getPaymentGatewayOverride = (): PaymentGateway | null => overrideGateway;
