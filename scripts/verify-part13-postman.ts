/**
 * Duplicate audit for the Part 13 Postman folder.
 *
 * Fails if the folder is missing or duplicated, if a request name is duplicated, or if a required
 * Part 13 endpoint is not covered. Read-only: no database or Redis.
 *
 * Run: `npm run postman:verify:part13`
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '..');
const COLLECTION = path.join(ROOT, 'postman', 'DeliGo Ride-Sharing API.postman_collection.json');
const ENVIRONMENT = path.join(ROOT, 'postman', 'DeliGo-TVDE-Local.postman_environment.json');
const FOLDER = '13 - Part 13 Ride Management';

interface Item {
  name: string;
  item?: Item[];
  request?: { method?: string; url?: { raw?: string } };
}

const collection = JSON.parse(fs.readFileSync(COLLECTION, 'utf8')) as { item: Item[] };
const environment = JSON.parse(fs.readFileSync(ENVIRONMENT, 'utf8')) as {
  values: Array<{ key: string }>;
};

const folders = collection.item.filter((item) => item.name === FOLDER);
assert.equal(folders.length, 1, `expected exactly one "${FOLDER}" folder, found ${folders.length}`);

const requests = (folders[0].item ?? []).filter((item) => item.request);
assert.ok(requests.length >= 40, `expected at least 40 Part 13 requests, found ${requests.length}`);

const names = new Set<string>();
for (const request of requests) {
  assert.ok(!names.has(request.name), `duplicate Part 13 request name: ${request.name}`);
  names.add(request.name);
}

const raw = requests.map((item) => `${item.request?.method ?? ''} ${item.request?.url?.raw ?? ''}`);

const required = [
  'POST {{baseUrl}}/rides',
  'POST {{baseUrl}}/rides/{{part13CancelRideId}}/cancel',
  'GET {{baseUrl}}/rides/{{part13RideId}}/tracking',
  'PATCH {{baseUrl}}/rides/{{part13RideId}}/accept',
  'POST {{baseUrl}}/driver/rides/{{part13RideId}}/arriving',
  'POST {{baseUrl}}/driver/rides/{{part13RideId}}/arrived',
  'POST {{baseUrl}}/driver/rides/{{part13RideId}}/start',
  'POST {{baseUrl}}/driver/rides/{{part13RideId}}/complete',
  'GET {{baseUrl}}/driver/rides/current',
  'GET {{baseUrl}}/operator/rides',
  'GET {{baseUrl}}/fleet-manager/rides',
  'GET {{baseUrl}}/admin/rides/metrics',
  'GET {{baseUrl}}/admin/rides/{{part13RideId}}/history',
  'GET {{baseUrl}}/operator/rides/{{part13RideId}}',
  'GET {{baseUrl}}/fleet-manager/rides/{{part13RideId}}',
  'POST {{baseUrl}}/admin/rides/{{part13AdminRideId}}/reassign',
  'POST {{baseUrl}}/admin/rides/{{part13AdminRideId}}/cancel',
  'POST {{baseUrl}}/admin/rides/{{part13ExceptionalRideId}}/cancel',
  'POST {{baseUrl}}/driver/rides/{{part13DriverCancelRideId}}/cancel',
];

for (const endpoint of required) {
  assert.ok(raw.includes(endpoint), `Part 13 Postman collection is missing: ${endpoint}`);
}

for (const key of [
  'part13RideId',
  'part13RideReference',
  'part13CancelRideId',
  'part13AdminRideId',
  'part13ExceptionalRideId',
  'part13DriverCancelRideId',
  'part13OtherCustomerToken',
  'part13SecondDriverToken',
]) {
  assert.ok(
    environment.values.some((value) => value.key === key),
    `environment is missing ${key}`,
  );
}

console.log(`Part 13 Postman audit passed: ${requests.length} requests, no duplicates.`);
