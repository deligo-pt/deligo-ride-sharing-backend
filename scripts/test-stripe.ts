import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import Stripe from 'stripe';
import { StripeAdapter } from '../src/modules/payment/gateway/stripe/stripe.adapter';
import { getPaymentGateway } from '../src/modules/payment/gateway/payment.gateway.registry';

const WEBHOOK_SECRET = 'whsec_stripe_adapter_test_secret';
const realStripe = new Stripe('sk_test_webhook_only');

const errorFrom = (value: unknown): Error => {
  const record = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  const error = new Error(typeof record.message === 'string' ? record.message : 'fake_stripe_error');
  return Object.assign(error, record);
};

const signPayload = (payload: string, secret = WEBHOOK_SECRET, timestamp = Math.floor(Date.now() / 1000)): string => {
  const signature = crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${payload}`)
    .digest('hex');
  return `t=${timestamp},v1=${signature}`;
};

const intent = (overrides: Record<string, unknown> = {}) => ({
  id: 'pi_test_1',
  object: 'payment_intent',
  amount: 2363,
  amount_capturable: 0,
  amount_received: 2363,
  capture_method: 'automatic',
  currency: 'eur',
  status: 'succeeded',
  last_payment_error: null,
  next_action: null,
  metadata: { paymentReference: 'PAY-TEST-1' },
  ...overrides,
});

const refundObject = (overrides: Record<string, unknown> = {}) => ({
  id: 're_test_1',
  object: 'refund',
  amount: 500,
  currency: 'eur',
  status: 'succeeded',
  payment_intent: 'pi_test_1',
  failure_reason: null,
  metadata: { paymentReference: 'PAY-TEST-1' },
  ...overrides,
});

interface FakeStripeState {
  createIntentResult: Record<string, unknown>;
  createIntentError: unknown;
  createSessionResult: Record<string, unknown>;
  captureResult: Record<string, unknown>;
  cancelResult: Record<string, unknown>;
  expireResult: Record<string, unknown>;
  retrieveIntentResult: Record<string, unknown>;
  retrieveSessionResult: Record<string, unknown>;
  refundsCreateResult: Record<string, unknown>;
  refundsListData: Record<string, unknown>[];
  paymentMethodResult: Record<string, unknown>;
  paymentMethodCreateResult: Record<string, unknown>;
  retrieveMethodError: unknown;
  detachError: unknown;
  calls: Array<{ method: string; args: unknown[] }>;
}

const createFakeStripe = () => {
  const state: FakeStripeState = {
    createIntentResult: intent(),
    createIntentError: null,
    createSessionResult: {
      id: 'cs_test_1',
      object: 'checkout.session',
      status: 'open',
      url: 'https://checkout.stripe.test/cs_test_1',
      expires_at: Math.floor(Date.now() / 1000) + 1800,
      payment_intent: null,
      amount_total: 2363,
      currency: 'eur',
      metadata: { paymentReference: 'PAY-TEST-1' },
    },
    captureResult: intent({ amount_captured: 2363 }),
    cancelResult: intent({ status: 'canceled', amount_received: 0 }),
    expireResult: { id: 'cs_test_1', status: 'expired', payment_intent: null },
    retrieveIntentResult: intent(),
    retrieveSessionResult: {
      id: 'cs_test_1',
      object: 'checkout.session',
      status: 'open',
      url: 'https://checkout.stripe.test/cs_test_1',
      expires_at: Math.floor(Date.now() / 1000) + 1800,
      payment_intent: null,
      amount_total: 2363,
      currency: 'eur',
    },
    refundsCreateResult: refundObject(),
    refundsListData: [refundObject()],
    paymentMethodResult: {
      id: 'pm_card_visa',
      object: 'payment_method',
      type: 'card',
      customer: null,
      card: {
        brand: 'visa',
        funding: 'credit',
        last4: '4242',
        exp_month: 12,
        exp_year: 2030,
      },
    },
    paymentMethodCreateResult: {
      id: 'pm_created_1',
      object: 'payment_method',
      type: 'card',
      card: {
        brand: 'visa',
        funding: 'credit',
        last4: '4242',
        exp_month: 12,
        exp_year: 2030,
      },
    },
    retrieveMethodError: null,
    detachError: null,
    calls: [],
  };

  const record = (method: string, args: unknown[]) => {
    state.calls.push({ method, args });
  };

  const client = {
    webhooks: {
      constructEvent: realStripe.webhooks.constructEvent.bind(realStripe.webhooks),
    },
    paymentIntents: {
      create: async (...args: unknown[]) => {
        record('paymentIntents.create', args);
        if (state.createIntentError) throw errorFrom(state.createIntentError);
        return state.createIntentResult;
      },
      capture: async (...args: unknown[]) => {
        record('paymentIntents.capture', args);
        if (state.createIntentError) throw errorFrom(state.createIntentError);
        return state.captureResult;
      },
      cancel: async (...args: unknown[]) => {
        record('paymentIntents.cancel', args);
        if (state.createIntentError) throw errorFrom(state.createIntentError);
        return state.cancelResult;
      },
      retrieve: async (...args: unknown[]) => {
        record('paymentIntents.retrieve', args);
        if (state.createIntentError) throw errorFrom(state.createIntentError);
        return state.retrieveIntentResult;
      },
    },
    checkout: {
      sessions: {
        create: async (...args: unknown[]) => {
          record('checkout.sessions.create', args);
          if (state.createIntentError) throw errorFrom(state.createIntentError);
          return state.createSessionResult;
        },
        retrieve: async (...args: unknown[]) => {
          record('checkout.sessions.retrieve', args);
          if (state.createIntentError) throw errorFrom(state.createIntentError);
          return state.retrieveSessionResult;
        },
        expire: async (...args: unknown[]) => {
          record('checkout.sessions.expire', args);
          if (state.createIntentError) throw errorFrom(state.createIntentError);
          return state.expireResult;
        },
      },
    },
    refunds: {
      create: async (...args: unknown[]) => {
        record('refunds.create', args);
        if (state.createIntentError) throw errorFrom(state.createIntentError);
        return state.refundsCreateResult;
      },
      list: async (...args: unknown[]) => {
        record('refunds.list', args);
        if (state.createIntentError) throw errorFrom(state.createIntentError);
        return { object: 'list', data: state.refundsListData, has_more: false };
      },
    },
    charges: {
      retrieve: async (...args: unknown[]) => {
        record('charges.retrieve', args);
        if (state.createIntentError) throw errorFrom(state.createIntentError);
        return { id: 'ch_test_1', payment_intent: 'pi_test_1' };
      },
    },
    customers: {
      create: async (...args: unknown[]) => {
        record('customers.create', args);
        if (state.createIntentError) throw errorFrom(state.createIntentError);
        return { id: 'cus_test_1', object: 'customer', metadata: {} };
      },
    },
    paymentMethods: {
      retrieve: async (...args: unknown[]) => {
        record('paymentMethods.retrieve', args);
        if (state.retrieveMethodError) throw errorFrom(state.retrieveMethodError);
        return state.paymentMethodResult;
      },
      create: async (...args: unknown[]) => {
        record('paymentMethods.create', args);
        if (state.createIntentError) throw errorFrom(state.createIntentError);
        return state.paymentMethodCreateResult;
      },
      attach: async (...args: unknown[]) => {
        record('paymentMethods.attach', args);
        if (state.createIntentError) throw errorFrom(state.createIntentError);
        const params = args[1] as { customer?: string } | undefined;
        state.paymentMethodResult.customer = params?.customer ?? 'cus_test_1';
        return { ...state.paymentMethodResult, customer: state.paymentMethodResult.customer };
      },
      detach: async (...args: unknown[]) => {
        record('paymentMethods.detach', args);
        if (state.detachError) throw errorFrom(state.detachError);
        state.paymentMethodResult.customer = null;
        return { id: 'pm_card_visa', type: 'card', customer: null };
      },
    },
  };

  return {
    state,
    client,
    adapter: new StripeAdapter(
      client as unknown as ConstructorParameters<typeof StripeAdapter>[0],
      WEBHOOK_SECRET,
    ),
  };
};

const baseRequest = {
  paymentReference: 'PAY-TEST-1',
  rideId: 'ride-test-1',
  customerId: 'customer-test-1',
  amount: '23.63',
  currency: 'EUR',
  method: 'CARD',
  idempotencyKey: 'payment:test:attempt:1:initial',
};

let passed = 0;
const test = async (name: string, body: () => Promise<void>): Promise<void> => {
  await body();
  passed += 1;
  console.log(`✓ ${name}`);
};

async function run(): Promise<void> {
  await test('registry exposes Stripe with full capabilities and non-secret info', async () => {
    const { adapter } = createFakeStripe();
    const registered = getPaymentGateway('STRIPE');
    assert.ok(registered);
    assert.equal(registered.provider, 'STRIPE');
    const info = adapter.getInfo();
    assert.equal(info.provider, 'STRIPE');
    assert.equal(info.webhookConfigured, true);
    assert.equal(info.capabilities.createPayment, true);
    assert.equal(info.capabilities.authorizePayment, true);
    assert.equal(info.capabilities.partialRefund, true);
    assert.equal(info.capabilities.webhookVerification, true);
    assert.ok(info.supportedPaymentMethods.includes('CARD'));
  });

  await test('saved method payment confirms a PaymentIntent in minor units and returns SUCCEEDED', async () => {
    const { adapter, state } = createFakeStripe();
    const result = await adapter.createPayment({
      ...baseRequest,
      providerMethodId: 'pm_card_visa',
    });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.data.status, 'SUCCEEDED');
    assert.equal(result.data.providerTransactionId, 'pi_test_1');
    assert.equal(result.data.providerIntentId, 'pi_test_1');
    assert.equal(result.data.amount, '23.63');
    assert.equal(result.data.currency, 'EUR');
    const call = state.calls.find((entry) => entry.method === 'paymentIntents.create');
    assert.ok(call);
    const params = call.args[0] as Record<string, any>;
    const options = call.args[1] as Record<string, any>;
    assert.equal(params.amount, 2363);
    assert.equal(params.currency, 'eur');
    assert.equal(params.customer, 'cus_test_1');
    assert.equal(params.payment_method, 'pm_card_visa');
    assert.equal(params.confirm, true);
    assert.equal(params.capture_method, 'automatic');
    assert.equal(params.metadata.paymentReference, 'PAY-TEST-1');
    // 3-D Secure is finished inside the app, never by a redirect.
    assert.equal(params.use_stripe_sdk, true);
    assert.equal(params.return_url, undefined);
    assert.equal(params.automatic_payment_methods, undefined);
    assert.deepEqual(params.allowed_payment_method_types, ['card']);
    assert.equal(options.idempotencyKey, baseRequest.idempotencyKey);
    assert.ok(state.calls.some((entry) => entry.method === 'customers.create'));
    assert.ok(state.calls.some((entry) => entry.method === 'paymentMethods.attach'));

    const repeat = await adapter.createPayment({
      ...baseRequest,
      providerMethodId: 'pm_card_visa',
      idempotencyKey: 'payment:test:attempt:2:retry',
    });
    assert.equal(repeat.ok, true);
    assert.equal(
      state.calls.filter((entry) => entry.method === 'customers.create').length,
      1,
    );
    assert.equal(
      state.calls.filter((entry) => entry.method === 'paymentMethods.attach').length,
      1,
    );
  });

  await test('payment without a saved method leaves an intent for the app to confirm', async () => {
    const { adapter, state } = createFakeStripe();
    state.createIntentResult = intent({ status: 'requires_payment_method', amount_received: 0 });
    const result = await adapter.createPayment({ ...baseRequest, providerCustomerId: 'cus_user_1' });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.data.status, 'REQUIRES_ACTION');
    assert.equal(result.data.requiredAction, 'CONFIRM_PAYMENT');
    assert.equal(result.data.providerIntentId, 'pi_test_1');
    assert.equal(result.data.hostedPaymentUrl, null);
    const call = state.calls.find((entry) => entry.method === 'paymentIntents.create');
    assert.ok(call);
    const params = call.args[0] as Record<string, any>;
    assert.equal(params.customer, 'cus_user_1');
    assert.equal(params.confirm, undefined);
    assert.deepEqual(params.allowed_payment_method_types, ['card']);
    assert.ok(!state.calls.some((entry) => entry.method === 'checkout.sessions.create'));

    // A retry with an open intent carries on with it.
    state.retrieveIntentResult = state.createIntentResult;
    const again = await adapter.createPayment({ ...baseRequest, providerIntentId: 'pi_test_1' });
    assert.equal(again.ok && again.data.providerIntentId, 'pi_test_1');
    assert.equal(state.calls.filter((c) => c.method === 'paymentIntents.create').length, 1);
  });

  await test('authorization uses manual capture and maps requires_capture to AUTHORIZED', async () => {
    const { adapter, state } = createFakeStripe();
    state.createIntentResult = intent({
      id: 'pi_auth_1',
      status: 'requires_capture',
      amount_capturable: 2363,
      amount_received: 0,
      capture_method: 'manual',
    });
    const result = await adapter.authorizePayment({
      ...baseRequest,
      providerMethodId: 'pm_card_visa',
    });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.data.status, 'AUTHORIZED');
    assert.equal(result.data.authorizedAmount, '23.63');
    assert.equal(result.data.providerStatus, 'requires_capture');
    const params = state.calls.find((entry) => entry.method === 'paymentIntents.create')!
      .args[0] as Record<string, any>;
    assert.equal(params.capture_method, 'manual');
  });

  await test('capture uses amount_to_capture and maps succeeded manual intents to CAPTURED', async () => {
    const { adapter, state } = createFakeStripe();
    state.captureResult = intent({
      id: 'pi_auth_1',
      status: 'succeeded',
      capture_method: 'manual',
      amount_received: 2363,
    });
    const result = await adapter.capturePayment({
      ...baseRequest,
      providerIntentId: 'pi_auth_1',
      providerMethodId: 'pm_card_visa',
      idempotencyKey: 'payment:test:capture',
      authorizedAmount: '23.63',
    });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.data.status, 'CAPTURED');
    assert.equal(result.data.capturedAmount, '23.63');
    const call = state.calls.find((entry) => entry.method === 'paymentIntents.capture');
    assert.ok(call);
    assert.equal(call.args[0], 'pi_auth_1');
    assert.equal((call.args[1] as Record<string, any>).amount_to_capture, 2363);
    assert.equal((call.args[2] as Record<string, any>).idempotencyKey, 'payment:test:capture');
  });

  await test('cancel handles both PaymentIntents and Checkout Sessions', async () => {
    const { adapter, state } = createFakeStripe();
    const intentCancel = await adapter.cancelPayment({
      ...baseRequest,
      providerIntentId: 'pi_test_1',
      idempotencyKey: 'payment:test:cancel',
    });
    assert.equal(intentCancel.ok, true);
    if (intentCancel.ok) assert.equal(intentCancel.data.status, 'CANCELLED');
    const sessionCancel = await adapter.cancelPayment({
      ...baseRequest,
      providerSessionId: 'cs_test_1',
      idempotencyKey: 'payment:test:cancel-session',
    });
    assert.equal(sessionCancel.ok, true);
    if (sessionCancel.ok) {
      assert.equal(sessionCancel.data.status, 'CANCELLED');
      assert.equal(sessionCancel.data.providerSessionId, 'cs_test_1');
    }
    assert.ok(state.calls.some((entry) => entry.method === 'checkout.sessions.expire'));
  });

  await test('refunds create a Stripe refund with idempotency, metadata and status mapping', async () => {
    const { adapter, state } = createFakeStripe();
    const result = await adapter.refundPayment({
      paymentReference: 'PAY-TEST-1',
      providerTransactionId: 'pi_test_1',
      amount: '5.00',
      currency: 'EUR',
      idempotencyKey: 'payment:test:refund:1',
      reasonCode: 'requested_by_customer',
      correlationId: 'corr-1',
    });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.data.status, 'SUCCEEDED');
    assert.equal(result.data.providerRefundId, 're_test_1');
    assert.equal(result.data.amount, '5.00');
    const call = state.calls.find((entry) => entry.method === 'refunds.create');
    assert.ok(call);
    const params = call.args[0] as Record<string, any>;
    assert.equal(params.payment_intent, 'pi_test_1');
    assert.equal(params.amount, 500);
    assert.equal(params.reason, 'requested_by_customer');
    assert.equal(params.metadata.paymentReference, 'PAY-TEST-1');
    assert.equal((call.args[1] as Record<string, any>).idempotencyKey, 'payment:test:refund:1');

    state.refundsCreateResult = refundObject({ status: 'pending' });
    const pending = await adapter.refundPayment({
      ...baseRequest,
      providerTransactionId: 'pi_test_1',
      idempotencyKey: 'payment:test:refund:2',
    });
    assert.equal(pending.ok, true);
    if (pending.ok) assert.equal(pending.data.status, 'PENDING');

    state.refundsCreateResult = refundObject({ status: 'failed', failure_reason: 'expired_or_canceled_card' });
    const failed = await adapter.refundPayment({
      ...baseRequest,
      providerTransactionId: 'pi_test_1',
      idempotencyKey: 'payment:test:refund:3',
    });
    assert.equal(failed.ok, true);
    if (failed.ok) {
      assert.equal(failed.data.status, 'FAILED');
      assert.equal(failed.data.failureCode, 'expired_or_canceled_card');
    }
  });

  await test('retrieve and reconcile return normalized snapshots for intents and open sessions', async () => {
    const { adapter, state } = createFakeStripe();
    const retrieved = await adapter.retrievePayment({
      paymentReference: 'PAY-TEST-1',
      providerTransactionId: 'pi_test_1',
    });
    assert.equal(retrieved.ok, true);
    if (!retrieved.ok) return;
    assert.equal(retrieved.data.status, 'SUCCEEDED');
    assert.equal(retrieved.data.providerStatus, 'succeeded');
    assert.equal(retrieved.data.providerTransactionId, 'pi_test_1');
    assert.equal(retrieved.data.capturedAmount, '23.63');
    assert.equal(retrieved.data.refunds?.[0]?.providerRefundId, 're_test_1');
    assert.equal(retrieved.data.refunds?.[0]?.status, 'SUCCEEDED');
    assert.equal(retrieved.data.refunds?.[0]?.amount, '5.00');
    assert.equal(retrieved.data.refunds?.[0]?.currency, 'EUR');

    const openSession = await adapter.reconcilePayment({
      paymentReference: 'PAY-TEST-1',
      providerSessionId: 'cs_test_1',
    });
    assert.equal(openSession.ok, true);
    if (!openSession.ok) return;
    assert.equal(openSession.data.status, 'REQUIRES_ACTION');
    assert.equal(openSession.data.providerStatus, 'open');
    assert.equal(openSession.data.amount, '23.63');
    assert.equal(openSession.data.providerTransactionId, null);
    assert.ok(state.calls.some((entry) => entry.method === 'checkout.sessions.retrieve'));
  });

  await test('retrieve method tokenizes and deactivates Stripe card payment methods', async () => {
    const { adapter, state } = createFakeStripe();
    const retrieved = await adapter.retrievePaymentMethod({ providerMethodId: 'pm_card_visa' });
    assert.equal(retrieved.ok, true);
    if (retrieved.ok) {
      assert.equal(retrieved.data.providerMethodId, 'pm_card_visa');
      assert.equal(retrieved.data.brand, 'VISA');
      assert.equal(retrieved.data.lastFourDigits, '4242');
      assert.equal(retrieved.data.expiryMonth, 12);
      assert.equal(retrieved.data.expiryYear, 2030);
      assert.equal(retrieved.data.status, 'ACTIVE');
    }

    const invalid = await adapter.retrievePaymentMethod({ providerMethodId: 'bad_ref' });
    assert.equal(invalid.ok, false);
    if (!invalid.ok) assert.equal(invalid.error.code, 'INVALID_PAYMENT_METHOD');

    const tokenized = await adapter.tokenizePaymentMethod({
      customerId: 'customer-test-1',
      token: 'tok_visa',
      idempotencyKey: 'tokenize:1',
    });
    assert.equal(tokenized.ok, true);
    if (tokenized.ok) assert.equal(tokenized.data.providerMethodId, 'pm_created_1');

    const deactivated = await adapter.deactivatePaymentMethod({ providerMethodId: 'pm_card_visa' });
    assert.equal(deactivated.ok, true);
    if (deactivated.ok) assert.equal(deactivated.data.deactivated, true);

    state.detachError = {
      type: 'StripeInvalidRequestError',
      code: 'resource_missing',
      message: 'The PaymentMethod you provided is not attached to a customer.',
    };
    const detachedFallback = await adapter.deactivatePaymentMethod({
      providerMethodId: 'pm_card_visa',
    });
    assert.equal(detachedFallback.ok, true);
    if (detachedFallback.ok) assert.equal(detachedFallback.data.deactivated, true);
  });

  await test('Stripe errors map to controlled gateway errors and retryability', async () => {
    const { adapter, state } = createFakeStripe();
    state.createIntentError = {
      type: 'StripeCardError',
      code: 'card_declined',
      decline_code: 'insufficient_funds',
      message: 'Your card has insufficient funds.',
    };
    const declined = await adapter.createPayment({
      ...baseRequest,
      providerMethodId: 'pm_card_visa',
    });
    assert.equal(declined.ok, false);
    if (!declined.ok) {
      assert.equal(declined.error.code, 'CARD_DECLINED');
      assert.equal(declined.error.retryable, false);
      assert.equal(declined.error.providerCode, 'card_declined');
    }

    state.createIntentError = {
      type: 'StripeCardError',
      code: 'card_declined',
      decline_code: 'processing_error',
      message: 'Processing error.',
    };
    const retryable = await adapter.createPayment({
      ...baseRequest,
      providerMethodId: 'pm_card_visa',
    });
    assert.equal(retryable.ok, false);
    if (!retryable.ok) assert.equal(retryable.error.retryable, true);

    state.createIntentError = {
      type: 'StripeConnectionError',
      message: 'Request timed out.',
    };
    const timeout = await adapter.createPayment({
      ...baseRequest,
      providerMethodId: 'pm_card_visa',
    });
    assert.equal(timeout.ok, false);
    if (!timeout.ok) assert.equal(timeout.error.code, 'TIMEOUT');

    state.createIntentError = {
      type: 'StripeRateLimitError',
      message: 'Too many requests.',
    };
    const rateLimited = await adapter.createPayment({
      ...baseRequest,
      providerMethodId: 'pm_card_visa',
    });
    assert.equal(rateLimited.ok, false);
    if (!rateLimited.ok) {
      assert.equal(rateLimited.error.code, 'PROVIDER_RATE_LIMITED');
      assert.equal(rateLimited.error.retryable, true);
    }

    state.createIntentError = {
      type: 'StripeAPIError',
      statusCode: 500,
      message: 'Internal server error.',
    };
    const uncertain = await adapter.createPayment({
      ...baseRequest,
      providerMethodId: 'pm_card_visa',
    });
    assert.equal(uncertain.ok, false);
    if (!uncertain.ok) assert.equal(uncertain.error.code, 'PROCESSING_UNCERTAIN');
  });

  await test('requires_action results expose redirect URL and requires_payment_method maps to failure metadata', async () => {
    const { adapter, state } = createFakeStripe();
    state.createIntentResult = intent({
      status: 'requires_action',
      amount_received: 0,
      next_action: {
        type: 'redirect_to_url',
        redirect_to_url: { url: 'https://hooks.stripe.test/3ds/authenticate' },
      },
    });
    const action = await adapter.createPayment({
      ...baseRequest,
      providerMethodId: 'pm_card_visa',
    });
    assert.equal(action.ok, true);
    if (action.ok) {
      assert.equal(action.data.status, 'REQUIRES_ACTION');
      assert.equal(action.data.hostedPaymentUrl, 'https://hooks.stripe.test/3ds/authenticate');
      assert.equal(action.data.requiredAction, 'redirect_to_url');
    }

    state.createIntentResult = intent({
      status: 'requires_payment_method',
      amount_received: 0,
      last_payment_error: {
        code: 'card_declined',
        decline_code: 'generic_decline',
        message: 'Your card was declined.',
      },
    });
    const failed = await adapter.createPayment({
      ...baseRequest,
      providerMethodId: 'pm_card_visa',
    });
    assert.equal(failed.ok, true);
    if (failed.ok) {
      assert.equal(failed.data.status, 'FAILED');
      assert.deepEqual(failed.data.metadata, {
        failureCode: 'CARD_DECLINED',
        failureMessage: 'Your card was declined.',
        retryable: false,
      });
    }
  });

  await test('webhook verification accepts Stripe signatures and maps payment, refund and dispute events', async () => {
    const { adapter } = createFakeStripe();
    const verify = async (type: string, object: Record<string, unknown>, secret?: string) => {
      const payload = JSON.stringify({
        id: `evt_${type.replace(/[^a-z0-9]/gi, '_')}`,
        object: 'event',
        type,
        created: Math.floor(Date.now() / 1000),
        data: { object },
      });
      const result = await adapter.verifyWebhook({
        provider: 'stripe',
        rawBody: Buffer.from(payload),
        headers: { 'stripe-signature': signPayload(payload, secret) },
      });
      assert.equal(result.ok, true);
      return result.ok ? result.event : null;
    };

    const succeeded = await verify('payment_intent.succeeded', intent());
    assert.equal(succeeded?.eventType, 'payment.succeeded');
    assert.equal(succeeded?.paymentReference, 'PAY-TEST-1');
    assert.equal(succeeded?.providerTransactionId, 'pi_test_1');
    assert.equal(succeeded?.amount, '23.63');
    assert.equal(succeeded?.currency, 'EUR');
    assert.equal(succeeded?.status, 'succeeded');
    assert.ok(succeeded?.occurredAt);

    const captured = await verify(
      'payment_intent.succeeded',
      intent({ capture_method: 'manual', status: 'succeeded' }),
    );
    assert.equal(captured?.eventType, 'payment.captured');

    const authorized = await verify(
      'payment_intent.amount_capturable_updated',
      intent({
        status: 'requires_capture',
        capture_method: 'manual',
        amount_capturable: 2363,
        amount_received: 0,
      }),
    );
    assert.equal(authorized?.eventType, 'payment.authorized');
    assert.equal(authorized?.amount, '23.63');

    const failed = await verify(
      'payment_intent.payment_failed',
      intent({ status: 'requires_payment_method', amount_received: 0 }),
    );
    assert.equal(failed?.eventType, 'payment.failed');

    const cancelled = await verify(
      'payment_intent.canceled',
      intent({ status: 'canceled', amount_received: 0 }),
    );
    assert.equal(cancelled?.eventType, 'payment.cancelled');

    const processing = await verify(
      'payment_intent.processing',
      intent({ status: 'processing', amount_received: 0 }),
    );
    assert.equal(processing?.eventType, 'payment.processing');

    const requiresAction = await verify(
      'payment_intent.requires_action',
      intent({ status: 'requires_action', amount_received: 0 }),
    );
    assert.equal(requiresAction?.eventType, 'payment.requires_action');

    const refundUpdated = await verify('refund.updated', refundObject());
    assert.equal(refundUpdated?.eventType, 'refund.succeeded');
    assert.equal(refundUpdated?.providerRefundId, 're_test_1');
    assert.equal(refundUpdated?.providerTransactionId, 'pi_test_1');
    assert.equal(refundUpdated?.amount, '5.00');
    assert.equal(refundUpdated?.currency, 'EUR');

    const refundFailed = await verify('refund.failed', refundObject({ status: 'failed' }));
    assert.equal(refundFailed?.eventType, 'refund.failed');

    const chargeRefunded = await verify('charge.refunded', {
      id: 'ch_test_1',
      object: 'charge',
      payment_intent: 'pi_test_1',
      currency: 'eur',
      amount_refunded: 500,
      refunds: {
        object: 'list',
        data: [refundObject({ id: 're_test_2', status: 'succeeded' })],
      },
    });
    assert.equal(chargeRefunded?.eventType, 'refund.succeeded');
    assert.equal(chargeRefunded?.providerRefundId, 're_test_2');
    assert.equal(chargeRefunded?.providerTransactionId, 'pi_test_1');

    const dispute = await verify('charge.dispute.created', {
      id: 'dp_test_1',
      object: 'dispute',
      payment_intent: 'pi_test_1',
      amount: 2363,
      currency: 'eur',
      status: 'needs_response',
    });
    assert.equal(dispute?.eventType, 'payment.disputed');
    assert.equal(dispute?.status, 'needs_response');

    const invalidSignature = await adapter.verifyWebhook({
      provider: 'stripe',
      rawBody: Buffer.from('{"id":"evt_bad","type":"payment_intent.succeeded","data":{"object":{}}}'),
      headers: { 'stripe-signature': signPayload('{"id":"evt_bad"}', 'whsec_wrong_secret') },
    });
    assert.equal(invalidSignature.ok, false);
    if (!invalidSignature.ok) assert.equal(invalidSignature.error.code, 'INVALID_SIGNATURE');

    const missingHeader = await adapter.verifyWebhook({
      provider: 'stripe',
      rawBody: Buffer.from('{}'),
      headers: {},
    });
    assert.equal(missingHeader.ok, false);
    if (!missingHeader.ok) assert.equal(missingHeader.error.code, 'INVALID_SIGNATURE');
  });

  await test('status mapping covers Stripe lifecycle values and zero-decimal currencies are converted', async () => {
    const { adapter, state } = createFakeStripe();
    assert.equal(adapter.mapProviderStatus('requires_payment_method'), 'PENDING');
    assert.equal(adapter.mapProviderStatus('requires_action'), 'REQUIRES_ACTION');
    assert.equal(adapter.mapProviderStatus('requires_capture'), 'AUTHORIZED');
    assert.equal(adapter.mapProviderStatus('succeeded'), 'SUCCEEDED');
    assert.equal(adapter.mapProviderStatus('canceled'), 'CANCELLED');
    assert.equal(adapter.mapProviderStatus('processing'), 'PROCESSING');

    state.createIntentResult = intent({ currency: 'jpy', amount: 1000, amount_received: 1000 });
    const result = await adapter.createPayment({
      ...baseRequest,
      currency: 'JPY',
      amount: '1000.00',
      providerMethodId: 'pm_card_visa',
    });
    assert.equal(result.ok, true);
    const params = state.calls.find((entry) => entry.method === 'paymentIntents.create')!
      .args[0] as Record<string, any>;
    assert.equal(params.amount, 1000);
    assert.equal(params.currency, 'jpy');
    if (result.ok) {
      assert.equal(result.data.amount, '1000');
      assert.equal(result.data.currency, 'JPY');
    }
  });

  console.log(`Stripe adapter tests passed: ${passed}`);
}

void run().catch((error: unknown) => {
  console.error('Stripe adapter tests failed:', error);
  process.exit(1);
});
