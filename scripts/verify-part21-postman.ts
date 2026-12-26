/** Completeness audit of the Part 21 Postman folder. Read-only: no database or Redis. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const POSTMAN = path.resolve(__dirname, '..', 'postman');
const FOLDER = '21 - Part 21 Cancellation & Refund Management';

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

const folders = collection.item.filter((item) => item.name.includes('Part 21'));
assert.equal(folders.length, 1, 'expected exactly one Part 21 folder');
const [folder] = folders;
assert.equal(folder.name, FOLDER);
assert.ok(folder.description, 'the folder needs a description');
const requests = folder.item ?? [];
assert.equal(requests.length, 39, `expected 39 requests, found ${requests.length}`);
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
const policy = '/admin/cancellation-policies';
const expected = [
  'GET /rides/:id/cancellation',
  'POST /rides/:id/cancellation/disputes',
  'POST /rides/:id/refund-requests',
  'POST /rides/:id/driver-no-show',
  'GET /refunds',
  'GET /refunds/:id',
  'POST /refunds/:id/disputes',
  'GET /driver/rides/:id/cancellation',
  'POST /driver/rides/:id/cancellation/disputes',
  'POST /driver/rides/:id/no-show',
  'GET /operator/cancellations',
  'GET /operator/cancellations/summary',
  'POST /operator/cancellations/rides/:id/disputes',
  'GET /fleet/cancellations',
  'GET /fleet/cancellations/summary',
  `GET ${policy}`,
  `POST ${policy}`,
  `GET ${policy}/:id`,
  `POST ${policy}/:id/activate`,
  `POST ${policy}/:id/deactivate`,
  'GET /admin/cancellations',
  'GET /admin/cancellations/:id',
  ...['review', 'reason-correction', 'fee-adjustments'].map(
    (action) => `POST /admin/cancellations/:id/${action}`,
  ),
  'GET /admin/no-shows',
  'POST /admin/no-shows/:id/review',
  'GET /admin/refunds',
  'GET /admin/refunds/:id',
  'POST /admin/refunds/:id/approve',
  'POST /admin/refunds/:id/reject',
  'POST /admin/rides/:id/refund',
  'GET /admin/refund-disputes',
  'POST /admin/refund-disputes/:id/resolve',
];
for (const endpoint of expected)
  assert.ok(present.has(endpoint), `missing Part 21 request: ${endpoint}`);

console.log(
  `Part 21 Postman folder verified: ${requests.length} requests cover ${expected.length} endpoints`,
);
