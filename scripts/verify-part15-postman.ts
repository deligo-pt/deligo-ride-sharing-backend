/**
 * Duplicate + completeness audit for the Part 15 Postman folder.
 *
 * Fails if the folder is missing/duplicated, if request names or environment keys are duplicated,
 * if a required Part 15 endpoint/variable is missing, if saved example responses exist, or if any
 * used {{variable}} is undefined. Read-only: no database or Redis.
 *
 * Run: `npm run postman:verify:part15`
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '..');
const COLLECTION = path.join(ROOT, 'postman', 'DeliGo Ride-Sharing API.postman_collection.json');
const ENVIRONMENT = path.join(ROOT, 'postman', 'DeliGo-TVDE-Local.postman_environment.json');
const FOLDER = '15 - Part 15 Real-Time Location Tracking';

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

const topFolderNames = collection.item.map((item) => item.name);
assert.equal(
  new Set(topFolderNames).size,
  topFolderNames.length,
  'duplicate top-level Postman folder names exist',
);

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
assert.ok(requests.length >= 19, `expected at least 19 Part 15 requests, found ${requests.length}`);

const names = new Set<string>();
for (const request of requests) {
  assert.ok(!names.has(request.name), `duplicate Part 15 request name: ${request.name}`);
  names.add(request.name);
  assert.ok(request.request?.description, `${request.name} has no description`);
  const tests = request.event?.find((event) => event.listen === 'test');
  assert.ok(tests?.script?.exec?.length, `${request.name} has no test script`);
  assert.equal(request.response?.length ?? 0, 0, `${request.name} must not include saved example responses`);
  assert.ok(
    String(request.request?.url?.raw ?? '').startsWith('{{baseUrl}}/'),
    `${request.name} must start with {{baseUrl}}/`,
  );
}

const raw = requests.map((item) => `${item.request?.method ?? ''} ${item.request?.url?.raw ?? ''}`);
const required = [
  'POST {{baseUrl}}/driver/location',
  'GET {{baseUrl}}/driver/location/current',
  'GET {{baseUrl}}/driver/location/status',
  'PATCH {{baseUrl}}/driver/location/tracking',
  'GET {{baseUrl}}/rides/{{part15RideId}}/tracking',
  'GET {{baseUrl}}/rides/{{part15RideId}}/tracking/status',
  'GET {{baseUrl}}/operator/drivers/locations',
  'GET {{baseUrl}}/operator/drivers/{{part15OtherDriverId}}/location',
  'GET {{baseUrl}}/fleet-manager/drivers/locations',
  'GET {{baseUrl}}/fleet-manager/drivers/{{part15DriverProfileId}}/location',
  'GET {{baseUrl}}/admin/drivers/locations',
  'GET {{baseUrl}}/admin/drivers/{{part15DriverProfileId}}/location/history?page=1&limit=10&reason=PostmanPart15Access',
  'GET {{baseUrl}}/admin/location/monitoring',
  'POST {{baseUrl}}/admin/location/geofences',
  'PATCH {{baseUrl}}/admin/location/geofences/{{part15GeofenceId}}',
];
for (const endpoint of required) {
  assert.ok(raw.includes(endpoint), `Part 15 Postman collection is missing: ${endpoint}`);
}

const envKeys = environment.values.map((entry) => entry.key);
const duplicates = envKeys.filter((key, index) => envKeys.indexOf(key) !== index);
assert.deepEqual(duplicates, [], `environment has duplicate keys: ${duplicates.join(', ')}`);

const requiredEnvKeys = [
  'part15CustomerToken',
  'part15OtherCustomerToken',
  'part15DriverToken',
  'part15OperatorToken',
  'part15FleetManagerToken',
  'part15AdminToken',
  'part15DriverProfileId',
  'part15RideId',
  'part15OtherDriverId',
  'part15Latitude',
  'part15Longitude',
  'part15Sequence',
  'part15Timestamp',
  'part15GeofenceId',
];
for (const key of requiredEnvKeys) {
  assert.ok(envKeys.includes(key), `environment is missing ${key}`);
}

const envKeySet = new Set(envKeys);
const usedVariables = new Set<string>();
for (const match of JSON.stringify(folders[0]).matchAll(/\{\{([^}]+)\}\}/g)) {
  usedVariables.add(match[1]);
}
for (const variable of usedVariables) {
  assert.ok(envKeySet.has(variable), `Part 15 uses {{${variable}}} but the environment has no such key`);
}

const postmanFiles = fs.readdirSync(path.join(ROOT, 'postman')).filter((file) => file.endsWith('.json') && !file.endsWith('.local.json'));
assert.deepEqual(
  postmanFiles.sort(),
  ['DeliGo Ride-Sharing API.postman_collection.json', 'DeliGo-TVDE-Local.postman_environment.json'].sort(),
  'postman/ must contain exactly one collection and one environment JSON file',
);

console.log(
  `Part 15 Postman audit passed: ${requests.length} requests, no duplicate folder/request/env keys or saved examples.`,
);
