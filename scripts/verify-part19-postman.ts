/** Completeness audit of the Part 19 Postman folder. Read-only: no database or Redis. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const POSTMAN = path.resolve(__dirname, '..', 'postman');
const FOLDER = '19 - Part 19 Driver Earnings & Payouts';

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

const folders = collection.item.filter((item) => item.name.includes('Part 19'));
assert.equal(folders.length, 1, 'expected exactly one Part 19 folder');
const [folder] = folders;
assert.equal(folder.name, FOLDER);
assert.ok(folder.description, 'the folder needs a description');
const requests = folder.item ?? [];
assert.equal(requests.length, 61, `expected 61 requests, found ${requests.length}`);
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
const policies = (base: string): string[] => [
  `GET ${base}`,
  `POST ${base}`,
  `GET ${base}/:id`,
  ...['versions', 'activate', 'deactivate'].map((action) => `POST ${base}/:id/${action}`),
];
const expected = [
  ...['', '/summary', '/by-period', '/:id'].map((suffix) => `GET /driver/earnings${suffix}`),
  ...['', '/summary', '/report', '/:id'].map((suffix) => `GET /operator/driver-earnings${suffix}`),
  ...['', '/summary', '/report', '/issues', '/reconciliation', '/:id'].map(
    (suffix) => `GET /admin/earnings${suffix}`,
  ),
  ...['hold', 'release', 'adjust'].map((action) => `POST /admin/earnings/:id/${action}`),
  ...policies('/admin/earning-policies'),
  ...policies('/operator/earning-policies'),
  'GET /driver/payout-destinations',
  'POST /driver/payout-destinations',
  'POST /driver/payout-destinations/:id/default',
  'DELETE /driver/payout-destinations/:id',
  'GET /admin/payout-destinations',
  'GET /admin/payout-destinations/:id',
  ...['verify', 'reject', 'suspend'].map(
    (action) => `POST /admin/payout-destinations/:id/${action}`,
  ),
  'GET /driver/payouts',
  'POST /driver/payouts',
  'GET /driver/payouts/:id',
  'POST /driver/payouts/:id/cancel',
  'GET /operator/driver-payouts',
  'GET /operator/driver-payouts/:id',
  'POST /operator/driver-payouts/:id/review',
  'GET /admin/payouts',
  'GET /admin/payouts/:id',
  ...['approve', 'reject', 'retry', 'override'].map(
    (action) => `POST /admin/payouts/:id/${action}`,
  ),
  'POST /webhooks/payouts/mock',
];
for (const endpoint of expected)
  assert.ok(present.has(endpoint), `missing Part 19 request: ${endpoint}`);

console.log(
  `Part 19 Postman folder verified: ${requests.length} requests cover ${expected.length} endpoints`,
);
