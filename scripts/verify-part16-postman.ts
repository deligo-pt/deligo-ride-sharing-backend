/**
 * Duplicate + completeness audit for the Part 16 Postman folder.
 * Read-only: no database or Redis.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '..');
const COLLECTION = path.join(ROOT, 'postman', 'DeliGo Ride-Sharing API.postman_collection.json');
const ENVIRONMENT = path.join(ROOT, 'postman', 'DeliGo-TVDE-Local.postman_environment.json');
const FOLDER = '16 - Part 16 Fare Calculation & Pricing';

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
const requests = (folders[0].item ?? []).filter((item) => item.request);
assert.equal(requests.length, 16, `expected 16 Part 16 requests, found ${requests.length}`);

const names = new Set<string>();
for (const request of requests) {
  assert.ok(!names.has(request.name), `duplicate Part 16 request name: ${request.name}`);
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
  'POST {{baseUrl}}/admin/pricing/configs',
  'GET {{baseUrl}}/admin/pricing/configs?limit=50',
  'PATCH {{baseUrl}}/admin/pricing/configs/{{part16ConfigId}}',
  'POST {{baseUrl}}/admin/pricing/configs/{{part16ConfigId}}/activate',
  'POST {{baseUrl}}/admin/approvals/{{part16ApprovalId}}/approve',
  'GET {{baseUrl}}/admin/pricing/configs/{{part16ConfigId}}',
  'GET {{baseUrl}}/admin/pricing/history?pricingConfigId={{part16ConfigId}}&limit=50',
  'GET {{baseUrl}}/admin/pricing/monitoring',
  'POST {{baseUrl}}/pricing/estimate',
  'GET {{baseUrl}}/pricing/quotes/{{part16QuoteId}}',
  'POST {{baseUrl}}/pricing/quotes/{{part16QuoteId}}/accept',
  'GET {{baseUrl}}/rides/{{part16RideId}}/fare',
  'GET {{baseUrl}}/admin/rides/{{part16RideId}}/fare',
  'POST {{baseUrl}}/admin/rides/{{part16RideId}}/fare-adjustments',
  'GET {{baseUrl}}/admin/rides/{{part16RideId}}/fare-adjustments?limit=50',
]) {
  assert.ok(raw.includes(required), `missing Part 16 Postman request: ${required}`);
}

const envKeys = environment.values.map((row) => row.key);
assert.equal(new Set(envKeys).size, envKeys.length, 'duplicate environment variable keys');
for (const key of [
  'part16AdminToken',
  'part16SuperAdminToken',
  'part16CustomerToken',
  'part16ConfigId',
  'part16ApprovalId',
  'part16ApprovalHash',
  'part16QuoteId',
  'part16RideId',
  'part16AdjustmentId',
  'part16Run',
]) {
  assert.ok(envKeys.includes(key), `missing environment variable ${key}`);
}

const variables = new Set<string>();
for (const request of requests) {
  const text = JSON.stringify(request);
  for (const match of text.matchAll(/\{\{([^}]+)\}\}/g)) variables.add(match[1]);
}
for (const variable of variables) {
  assert.ok(envKeys.includes(variable), `used but undefined environment variable: {{${variable}}}`);
}

console.log(
  `Part 16 Postman folder verified: ${requests.length} requests, ${variables.size} variables.`,
);
