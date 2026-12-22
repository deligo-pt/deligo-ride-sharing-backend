/**
 * Structural verification for the Part 7 (Vehicle management) section of the unified Postman
 * collection and environment. The requests live in sub-folders of the role panels, listed in
 * `PART7_FOLDERS`; the sign-in requests they depend on live in `01 - Shared Authentication`.
 *
 * Run: `npm run postman:verify:part7`
 */
import fs from 'node:fs';
import path from 'node:path';

interface PostmanUrl {
  raw: string;
  host: string[];
  path: string[];
}

interface PostmanRequest {
  method: string;
  url: PostmanUrl | string;
  description?: string;
}

interface PostmanEvent {
  listen: string;
  script: { exec?: string[] };
}

interface PostmanItem {
  name: string;
  item?: PostmanItem[];
  request?: PostmanRequest;
  event?: PostmanEvent[];
}

interface PostmanCollection {
  info: { name: string; schema: string; description?: string };
  item: PostmanItem[];
}

interface PostmanEnvironment {
  values: { key: string; value: string }[];
}

const ROOT = path.resolve(__dirname, '..');
const COLLECTION_PATH = path.join(ROOT, 'postman', 'DeliGo Ride-Sharing API.postman_collection.json');
const ENVIRONMENT_PATH = path.join(ROOT, 'postman', 'DeliGo-TVDE-Local.postman_environment.json');

const collection = JSON.parse(fs.readFileSync(COLLECTION_PATH, 'utf8')) as PostmanCollection;
const environment = JSON.parse(
  fs.readFileSync(ENVIRONMENT_PATH, 'utf8'),
) as PostmanEnvironment;

const failures: string[] = [];
const check = (condition: boolean, message: string): void => {
  if (!condition) failures.push(message);
};

const rawUrl = (request: PostmanRequest): string =>
  typeof request.url === 'string' ? request.url : request.url.raw;

const PART7_FOLDERS: ReadonlyArray<readonly [panel: string, folder: string]> = [
  ['03 - Driver Panel', 'Vehicle'],
  ['04 - TVDE Operator Panel', 'Vehicles and Documents'],
  ['05 - Fleet Manager Panel', 'Vehicle lifecycle'],
  ['06 - Admin Panel', 'Vehicle review'],
];

const findFolder = (panel: string, folder: string): PostmanItem | undefined =>
  collection.item
    .find((entry) => entry.name === panel)
    ?.item?.find((entry) => entry.name === folder);

const requests = PART7_FOLDERS.flatMap(([panel, folder]) => {
  const items = findFolder(panel, folder)?.item;
  check(Boolean(items?.length), `Missing or empty folder "${panel} / ${folder}"`);
  return items ?? [];
});
check(requests.length >= 35, `Expected at least 35 requests, found ${requests.length}`);

const normalize = (request: PostmanRequest): string => {
  const method = request.method.toUpperCase();
  const url = rawUrl(request)
    .replace('{{baseUrl}}', '')
    .split('?')[0]
    .replace(/\{\{[^}]+DocId\}\}/g, '{{documentId}}');
  return `${method} ${url}`;
};

const expected = [
  'POST /operator/vehicles',
  'GET /operator/vehicles',
  'GET /operator/vehicles/{{vehicleId}}',
  'PATCH /operator/vehicles/{{vehicleId}}',
  'POST /operator/vehicles/{{vehicleId}}/submit',
  'POST /operator/vehicles/{{vehicleId}}/documents',
  'GET /operator/vehicles/{{vehicleId}}/documents',
  'PATCH /operator/vehicles/{{vehicleId}}/suspend',
  'GET /vehicles',
  'GET /vehicles/{{vehicleId}}',
  'PATCH /vehicles/{{vehicleId}}/review',
  'PATCH /vehicles/{{vehicleId}}/documents/{{documentId}}/review',
  'PATCH /vehicles/{{vehicleId}}/reinstate',
  'PATCH /vehicles/{{vehicleId}}/deactivate',
  'PATCH /vehicles/{{vehicleId}}/reactivate',
  'GET /vehicles/me',
  'POST /vehicles',
];

const actual = new Set(requests.map((item) => normalize(item.request as PostmanRequest)));
for (const endpoint of expected) {
  check(actual.has(endpoint), `Missing Part 7 request "${endpoint}"`);
}

// Sign-in is shared by every Part: the Part 7 requests reuse the tokens these requests store.
const signIn = (
  findFolder('01 - Shared Authentication', 'Password sign-in')?.item ?? []
).flatMap((item) => (item.request ? [normalize(item.request)] : []));
for (const endpoint of [
  'POST /auth/operator/login',
  'POST /auth/fleet-manager/login',
  'POST /auth/admin/login',
  'POST /auth/driver/login',
]) {
  check(signIn.includes(endpoint), `Missing shared sign-in request "${endpoint}"`);
}

const envKeys = new Set(environment.values.map((item) => item.key));
const usedVariables = new Set<string>();
for (const item of requests) {
  const request = item.request as PostmanRequest;
  check(Boolean(item.name), 'A request has no name');
  check(Boolean(request), `Request "${item.name}" has no request object`);
  check(Boolean(request?.description), `Request "${item.name}" has no description`);
  const tests = item.event?.find((event) => event.listen === 'test');
  check(Boolean(tests?.script.exec?.length), `Request "${item.name}" has no test script`);
  check(
    Boolean(request && rawUrl(request).startsWith('{{baseUrl}}/')),
    `Request "${item.name}" must start with {{baseUrl}}/`,
  );

  const text = JSON.stringify(item);
  for (const match of text.matchAll(/\{\{([^}]+)\}\}/g)) {
    const variable = match[1];
    if (!variable.startsWith('$')) usedVariables.add(variable);
  }
}

for (const variable of usedVariables) {
  check(envKeys.has(variable), `Environment is missing "{{${variable}}}"`);
}

const requiredEnvironment = [
  'baseUrl',
  'ownerEmail',
  'ownerPassword',
  'fmEmail',
  'fmPassword',
  'fmLimitedEmail',
  'fmLimitedPassword',
  'adminEmail',
  'adminPassword',
  'driverEmail',
  'driverPassword',
  'vehiclePlate',
  'vehicleVin',
];
for (const key of requiredEnvironment) {
  check(envKeys.has(key), `Environment is missing required key "${key}"`);
}

if (failures.length > 0) {
  console.error('Part 7 Postman verification failed:');
  for (const failure of failures) console.error(` - ${failure}`);
  process.exit(1);
}

console.log(
  `Part 7 Postman verification passed: ${requests.length} requests across ${PART7_FOLDERS.length} folders.`,
);
