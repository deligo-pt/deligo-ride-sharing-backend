import { config } from '../../../../config';
import {
  capabilityUnsupported,
  mapProviderStatus,
  type GatewayCancelRequest,
  type GatewayCaptureRequest,
  type GatewayDeactivateMethodRequest,
  type GatewayDeactivateMethodResult,
  type GatewayPaymentMethodResult,
  type GatewayPaymentRequest,
  type GatewayPaymentResult,
  type GatewayPaymentSnapshot,
  type GatewayRefundRequest,
  type GatewayRefundResult,
  type GatewayResult,
  type GatewayRetrieveRequest,
  type GatewayTokenizeRequest,
  type GatewayWebhookInput,
  type GatewayWebhookVerification,
  type PaymentGateway,
  type PaymentGatewayCapabilities,
  type PaymentGatewayInfo,
} from '../payment.gateway';

const UNVERIFIED_CAPABILITIES: PaymentGatewayCapabilities = {
  createPayment: false,
  authorizePayment: false,
  capturePayment: false,
  cancelPayment: false,
  refundPayment: false,
  partialRefund: false,
  retrievePayment: false,
  reconcilePayment: false,
  tokenizePaymentMethod: false,
  retrievePaymentMethod: false,
  deactivatePaymentMethod: false,
  webhookVerification: false,
};

/**
 * Capability-gated RedUniq adapter. No RedUniq endpoints, fields or signature algorithms are
 * invented here: until official RedUniq API documentation and credentials confirm a capability,
 * every operation returns a controlled CAPABILITY_UNSUPPORTED error.
 */
export class RedUniqAdapter implements PaymentGateway {
  readonly provider = 'REDUNIQ';
  readonly capabilities: PaymentGatewayCapabilities = { ...UNVERIFIED_CAPABILITIES };

  getInfo(): PaymentGatewayInfo {
    return {
      provider: this.provider,
      environment: config.env,
      merchantAccountReference: null,
      supportedCurrencies: config.payment.supportedCurrencies,
      supportedPaymentMethods: [],
      capabilities: { ...this.capabilities },
      webhookConfigured: false,
      timeoutMs: 0,
      maxRetries: config.payment.maxRetries,
    };
  }

  createPayment(_input: GatewayPaymentRequest): Promise<GatewayResult<GatewayPaymentResult>> {
    return Promise.resolve(capabilityUnsupported('createPayment'));
  }

  authorizePayment(_input: GatewayPaymentRequest): Promise<GatewayResult<GatewayPaymentResult>> {
    return Promise.resolve(capabilityUnsupported('authorizePayment'));
  }

  capturePayment(_input: GatewayCaptureRequest): Promise<GatewayResult<GatewayPaymentResult>> {
    return Promise.resolve(capabilityUnsupported('capturePayment'));
  }

  cancelPayment(_input: GatewayCancelRequest): Promise<GatewayResult<GatewayPaymentResult>> {
    return Promise.resolve(capabilityUnsupported('cancelPayment'));
  }

  refundPayment(_input: GatewayRefundRequest): Promise<GatewayResult<GatewayRefundResult>> {
    return Promise.resolve(capabilityUnsupported('refundPayment'));
  }

  retrievePayment(_input: GatewayRetrieveRequest): Promise<GatewayResult<GatewayPaymentSnapshot>> {
    return Promise.resolve(capabilityUnsupported('retrievePayment'));
  }

  reconcilePayment(_input: GatewayRetrieveRequest): Promise<GatewayResult<GatewayPaymentSnapshot>> {
    return Promise.resolve(capabilityUnsupported('reconcilePayment'));
  }

  verifyWebhook(_input: GatewayWebhookInput): Promise<GatewayWebhookVerification> {
    return Promise.resolve({
      ok: false,
      error: {
        code: 'CAPABILITY_UNSUPPORTED',
        message: 'The provider does not support verifyWebhook.',
        retryable: false,
        operation: 'verifyWebhook',
      },
    });
  }

  tokenizePaymentMethod(
    _input: GatewayTokenizeRequest,
  ): Promise<GatewayResult<GatewayPaymentMethodResult>> {
    return Promise.resolve(capabilityUnsupported('tokenizePaymentMethod'));
  }

  retrievePaymentMethod(_input: {
    providerMethodId: string;
  }): Promise<GatewayResult<GatewayPaymentMethodResult>> {
    return Promise.resolve(capabilityUnsupported('retrievePaymentMethod'));
  }

  deactivatePaymentMethod(
    _input: GatewayDeactivateMethodRequest,
  ): Promise<GatewayResult<GatewayDeactivateMethodResult>> {
    return Promise.resolve(capabilityUnsupported('deactivatePaymentMethod'));
  }

  mapProviderStatus(providerStatus: string): ReturnType<typeof mapProviderStatus> {
    return mapProviderStatus(providerStatus);
  }
}

export const reduniqAdapter = new RedUniqAdapter();
