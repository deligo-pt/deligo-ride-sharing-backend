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
assert.equal(requests.length, 20, `expected 20 Part 17 requests, found ${requests.length}`);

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

const part17Folders = collection.item.filter((item) => item.name.includes('Part 17'));
assert.equal(
  part17Folders.length,
  1,
  `expected one Part 17 folder, found ${part17Folders.map((item) => item.name).join(', ')}`,
);

const raw = requests.map((item) => `${item.request?.method ?? ''} ${item.request?.url?.raw ?? ''}`);
for (const required of [
  'GET {{baseUrl}}/payments/config',
  'POST {{baseUrl}}/payment-methods/setup-intent',
  'GET {{baseUrl}}/payment-methods',
  'POST {{baseUrl}}/payment-methods',
  'POST {{baseUrl}}/payments',
  'GET {{baseUrl}}/payments?limit=50',
  'GET {{baseUrl}}/payments/{{part17PaymentId}}',
  'GET {{baseUrl}}/payments/{{part17PaymentId}}/status',
  'POST {{baseUrl}}/payments/{{part17PaymentId}}/confirm',
  'POST {{baseUrl}}/payments/{{part17PaymentId}}/retry',
  'DELETE {{baseUrl}}/payment-methods/{{part17PaymentMethodId}}',
  'POST {{baseUrl}}/webhooks/payments/{{part17WebhookProvider}}',
  'GET {{baseUrl}}/admin/payments?limit=50',
  'GET {{baseUrl}}/admin/payments/{{part17PaymentId}}',
  'GET {{baseUrl}}/admin/payments/{{part17PaymentId}}/history',
  'POST {{baseUrl}}/admin/payments/{{part17PaymentId}}/refund',
  'POST {{baseUrl}}/admin/approvals/{{part17ApprovalId}}/approve',
  'GET {{baseUrl}}/admin/payments/reconciliation?limit=50',
  'GET {{baseUrl}}/admin/payments/discrepancies?limit=50',
]) {
  assert.ok(raw.includes(required), `missing Part 17 Postman request: ${required}`);
}

const envKeys = environment.values.map((row) => row.key);
for (const key of [
  'part17Provider',
  'part17ProviderMethodId',
  'part17PaymentIntentId',
  'part17PaymentId',
  'part17PaymentReference',
  'part17PaymentAmount',
  'part17PaymentMethodId',
  'part17RefundIdempotencyKey',
  'part17RefundId',
  'part17CheckerToken',
  'part17ApprovalId',
  'part17ApprovalPayloadHash',
  'part17WebhookProvider',
  'part17WebhookEventId',
  'part17WebhookBody',
  'part17WebhookSignature',
  'part17WebhookStripeSignature',
  'stripeSecretKey',
  'stripeWebhookSecret',
  'mockWebhookSecret',
]) {
  assert.ok(envKeys.includes(key), `missing Part 17 environment key: ${key}`);
}
assert.equal(
  envKeys.some((key) => key.startsWith('part17Stripe')),
  false,
  'legacy duplicate part17Stripe environment keys must not remain',
);
assert.equal(
  collection.item.some((item) => item.name.toLowerCase().includes('stripe test mode')),
  false,
  'duplicate Stripe-specific Part 17 folder must not exist',
);

console.log(
  'Part 17 Postman collection verified: one folder, 20 provider-aware requests, environment keys present, no duplicates',
);
