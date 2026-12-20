/**
 * Duplicate + completeness audit for the Part 17 Postman folder.
 * Read-only: no database or Redis.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '..');
const COLLECTION = path.join(ROOT, 'postman', 'DeliGo Ride-Sharing API.postman_collection.json');
const ENVIRONMENT = path.join(ROOT, 'postman', 'DeliGo-TVDE-Local.postman_environment.json');
const FOLDER = '17 - Part 17 Payment Management';

interface Item {
  name: string;
  description?: string;
  item?: Item[];
  request?: { method?: string; url?: { raw?: string }; description?: string };
  event?: Array<{ listen?: string; script?: { exec?: string[] } }>;
  response?: unknown[];
}

const collection = JSON.parse(fs.readFileSync(COLLECTION, 'utf8')) as { item: Item[] };
const environment = JSON.parse(fs.readFileSync(ENVIRONMENT, 'utf8')) as {
  values: Array<{ key: string; value?: string }>;
};

const topNames = collection.item.map((item) => item.name);
assert.equal(new Set(topNames).size, topNames.length, 'duplicate top-level Postman folder names');

const allRequestNames = collection.item.flatMap((item) =>
  (item.item ?? []).filter((child) => child.request).map((child) => child.name),
);
assert.equal(
  new Set(allRequestNames).size,
  allRequestNames.length,
  'duplicate request names exist in the Postman collection',
);

const folders = collection.item.filter((item) => item.name === FOLDER);
assert.equal(folders.length, 1, `expected exactly one "${FOLDER}" folder, found ${folders.length}`);
assert.ok(folders[0].description, 'Part 17 folder needs a description');
const requests = (folders[0].item ?? []).filter((item) => item.request);
assert.equal(requests.length, 16, `expected 16 Part 17 requests, found ${requests.length}`);

const names = new Set<string>();
for (const request of requests) {
  assert.ok(!names.has(request.name), `duplicate Part 17 request name: ${request.name}`);
  names.add(request.name);
  assert.ok(request.request?.description, `${request.name} has no description`);
  const tests = request.event?.find((event) => event.listen === 'test');
  assert.ok(tests?.script?.exec?.length, `${request.name} has no test script`);
  assert.equal(request.response?.length ?? 0, 0, `${request.name} must not include saved examples`);
  assert.ok(
    String(request.request?.url?.raw ?? '').startsWith('{{baseUrl}}/'),
    `${request.name} must start with {{baseUrl}}/`,
  );
}

const raw = requests.map((item) => `${item.request?.method ?? ''} ${item.request?.url?.raw ?? ''}`);
for (const required of [
  'POST {{baseUrl}}/payments',
  'GET {{baseUrl}}/payments?limit=50',
  'GET {{baseUrl}}/payments/{{part17PaymentId}}',
  'GET {{baseUrl}}/payments/{{part17PaymentId}}/status',
  'POST {{baseUrl}}/payments/{{part17PaymentId}}/confirm',
  'POST {{baseUrl}}/payments/{{part17PaymentId}}/retry',
  'GET {{baseUrl}}/payment-methods',
  'POST {{baseUrl}}/payment-methods',
  'DELETE {{baseUrl}}/payment-methods/{{part17PaymentMethodId}}',
  'POST {{baseUrl}}/webhooks/payments/mock',
  'GET {{baseUrl}}/admin/payments?limit=50',
  'GET {{baseUrl}}/admin/payments/{{part17PaymentId}}',
  'GET {{baseUrl}}/admin/payments/{{part17PaymentId}}/history',
  'POST {{baseUrl}}/admin/payments/{{part17PaymentId}}/refund',
  'GET {{baseUrl}}/admin/payments/reconciliation?limit=50',
  'GET {{baseUrl}}/admin/payments/discrepancies?limit=50',
]) {
  assert.ok(raw.includes(required), `missing Part 17 Postman request: ${required}`);
}

const envKeys = environment.values.map((row) => row.key);
for (const key of [
  'part17Run',
  'part17CustomerToken',
  'part17AdminToken',
  'part17RideId',
  'part17PaymentId',
  'part17PaymentReference',
  'part17PaymentAmount',
  'part17PaymentMethodId',
  'part17RefundIdempotencyKey',
  'part17RefundId',
  'part17WebhookEventId',
  'part17WebhookBody',
  'part17WebhookSignature',
]) {
  assert.ok(envKeys.includes(key), `missing Part 17 environment key: ${key}`);
}

const stripeFolderName = '17B - Part 17 Stripe Test Mode';
const stripeFolders = collection.item.filter((item) => item.name === stripeFolderName);
assert.equal(
  stripeFolders.length,
  1,
  `expected exactly one "${stripeFolderName}" folder, found ${stripeFolders.length}`,
);
const stripeRequests = (stripeFolders[0].item ?? []).filter((item) => item.request);
assert.equal(
  stripeRequests.length,
  11,
  `expected 11 Part 17 Stripe requests, found ${stripeRequests.length}`,
);

const stripeNames = new Set<string>();
for (const request of stripeRequests) {
  assert.ok(!stripeNames.has(request.name), `duplicate Part 17 Stripe request name: ${request.name}`);
  stripeNames.add(request.name);
  assert.ok(request.request?.description, `${request.name} has no description`);
  const tests = request.event?.find((event) => event.listen === 'test');
  assert.ok(tests?.script?.exec?.length, `${request.name} has no test script`);
  assert.equal(request.response?.length ?? 0, 0, `${request.name} must not include saved examples`);
  const rawUrl = String(request.request?.url?.raw ?? '');
  assert.ok(
    rawUrl.startsWith('{{baseUrl}}/') || rawUrl === 'https://api.stripe.com/v1/payment_methods',
    `${request.name} has an unexpected URL`,
  );
}

const stripeRaw = stripeRequests.map(
  (item) => `${item.request?.method ?? ''} ${item.request?.url?.raw ?? ''}`,
);
for (const required of [
  'POST https://api.stripe.com/v1/payment_methods',
  'POST {{baseUrl}}/payment-methods',
  'POST {{baseUrl}}/payments',
  'GET {{baseUrl}}/payments/{{part17StripePaymentId}}',
  'POST {{baseUrl}}/payments/{{part17StripePaymentId}}/confirm',
  'POST {{baseUrl}}/webhooks/payments/stripe',
  'GET {{baseUrl}}/admin/payments?limit=50&provider=STRIPE',
  'GET {{baseUrl}}/admin/payments/{{part17StripePaymentId}}',
  'POST {{baseUrl}}/admin/payments/{{part17StripePaymentId}}/refund',
  'GET {{baseUrl}}/admin/payments/{{part17StripePaymentId}}/history',
  'DELETE {{baseUrl}}/payment-methods/{{part17StripeLocalMethodId}}',
]) {
  assert.ok(stripeRaw.includes(required), `missing Part 17 Stripe Postman request: ${required}`);
}

for (const key of [
  'stripeSecretKey',
  'stripeWebhookSecret',
  'part17StripeRun',
  'part17StripePaymentMethodId',
  'part17StripeLocalMethodId',
  'part17StripePaymentId',
  'part17StripePaymentReference',
  'part17StripePaymentAmount',
  'part17StripePaymentIntentId',
  'part17StripeRefundId',
  'part17StripeWebhookBody',
  'part17StripeWebhookTimestamp',
  'part17StripeWebhookSignature',
]) {
  assert.ok(envKeys.includes(key), `missing Part 17 Stripe environment key: ${key}`);
}

console.log(
  'Part 17 Postman folders verified: 16 mock requests and 11 Stripe requests, environment keys present, no duplicates',
);
