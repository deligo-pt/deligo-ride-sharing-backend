/**
 * Duplicate + completeness audit for the Part 14 Postman folder.
 *
 * Fails if the folder is missing/duplicated, if request names or environment keys are duplicated,
 * if a required Part 14 endpoint/variable is missing, if saved example responses exist, or if any
 * used {{variable}} is undefined. Read-only: no database or Redis.
 *
 * Run: `npm run postman:verify:part14`
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '..');
const COLLECTION = path.join(ROOT, 'postman', 'DeliGo Ride-Sharing API.postman_collection.json');
const ENVIRONMENT = path.join(ROOT, 'postman', 'DeliGo-TVDE-Local.postman_environment.json');
const FOLDER = '14 - Part 14 Ride Matching & Dispatch';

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

const folders = collection.item.filter((item) => item.name === FOLDER);
assert.equal(folders.length, 1, `expected exactly one "${FOLDER}" folder, found ${folders.length}`);

const requests = (folders[0].item ?? []).filter((item) => item.request);
assert.ok(requests.length >= 30, `expected at least 30 Part 14 requests, found ${requests.length}`);

const names = new Set<string>();
for (const request of requests) {
  assert.ok(!names.has(request.name), `duplicate Part 14 request name: ${request.name}`);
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
  'GET {{baseUrl}}/driver/dispatch/offers',
  'POST {{baseUrl}}/driver/dispatch/offers/{{part14OfferId}}/accept',
  'POST {{baseUrl}}/driver/dispatch/offers/{{part14RejectOfferId}}/reject',
  'GET {{baseUrl}}/driver/dispatch/status',
  'PATCH {{baseUrl}}/driver/dispatch/availability',
  'GET {{baseUrl}}/admin/dispatch/sessions',
  'GET {{baseUrl}}/admin/dispatch/sessions/{{part14SessionId}}',
  'GET {{baseUrl}}/admin/dispatch/rides/{{part14RideId}}/attempts',
  'POST {{baseUrl}}/admin/dispatch/rides/{{part14StopRideId}}/retry',
  'POST {{baseUrl}}/admin/dispatch/rides/{{part14StopRideId}}/cancel',
  'PATCH {{baseUrl}}/rides/{{part14RideId}}/accept',
];
for (const endpoint of required) {
  assert.ok(raw.includes(endpoint), `Part 14 Postman collection is missing: ${endpoint}`);
}

const envKeys = environment.values.map((entry) => entry.key);
const duplicates = envKeys.filter((key, index) => envKeys.indexOf(key) !== index);
assert.deepEqual(duplicates, [], `environment has duplicate keys: ${duplicates.join(', ')}`);

const requiredEnvKeys = [
  'part14CustomerToken',
  'part14DriverToken',
  'part14SecondDriverToken',
  'part14AdminToken',
  'part14DriverProfileId',
  'part14SecondDriverProfileId',
  'part14UnknownOfferId',
  'part14RideId',
  'part14OfferId',
  'part14SessionId',
  'part14RejectRideId',
  'part14RejectOfferId',
  'part14StopRideId',
  'part14StopSessionId',
  'part14RetriedSessionId',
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
  assert.ok(envKeySet.has(variable), `Part 14 uses {{${variable}}} but the environment has no such key`);
}

const postmanFiles = fs.readdirSync(path.join(ROOT, 'postman')).filter((file) => file.endsWith('.json') && !file.endsWith('.local.json'));
assert.deepEqual(
  postmanFiles.sort(),
  ['DeliGo Ride-Sharing API.postman_collection.json', 'DeliGo-TVDE-Local.postman_environment.json'].sort(),
  'postman/ must contain exactly one collection and one environment JSON file',
);

console.log(
  `Part 14 Postman audit passed: ${requests.length} requests, no duplicate folder/request/env keys or saved examples.`,
);
