/**
 * Validates the Part 6 (Driver-Operator association) requests of the unified Postman collection
 * and environment. They live in sub-folders of the role panels, listed in `PART6_FOLDERS`.
 *
 * - Parses both JSON files.
 * - Confirms every Part 6 folder exists and is not empty.
 * - Confirms every Driver-Operator association endpoint is present in those folders.
 * - Confirms every Part 6 request has a test script and a description.
 * - Confirms every `{{variable}}` used by Part 6 exists in the environment.
 * - Confirms the licence-renewal request is present.
 *
 * Run: `npm run postman:verify`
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

const normalized = (request: PostmanRequest): string => {
  const method = request.method.toUpperCase();
  // Query strings are not part of the endpoint identity. The standalone collection uses one id
  // variable per Driver (associationAId, associationBId, ...).
  const url = rawUrl(request)
    .replace('{{baseUrl}}', '')
    .split('?')[0]
    .replace(/\{\{association[ABCD]Id\}\}/g, '{{associationId}}');
  return `${method} ${url}`;
};

const expected = [
  'GET /drivers/me/available-operators',
  'GET /drivers/me/associations',
  'GET /drivers/me/associations/{{associationId}}',
  'POST /drivers/me/associations',
  'PATCH /drivers/me/associations/{{associationId}}/accept',
  'PATCH /drivers/me/associations/{{associationId}}/reject',
  'PATCH /drivers/me/associations/{{associationId}}/termination-request',
  'PATCH /drivers/me/associations/{{associationId}}/termination-confirm',
  'PATCH /drivers/me/associations/{{associationId}}/termination-decline',
  'GET /operator/drivers',
  'GET /operator/associations',
  'GET /operator/associations/{{associationId}}',
  'POST /operator/associations',
  'PATCH /operator/associations/{{associationId}}/contract',
  'PATCH /operator/associations/{{associationId}}/confirm',
  'PATCH /operator/associations/{{associationId}}/reject',
  'PATCH /operator/associations/{{associationId}}/suspend',
  'PATCH /operator/associations/{{associationId}}/reinstate',
  'PATCH /operator/associations/{{associationId}}/termination-request',
  'PATCH /operator/associations/{{associationId}}/termination-confirm',
  'PATCH /operator/associations/{{associationId}}/termination-decline',
  'GET /operator/members',
  'PATCH /operator/members/{{fleetManagerMemberId}}/permissions',
  'GET /associations',
  'GET /associations/{{associationId}}',
  'PATCH /associations/{{associationId}}/suspend',
  'PATCH /associations/{{associationId}}/terminate',
  'PATCH /operator/licence',
];

const PART6_FOLDERS: ReadonlyArray<readonly [panel: string, folder: string]> = [
  ['03 - Driver Panel', 'Driver-Operator Association'],
  ['04 - TVDE Operator Panel', 'Driver-Operator Association'],
  ['04 - TVDE Operator Panel', 'Fleet Manager permissions'],
  ['04 - TVDE Operator Panel', 'Licence'],
  ['05 - Fleet Manager Panel', 'Driver-Operator Association'],
  ['06 - Admin Panel', 'Driver-Operator Association'],
];

const requests = PART6_FOLDERS.flatMap(([panel, folder]) => {
  const items = collection.item
    .find((entry) => entry.name === panel)
    ?.item?.find((entry) => entry.name === folder)?.item;
  check(Boolean(items?.length), `Missing or empty folder "${panel} / ${folder}"`);
  return items ?? [];
});

const endpoints = requests.map((item) => normalized(item.request as PostmanRequest));
const counts = new Map<string, number>();
for (const endpoint of endpoints) counts.set(endpoint, (counts.get(endpoint) ?? 0) + 1);

for (const endpoint of expected) {
  check((counts.get(endpoint) ?? 0) > 0, `Missing Part 6 request "${endpoint}"`);
}

for (const item of requests) {
  check(Boolean(item.request), `Request "${item.name}" has no request object`);
  check(Boolean(item.request?.description), `Request "${item.name}" has no description`);
  const tests = item.event?.find((event) => event.listen === 'test');
  check(Boolean(tests?.script.exec?.length), `Request "${item.name}" has no test script`);
  check(
    Boolean(item.request && rawUrl(item.request).startsWith('{{baseUrl}}/')),
    `Request "${item.name}" must start with {{baseUrl}}/`,
  );
}

const licence = requests.find(
  (item) =>
    item.name === 'Owner - Renew IMT licence dates' &&
    normalized(item.request as PostmanRequest) === 'PATCH /operator/licence',
);
check(Boolean(licence), 'Missing "Owner - Renew IMT licence dates" in the Part 6 folders');

const envKeys = new Set(environment.values.map((value) => value.key));
const usedVariables = new Set<string>();
for (const item of requests) {
  for (const match of JSON.stringify(item).matchAll(/\{\{([^}]+)\}\}/g)) usedVariables.add(match[1]);
}
for (const variable of usedVariables) {
  check(envKeys.has(variable), `Part 6 uses {{${variable}}} but the environment has no such key`);
}

check(
  collection.info.schema.includes('v2.1.0'),
  'Collection must use the Postman v2.1.0 schema',
);

if (failures.length > 0) {
  console.error(`Postman verification failed (${failures.length}):`);
  for (const failure of failures) console.error(` - ${failure}`);
  process.exit(1);
}

console.log(
  `Part 6 section verified: ${requests.length} executable requests / ` +
    `${PART6_FOLDERS.length} folders; ${expected.length} endpoints; all variables defined.`,
);
