/** Completeness audit of the Part 20 Postman folder. Read-only: no database or Redis. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const POSTMAN = path.resolve(__dirname, '..', 'postman');
const FOLDER = '20 - Part 20 Operator Revenue & Settlement';

interface Item {
  name: string;
  description?: string;
  item?: Item[];
  request?: { method: string; url: { raw: string }; description?: string };
  event?: Array<{ listen: string; script: { exec?: string[] } }>;
  response?: unknown[];
}
const read = <T>(file: string): T =>
  JSON.parse(fs.readFileSync(path.join(POSTMAN, file), 'utf8')) as T;
const collection = read<{ item: Item[] }>('DeliGo Ride-Sharing API.postman_collection.json');
const environment = read<{ values: Array<{ key: string }> }>(
  'DeliGo-TVDE-Local.postman_environment.json',
);

const folders = collection.item.filter((item) => item.name.includes('Part 20'));
assert.equal(folders.length, 1, 'expected exactly one Part 20 folder');
const [folder] = folders;
assert.equal(folder.name, FOLDER);
assert.ok(folder.description, 'the folder needs a description');
const requests = folder.item ?? [];
assert.equal(requests.length, 52, `expected 52 requests, found ${requests.length}`);
assert.equal(
  new Set(requests.map((item) => item.name)).size,
  requests.length,
  'duplicate request names',
);

const variables = new Set(environment.values.map((entry) => entry.key));
for (const item of requests) {
  assert.ok(item.request?.description, `${item.name} has no description`);
  assert.ok(
    item.event?.some((event) => event.listen === 'test' && event.script.exec?.length),
    `${item.name} has no test`,
  );
  assert.equal(item.response?.length ?? 0, 0, `${item.name} must not include saved examples`);
  for (const [, name] of JSON.stringify(item.request).matchAll(/\{\{(\w+)\}\}/g)) {
    assert.ok(
      variables.has(name),
      `${item.name} uses ${name}, which the environment does not define`,
    );
  }
}

const present = new Set(
  requests.map(
    ({ request }) =>
      `${request!.method} ${request!.url.raw
        .split('?')[0]
        .replace('{{baseUrl}}', '')
        .replace(/\{\{\w+\}\}/g, ':id')}`,
  ),
);
const settlementAccount = '/admin/operator-settlement-destinations/:id';
const expected = [
  ...['summary', 'revenue', 'revenue/:id', 'settlements', 'settlements/:id', 'adjustments'].map(
    (path) => `GET /operator/finance/${path}`,
  ),
  'GET /operator/finance/reports',
  'GET /operator/finance/destinations',
  'POST /operator/finance/destinations',
  'PATCH /operator/finance/destinations/:id',
  'POST /operator/finance/settlements',
  'POST /operator/finance/settlements/:id/cancel',
  ...['summary', 'revenue', 'driver-earnings', 'settlements', 'reports'].map(
    (path) => `GET /fleet/finance/${path}`,
  ),
  'GET /admin/operators/finance',
  'GET /admin/operators/:id/finance',
  'PUT /admin/operators/:id/finance/settlement-configuration',
  'POST /admin/operators/:id/finance/adjustments',
  'POST /admin/operators/:id/finance/holds',
  'POST /admin/operators/:id/finance/holds/:id/release',
  'GET /admin/operator-revenue',
  'GET /admin/operator-revenue/:id',
  'GET /admin/operator-settlements',
  'GET /admin/operator-settlements/:id',
  ...['approve', 'reject', 'retry'].map(
    (action) => `POST /admin/operator-settlements/:id/${action}`,
  ),
  ...['verify', 'reject', 'suspend'].map((action) => `POST ${settlementAccount}/${action}`),
  'GET /admin/operator-agreements',
  'POST /admin/operator-agreements',
  'GET /admin/operator-agreements/:id',
  ...['versions', 'submit', 'suspend', 'activate', 'terminate'].map(
    (action) => `POST /admin/operator-agreements/:id/${action}`,
  ),
  'POST /webhooks/operator-settlements/status',
];
for (const endpoint of expected)
  assert.ok(present.has(endpoint), `missing Part 20 request: ${endpoint}`);

console.log(
  `Part 20 Postman folder verified: ${requests.length} requests cover ${expected.length} endpoints`,
);
