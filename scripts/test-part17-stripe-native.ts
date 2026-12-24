/**
 * Native Stripe SDK flow (PaymentSheet / confirmPayment) end to end: the real StripeAdapter against
 * an in-memory Stripe, over the real HTTP routes, webhooks and domain-event subscribers.
 * Run: `npm run test:part17:native`
 */
import './helpers/isolated-redis-db';
import './helpers/without-step-up';
import './helpers/local-only-env';

process.env.PAYMENT_DEFAULT_PROVIDER = 'STRIPE';
process.env.STRIPE_SECRET_KEY = 'sk_test_native_suite';
process.env.STRIPE_PUBLISHABLE_KEY = 'pk_test_native_suite';
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_native_suite';
process.env.WALLET_TOP_UP_ENABLED = 'true';
process.env.WALLET_PAYMENT_ENABLED = 'true';
process.env.WALLET_SPLIT_PAYMENT_ENABLED = 'true';
process.env.WALLET_TOP_UP_MIN_AMOUNT = '5';
process.env.WALLET_TOP_UP_MAX_AMOUNT = '500';
process.env.WALLET_MAX_BALANCE = '1000';

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import jwt from 'jsonwebtoken';
import Stripe from 'stripe';
import type { AddressInfo } from 'node:net';
import { Prisma } from '@prisma/client';

/* eslint-disable @typescript-eslint/no-require-imports -- the app must load after the test env */
const { createApp } = require('../src/app') as typeof import('../src/app');
const prisma = (require('../src/config/db') as typeof import('../src/config/db')).default;
const { config } = require('../src/config') as typeof import('../src/config');
const { redis } = require('../src/utils/redis') as typeof import('../src/utils/redis');
const { StripeAdapter } =
  require('../src/modules/payment/gateway/stripe/stripe.adapter') as typeof import('../src/modules/payment/gateway/stripe/stripe.adapter');
const { setPaymentGatewayOverride } =
  require('../src/modules/payment/gateway/payment.gateway.registry') as typeof import('../src/modules/payment/gateway/payment.gateway.registry');
const { runPaymentMaintenance } =
  require('../src/modules/payment/payment.maintenance.service') as typeof import('../src/modules/payment/payment.maintenance.service');
const { registerDomainEventSubscribers } =
  require('../src/modules/events/subscribers') as typeof import('../src/modules/events/subscribers');
const { relayOutboxEvents } =
  require('../src/modules/events/outbox.relay') as typeof import('../src/modules/events/outbox.relay');
const { PaymentService } =
  require('../src/modules/payment/payment.service') as typeof import('../src/modules/payment/payment.service');
const { assertRidePrepaid } =
  require('../src/modules/ride/ride.prepayment') as typeof import('../src/modules/ride/ride.prepayment');

// ------------------------------------------------------------------------------ fake Stripe

type Obj = Record<string, any>;
const WEBHOOK_SECRET = 'whsec_native_suite';
const realStripe = new Stripe('sk_test_webhook_only');
const stripe = {
  intents: new Map<string, Obj>(),
  methods: new Map<string, Obj>(),
  customers: new Map<string, Obj>(),
  refunds: [] as Obj[],
  ephemeral: [] as Obj[],
  /** What the next server-side confirmation does. */
  confirmOutcome: 'succeeded' as 'succeeded' | 'requires_action' | 'declined',
  createdIntents: 0,
};
let seq = 0;
const id = (prefix: string): string => `${prefix}_${++seq}_${crypto.randomBytes(3).toString('hex')}`;
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const missing = (): never => {
  throw Object.assign(new Error('No such object'), {
    type: 'StripeInvalidRequestError',
    code: 'resource_missing',
  });
};
const intentOf = (intentId: string): Obj => stripe.intents.get(intentId) ?? missing();
const newMethod = (customer: string | null = null): string => {
  const methodId = id('pm');
  stripe.methods.set(methodId, {
    id: methodId,
    type: 'card',
    customer,
    card: { brand: 'visa', funding: 'credit', last4: '4242', exp_month: 12, exp_year: 2031 },
  });
  return methodId;
};

/** A confirmation, whether made by this server or by the app's SDK. */
const confirmIntent = (intent: Obj, outcome: typeof stripe.confirmOutcome): Obj => {
  if (outcome === 'declined') {
    intent.status = 'requires_payment_method';
    intent.last_payment_error = { code: 'card_declined', message: 'Your card was declined.' };
    throw Object.assign(new Error('Your card was declined.'), {
      type: 'StripeCardError',
      code: 'card_declined',
      payment_intent: copy(intent),
    });
  }
  intent.last_payment_error = null;
  if (outcome === 'requires_action') {
    intent.status = 'requires_action';
    intent.next_action = { type: 'use_stripe_sdk' };
  } else {
    intent.next_action = null;
    const manual = intent.capture_method === 'manual';
    intent.status = manual ? 'requires_capture' : 'succeeded';
    intent.amount_capturable = manual ? intent.amount : 0;
    intent.amount_received = manual ? 0 : intent.amount;
  }
  return intent;
};

const client = {
  webhooks: { constructEvent: realStripe.webhooks.constructEvent.bind(realStripe.webhooks) },
  customers: {
    create: async (params: Obj) => {
      const customer = { id: id('cus'), ...params };
      stripe.customers.set(customer.id, customer);
      return copy(customer);
    },
    retrieve: async (customerId: string) => copy(stripe.customers.get(customerId) ?? missing()),
  },
  paymentMethods: {
    retrieve: async (methodId: string) => copy(stripe.methods.get(methodId) ?? missing()),
    attach: async (methodId: string, params: Obj) => {
      const method = stripe.methods.get(methodId) ?? missing();
      method.customer = params.customer;
      return copy(method);
    },
    detach: async (methodId: string) => {
      const method = stripe.methods.get(methodId) ?? missing();
      method.customer = null;
      return copy(method);
    },
  },
  paymentIntents: {
    create: async (params: Obj) => {
      stripe.createdIntents += 1;
      const intentId = id('pi');
      const intent: Obj = {
        id: intentId,
        object: 'payment_intent',
        client_secret: `${intentId}_secret_${crypto.randomBytes(8).toString('hex')}`,
        amount: params.amount,
        amount_capturable: 0,
        amount_received: 0,
        capture_method: params.capture_method,
        currency: params.currency,
        customer: params.customer ?? null,
        payment_method: params.payment_method ?? null,
        metadata: params.metadata,
        status: 'requires_payment_method',
        next_action: null,
        last_payment_error: null,
        cancellation_reason: null,
      };
      stripe.intents.set(intentId, intent);
      if (params.confirm) confirmIntent(intent, stripe.confirmOutcome);
      return copy(intent);
    },
    retrieve: async (intentId: string) => copy(intentOf(intentId)),
    update: async (intentId: string, params: Obj) => copy(Object.assign(intentOf(intentId), params)),
    confirm: async (intentId: string) =>
      copy(confirmIntent(intentOf(intentId), stripe.confirmOutcome)),
    capture: async (intentId: string, params: Obj) => {
      const intent = intentOf(intentId);
      intent.status = 'succeeded';
      intent.amount_capturable = 0;
      intent.amount_received = params.amount_to_capture;
      return copy(intent);
    },
    cancel: async (intentId: string, params: Obj = {}) => {
      const intent = intentOf(intentId);
      if (['succeeded', 'canceled'].includes(intent.status)) {
        throw Object.assign(new Error('Intent cannot be canceled.'), {
          type: 'StripeInvalidRequestError',
        });
      }
      intent.status = 'canceled';
      intent.cancellation_reason = params.cancellation_reason ?? null;
      return copy(intent);
    },
  },
  setupIntents: {
    create: async (params: Obj) => {
      const setupId = id('seti');
      return { id: setupId, client_secret: `${setupId}_secret_x`, customer: params.customer };
    },
  },
  ephemeralKeys: {
    create: async (params: Obj, options: Obj) => {
      stripe.ephemeral.push({ ...params, ...options });
      return { id: id('ephkey'), secret: `ek_test_${crypto.randomBytes(6).toString('hex')}` };
    },
  },
  refunds: {
    create: async (params: Obj) => {
      const refund = {
        id: id('re'),
        amount: params.amount,
        currency: 'eur',
        status: 'succeeded',
        payment_intent: params.payment_intent,
        metadata: params.metadata,
      };
      stripe.refunds.push(refund);
      return copy(refund);
    },
    list: async (params: Obj) => ({
      data: copy(stripe.refunds.filter((r) => r.payment_intent === params.payment_intent)),
    }),
  },
};

// ------------------------------------------------------------------------------ helpers

const RUN = crypto.randomBytes(4).toString('hex');
let base = '';
let passed = 0;

const test = async (name: string, body: () => Promise<void>): Promise<void> => {
  await body();
  passed += 1;
  console.log(`- ${name}`);
};

const call = async (
  method: string,
  path: string,
  token?: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: any; text: string; headers: Headers }> => {
  const response = await fetch(`${base}/api/v1${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: JSON.parse(text), text, headers: response.headers };
};
const ok = <T extends { status: number; text: string }>(result: T, status: number): T => {
  assert.equal(result.status, status, `HTTP ${result.status}: ${result.text}`);
  return result;
};
const relay = async (): Promise<void> => {
  // Events raise further events, so drain a few rounds.
  for (let round = 0; round < 4; round += 1) await relayOutboxEvents(500);
};

const webhook = async (type: string, object: Obj): Promise<any> => {
  const payload = JSON.stringify({
    id: id('evt'),
    type,
    created: Math.floor(Date.now() / 1000),
    data: { object },
  });
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = crypto
    .createHmac('sha256', WEBHOOK_SECRET)
    .update(`${timestamp}.${payload}`)
    .digest('hex');
  const response = await fetch(`${base}/api/v1/webhooks/payments/stripe`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'stripe-signature': `t=${timestamp},v1=${signature}`,
    },
    body: payload,
  });
  const body = (await response.json()) as any;
  assert.equal(response.status, 200, JSON.stringify(body));
  await relay();
  return body.data;
};

const makeCustomer = async () => {
  const user = await prisma.user.create({
    data: {
      email: `native-${RUN}-${crypto.randomBytes(4).toString('hex')}@example.test`,
      role: 'CUSTOMER',
      status: 'ACTIVE',
      isEmailVerified: true,
      referralCode: `N${crypto.randomBytes(6).toString('hex')}`.toUpperCase(),
    },
  });
  const profile = await prisma.customerProfile.create({
    data: { userId: user.id, accountStatus: 'ACTIVE' },
  });
  const session = await prisma.session.create({
    data: {
      userId: user.id,
      tokenHash: crypto.randomBytes(24).toString('hex'),
      expiresAt: new Date(Date.now() + 3_600_000),
    },
  });
  const token = jwt.sign(
    {
      sub: user.id,
      role: user.role,
      sessionId: session.id,
      jti: crypto.randomUUID(),
      iatMs: Date.now(),
    },
    config.jwt.accessSecret,
    { algorithm: 'HS256', expiresIn: 3600 },
  );
  return { userId: user.id, profileId: profile.id, token };
};
type Customer = Awaited<ReturnType<typeof makeCustomer>>;

const PICKUP = { address: 'Aeroporto de Lisboa', lat: 38.7742, lng: -9.1342 };
const DROPOFF = { address: 'Gare do Oriente', lat: 38.7678, lng: -9.099 };

const bookRide = async (
  customer: Customer,
  options: { promoCode?: string; paymentMethod?: 'CARD' | 'WALLET' } = {},
) => {
  const estimate = ok(
    await call('POST', '/rides/estimate', customer.token, {
      pickupLat: PICKUP.lat,
      pickupLng: PICKUP.lng,
      dropoffLat: DROPOFF.lat,
      dropoffLng: DROPOFF.lng,
      vehicleType: 'Sedan',
      ...(options.promoCode ? { promoCode: options.promoCode } : {}),
    }),
    200,
  ).body.data[0];
  const created = ok(
    await call('POST', '/rides', customer.token, {
      pickup: PICKUP,
      destination: DROPOFF,
      vehicleType: 'Sedan',
      estimatedFare: estimate.grandTotal,
      paymentMethod: options.paymentMethod ?? 'CARD',
      ...(options.promoCode ? { promoCode: options.promoCode } : {}),
    }),
    201,
  ).body.data;
  return { ...created, rideId: created.ride.id as string };
};

const rideStatus = async (rideId: string): Promise<string> =>
  (await prisma.ride.findUniqueOrThrow({ where: { id: rideId } })).status;
const paymentRow = (rideId: string) => prisma.payment.findUniqueOrThrow({ where: { rideId } });
const cancelRide = async (customer: Customer, rideId: string): Promise<void> => {
  ok(await call('POST', `/rides/${rideId}/cancel`, customer.token, { reason: 'Test' }), 200);
  await relay();
};
const pay = async (customer: Customer, body: Obj, status = 201) =>
  ok(await call('POST', '/payments', customer.token, body), status).body.data;
const saveCard = async (customer: Customer, providerMethodId: string): Promise<string> =>
  ok(await call('POST', '/payment-methods', customer.token, { providerMethodId }), 201).body.data
    .paymentMethod.id;

// ------------------------------------------------------------------------------ suite

async function run(): Promise<void> {
  registerDomainEventSubscribers();
  setPaymentGatewayOverride(
    new StripeAdapter(client as unknown as ConstructorParameters<typeof StripeAdapter>[0]),
  );
  const server = http.createServer(createApp());
  await new Promise<void>((resolve) => server.listen(0, resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  let pricingConfigId = '';
  try {
    const admin = await prisma.user.create({
      data: {
        email: `native-admin-${RUN}@example.test`,
        role: 'ADMIN',
        referralCode: `N${crypto.randomBytes(6).toString('hex')}`.toUpperCase(),
      },
    });
    const pricingConfig = await prisma.pricingConfig.create({
      data: {
        name: `native-${RUN}`,
        version: 1,
        baseFare: new Prisma.Decimal('2.00'),
        pricePerKm: new Prisma.Decimal('1.00'),
        pricePerMinute: new Prisma.Decimal('0.50'),
        minimumFare: new Prisma.Decimal('5.00'),
        waitingChargePerMinute: new Prisma.Decimal('0.20'),
        freeWaitingMinutes: 3,
        bookingFee: new Prisma.Decimal('0.50'),
        surgeMultiplier: new Prisma.Decimal('1.00'),
        surgeEnabled: false,
        surgeEligibleComponents: [],
        currency: 'EUR',
        status: 'ACTIVE',
        effectiveFrom: new Date(Date.now() - 86_400_000),
        createdBy: admin.id,
      },
    });
    pricingConfigId = pricingConfig.id;

    const alice = await makeCustomer();

    await test('config exposes the publishable key and never the secret', async () => {
      const result = ok(await call('GET', '/payments/config', alice.token), 200);
      assert.equal(result.body.data.publishableKey, 'pk_test_native_suite');
      assert.equal(result.body.data.nativeSheetSupported, true);
      assert.ok(!result.text.includes('sk_test'));
    });

    let rideId = '';
    let intentId = '';
    let clientSecret = '';
    await test('CARD booking needs no reference and POST /payments returns sheet credentials', async () => {
      const booked = await bookRide(alice);
      rideId = booked.rideId;
      assert.equal(booked.paymentRequired, true);
      const result = ok(
        await call('POST', '/payments', alice.token, { rideId, stripeVersion: '2025-01-27.acacia' }),
        201,
      );
      assert.equal(result.headers.get('cache-control'), 'no-store');
      const { payment, paymentSheet } = result.body.data;
      assert.equal(payment.status, 'REQUIRES_ACTION');
      assert.equal(payment.session.requiredAction, 'CONFIRM_PAYMENT');
      assert.equal(payment.session.hostedPaymentUrl, null);
      assert.equal(payment.session.canResume, true);
      intentId = paymentSheet.paymentIntentId;
      clientSecret = paymentSheet.clientSecret;
      assert.equal(clientSecret, intentOf(intentId).client_secret);
      assert.ok(paymentSheet.customerId.startsWith('cus_'));
      assert.ok(paymentSheet.ephemeralKey.startsWith('ek_test_'));
      assert.equal(paymentSheet.publishableKey, 'pk_test_native_suite');
      assert.equal(stripe.ephemeral.at(-1)!.apiVersion, '2025-01-27.acacia');
      assert.ok(!result.text.includes('sk_test'));

      const replay = await pay(alice, { rideId }, 200);
      assert.equal(replay.paymentSheet.clientSecret, clientSecret);
      const retry = ok(await call('POST', `/payments/${payment.id}/retry`, alice.token, {}), 200);
      assert.equal(retry.body.data.paymentSheet.clientSecret, clientSecret);
      assert.equal(stripe.createdIntents, 1);

      const stored = await prisma.payment.findUniqueOrThrow({
        where: { id: payment.id },
        include: { attempts: true, transactions: true, statusHistory: true },
      });
      assert.ok(!JSON.stringify(stored).includes(clientSecret), 'the client secret is never stored');
    });

    await test('a decline inside the sheet keeps the payment and its intent open', async () => {
      const intent = intentOf(intentId);
      assert.throws(() => confirmIntent(intent, 'declined'));
      await webhook('payment_intent.payment_failed', intent);
      const payment = await paymentRow(rideId);
      assert.equal(payment.status, 'REQUIRES_ACTION');
      assert.equal(payment.failureCode, 'CARD_DECLINED');
      assert.equal(await rideStatus(rideId), 'REQUESTED');
      const confirm = ok(await call('POST', `/payments/${payment.id}/confirm`, alice.token, {}), 200);
      assert.equal(confirm.body.data.payment.status, 'REQUIRES_ACTION');
      assert.equal((await pay(alice, { rideId }, 200)).paymentSheet.clientSecret, clientSecret);
    });

    await test('the SDK confirms the same intent and the driver search starts', async () => {
      const intent = confirmIntent(intentOf(intentId), 'succeeded');
      const payment = await paymentRow(rideId);
      const confirm = ok(await call('POST', `/payments/${payment.id}/confirm`, alice.token, {}), 200);
      assert.equal(confirm.body.data.payment.status, 'SUCCEEDED');
      await webhook('payment_intent.succeeded', intent);
      assert.equal(await rideStatus(rideId), 'SEARCHING');
      assert.equal((await paymentRow(rideId)).failureCode, null);
      assert.equal((await pay(alice, { rideId }, 200)).paymentSheet, null);
    });

    await test('cancelling the paid ride refunds it', async () => {
      await cancelRide(alice, rideId);
      assert.equal((await paymentRow(rideId)).status, 'REFUNDED');
      assert.equal(stripe.refunds.filter((r) => r.payment_intent === intentId).length, 1);
    });

    const aliceCustomer = async (): Promise<string> =>
      (await prisma.customerProfile.findUniqueOrThrow({ where: { id: alice.profileId } }))
        .stripeCustomerId!;
    let card = '';
    let secondCard = '';
    await test('SetupIntent and saved cards all use one Stripe customer per user', async () => {
      const setup = ok(await call('POST', '/payment-methods/setup-intent', alice.token, {}), 201);
      const customerId = await aliceCustomer();
      assert.equal(setup.body.data.customerId, customerId);
      assert.ok(setup.body.data.clientSecret.startsWith('seti_'));
      assert.ok(setup.body.data.ephemeralKey);
      assert.equal(setup.body.data.publishableKey, 'pk_test_native_suite');
      const first = newMethod(customerId); // as the SetupIntent leaves it
      const second = newMethod(); // created by the SDK, not yet attached
      card = await saveCard(alice, first);
      secondCard = await saveCard(alice, second);
      assert.equal(stripe.methods.get(second)!.customer, customerId);
      assert.equal(stripe.customers.size, 1);

      const mallory = await makeCustomer();
      const theft = await call('POST', '/payment-methods', mallory.token, {
        providerMethodId: first,
      });
      assert.ok([400, 409].includes(theft.status), theft.text);
    });

    await test('a saved card needing 3DS is finished in-app, then a new card reuses the intent', async () => {
      const booked = await bookRide(alice);
      stripe.confirmOutcome = 'requires_action';
      const created = await pay(alice, { rideId: booked.rideId, paymentMethodId: card });
      assert.equal(created.payment.status, 'REQUIRES_ACTION');
      assert.equal(created.payment.session.requiredAction, 'use_stripe_sdk');
      assert.equal(created.payment.session.hostedPaymentUrl, null);
      assert.ok(created.paymentSheet.clientSecret);
      const before = stripe.createdIntents;
      stripe.confirmOutcome = 'succeeded';
      const retry = ok(
        await call('POST', `/payments/${created.payment.id}/retry`, alice.token, {
          paymentMethodId: secondCard,
        }),
        200,
      ).body.data;
      assert.equal(retry.payment.status, 'SUCCEEDED');
      assert.equal(stripe.createdIntents, before, 'no second intent');
      await relay();
      assert.equal(await rideStatus(booked.rideId), 'SEARCHING');
      await cancelRide(alice, booked.rideId);
    });

    await test('a declined saved card stays FAILED against late webhooks and retries the same intent', async () => {
      const booked = await bookRide(alice);
      stripe.confirmOutcome = 'declined';
      const created = await pay(alice, { rideId: booked.rideId, paymentMethodId: card });
      assert.equal(created.payment.status, 'FAILED');
      assert.equal(created.payment.failureCode, 'CARD_DECLINED');
      assert.equal(created.paymentSheet, null);
      const row = await paymentRow(booked.rideId);
      const intent = intentOf(row.providerIntentId!);
      await webhook('payment_intent.payment_failed', intent);
      await webhook('payment_intent.requires_action', { ...intent, status: 'requires_action' });
      assert.equal((await paymentRow(booked.rideId)).status, 'FAILED');
      const before = stripe.createdIntents;
      stripe.confirmOutcome = 'succeeded';
      const retry = ok(
        await call('POST', `/payments/${row.id}/retry`, alice.token, {
          paymentMethodId: secondCard,
        }),
        200,
      ).body.data;
      assert.equal(retry.payment.status, 'SUCCEEDED');
      assert.equal(stripe.createdIntents, before);
      await relay();
      await cancelRide(alice, booked.rideId);
    });

    await test('a legacy card on another Stripe customer replaces the intent without cancelling the payment', async () => {
      const booked = await bookRide(alice);
      const created = await pay(alice, { rideId: booked.rideId });
      const oldIntent = created.paymentSheet.paymentIntentId;
      stripe.methods.get(
        (await prisma.paymentMethod.findUniqueOrThrow({ where: { id: card } })).providerMethodId,
      )!.customer = 'cus_legacy';
      const retry = ok(
        await call('POST', `/payments/${created.payment.id}/retry`, alice.token, {
          paymentMethodId: card,
        }),
        200,
      ).body.data;
      assert.equal(retry.payment.status, 'SUCCEEDED');
      assert.equal(intentOf(oldIntent).status, 'canceled');
      await webhook('payment_intent.canceled', intentOf(oldIntent));
      assert.equal((await paymentRow(booked.rideId)).status, 'SUCCEEDED');
      await relay();
      await cancelRide(alice, booked.rideId);
    });

    await test('an authorization confirmed by the SDK is captured on the same intent', async () => {
      const erin = await makeCustomer();
      const booked = await bookRide(erin);
      const created = await pay(erin, { rideId: booked.rideId, paymentType: 'AUTHORIZATION' });
      const intent = confirmIntent(intentOf(created.paymentSheet.paymentIntentId), 'succeeded');
      await webhook('payment_intent.amount_capturable_updated', intent);
      assert.equal((await paymentRow(booked.rideId)).status, 'AUTHORIZED');
      assert.equal(await rideStatus(booked.rideId), 'SEARCHING');
      const captured = await PaymentService.capturePayment(created.payment.id);
      assert.equal(captured.captured, true);
      await cancelRide(erin, booked.rideId);
    });

    await test('cancelling an unpaid ride voids the open intent', async () => {
      const booked = await bookRide(alice);
      const created = await pay(alice, { rideId: booked.rideId });
      await cancelRide(alice, booked.rideId);
      assert.equal(intentOf(created.paymentSheet.paymentIntentId).status, 'canceled');
      assert.equal((await paymentRow(booked.rideId)).status, 'CANCELLED');
    });

    await test('an expired session closes the intent; a retry opens a new one', async () => {
      const bob = await makeCustomer();
      const booked = await bookRide(bob);
      const created = await pay(bob, { rideId: booked.rideId });
      const intent = intentOf(created.paymentSheet.paymentIntentId);
      await runPaymentMaintenance({ now: new Date(Date.now() + 40 * 60_000) });
      assert.equal(intent.status, 'canceled');
      assert.equal(intent.cancellation_reason, 'abandoned');
      await webhook('payment_intent.canceled', intent);
      assert.equal((await paymentRow(booked.rideId)).status, 'EXPIRED');
      const retry = ok(
        await call('POST', `/payments/${created.payment.id}/retry`, bob.token, {}),
        200,
      ).body.data;
      assert.equal(retry.payment.status, 'REQUIRES_ACTION');
      assert.notEqual(retry.paymentSheet.paymentIntentId, intent.id);
      await cancelRide(bob, booked.rideId);
    });

    await test('a fully discounted ride starts searching without any payment', async () => {
      const carol = await makeCustomer();
      const code = `FREE${RUN}`.toUpperCase();
      await prisma.promoCode.create({
        data: {
          code,
          discountType: 'PERCENTAGE',
          discountValue: 100,
          maxGlobalUses: 10,
          validFrom: new Date(Date.now() - 86_400_000),
          validUntil: new Date(Date.now() + 86_400_000),
        },
      });
      const intents = stripe.createdIntents;
      const booked = await bookRide(carol, { promoCode: code });
      assert.equal(booked.paymentRequired, false);
      assert.equal(await rideStatus(booked.rideId), 'SEARCHING');
      await assertRidePrepaid(prisma, booked.rideId);
      const refused = await call('POST', '/payments', carol.token, { rideId: booked.rideId });
      assert.equal(refused.status, 409, refused.text);
      assert.equal(refused.body.code, 'PAYMENT_NOT_REQUIRED');
      assert.equal(stripe.createdIntents, intents);
      await cancelRide(carol, booked.rideId);
    });

    await test('wallet top-up and split payment return sheet credentials', async () => {
      const dave = await makeCustomer();
      const key = () => ({ 'Idempotency-Key': crypto.randomUUID() });
      const topUp = ok(
        await call('POST', '/wallet/top-up', dave.token, { amount: '5.00' }, key()),
        201,
      ).body.data;
      assert.equal(topUp.payment.status, 'REQUIRES_ACTION');
      const intent = confirmIntent(intentOf(topUp.paymentSheet.paymentIntentId), 'succeeded');
      await webhook('payment_intent.succeeded', intent);
      const booked = await bookRide(dave);
      const split = ok(
        await call(
          'POST',
          '/wallet/payments',
          dave.token,
          { rideId: booked.rideId, walletAmount: '2.00' },
          key(),
        ),
        201,
      ).body.data;
      assert.equal(split.payment.mode, 'SPLIT');
      assert.ok(split.paymentSheet.clientSecret);
      const card2 = confirmIntent(intentOf(split.paymentSheet.paymentIntentId), 'succeeded');
      await webhook('payment_intent.succeeded', card2);
      assert.equal(await rideStatus(booked.rideId), 'SEARCHING');
    });

    console.log(`\n${passed} native Stripe checks passed`);
  } finally {
    setPaymentGatewayOverride(null);
    // Only one ACTIVE config may exist per scope, so a leftover one breaks the next suite.
    // Fares and quotes reference it with onDelete: Restrict and must go first.
    if (pricingConfigId) {
      try {
        await prisma.rideFare.deleteMany({ where: { pricingConfigId } });
        await prisma.fareQuote.deleteMany({ where: { pricingConfigId } });
        await prisma.pricingConfig.deleteMany({ where: { id: pricingConfigId } });
      } catch (cleanupError) {
        console.warn('Native Stripe cleanup warning:', cleanupError);
      }
    }
    server.close();
    await prisma.$disconnect();
    redis.disconnect();
  }
}

run()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
