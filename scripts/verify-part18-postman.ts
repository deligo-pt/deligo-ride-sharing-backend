/**
 * Duplicate + completeness audit for the Part 18 Postman folder.
 * Read-only: no database or Redis.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '..');
const COLLECTION = path.join(ROOT, 'postman', 'DeliGo Ride-Sharing API.postman_collection.json');
const ENVIRONMENT = path.join(ROOT, 'postman', 'DeliGo-TVDE-Local.postman_environment.json');
const FOLDER = '18 - Part 18 Wallet & Transaction Management';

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
assert.ok(folders[0].description, 'Part 18 folder needs a description');
const requests = (folders[0].item ?? []).filter((item) => item.request);
assert.equal(requests.length, 24, `expected 24 Part 18 requests, found ${requests.length}`);

const names = new Set<string>();
for (const request of requests) {
  assert.ok(!names.has(request.name), `duplicate Part 18 request name: ${request.name}`);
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

const part18Folders = collection.item.filter((item) => item.name.includes('Part 18'));
assert.equal(part18Folders.length, 1, 'expected one Part 18 folder');

const raw = requests.map((item) => `${item.request?.method ?? ''} ${item.request?.url?.raw ?? ''}`);
for (const required of [
  'GET {{baseUrl}}/wallet',
  'GET {{baseUrl}}/wallet/balance',
  'GET {{baseUrl}}/wallet/transactions?limit=20',
  'POST {{baseUrl}}/wallet/top-up',
  'POST {{baseUrl}}/wallet/payments',
  'GET {{baseUrl}}/admin/wallets?limit=20',
  'GET {{baseUrl}}/admin/wallets/{{part18WalletId}}',
  'GET {{baseUrl}}/admin/wallets/{{part18WalletId}}/transactions',
  'POST {{baseUrl}}/admin/wallets/{{part18WalletId}}/adjustments',
  'PATCH {{baseUrl}}/admin/wallets/{{part18WalletId}}/status',
  'POST {{baseUrl}}/admin/approvals/{{part18ApprovalId}}/approve',
  'GET {{baseUrl}}/admin/ledger/transactions?limit=20',
  'GET {{baseUrl}}/admin/ledger/reconciliation?limit=20',
]) {
  assert.ok(raw.includes(required), `missing Part 18 Postman request: ${required}`);
}

// Every {{variable}} a Part 18 request uses must exist in the environment or be set by the runner.
const envKeys = new Set(environment.values.map((row) => row.key));
const builtIn = new Set(['baseUrl']);
const used = new Set<string>();
for (const request of requests) {
  const text = JSON.stringify(request.request);
  for (const match of text.matchAll(/\{\{(\w+)\}\}/g)) used.add(match[1]);
}
for (const variable of used) {
  assert.ok(builtIn.has(variable) || envKeys.has(variable), `environment is missing ${variable}`);
}

console.log(
  `Part 18 Postman collection verified: one folder, ${requests.length} requests, ${used.size} environment variables present, no duplicates`,
);
