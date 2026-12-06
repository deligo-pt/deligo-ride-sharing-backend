/**
 * Validates the Postman collection and environment after a Part 6 change.
 *
 * - Parses both JSON files.
 * - Confirms every Driver–Operator association endpoint is present exactly once.
 * - Confirms every Part 6 request has a test script and a description.
 * - Confirms every `{{variable}}` used by Part 6 exists in the environment.
 * - Confirms the licence-renewal request is in the Operator onboarding folder.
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
const COLLECTION_PATH = path.join(ROOT, 'DeliGo Ride-Sharing API.postman_collection.json');
const ENVIRONMENT_PATH = path.join(ROOT, 'DeliGo-TVDE-Local.postman_environment.json');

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

const part6 = collection.item.find((item) => item.name.startsWith('09 - Part 6'));
check(Boolean(part6), 'Missing the 09 - Part 6 top-level folder');
const part6Items = part6?.item ?? [];
check(part6Items.length === 3, 'Part 6 must have three role subfolders');

const allPart6Requests = part6Items.flatMap((group) => group.item ?? []);
check(allPart6Requests.length === 27, `Expected 27 Part 6 requests, found ${allPart6Requests.length}`);

const normalized = (request: PostmanRequest): string => {
  const method = request.method.toUpperCase();
  // Query strings are not part of the endpoint identity, and the standalone collection uses one id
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
];

const actual = allPart6Requests.map((item) => normalized(item.request as PostmanRequest));
const counts = new Map<string, number>();
for (const endpoint of actual) counts.set(endpoint, (counts.get(endpoint) ?? 0) + 1);

for (const endpoint of expected) {
  const count = counts.get(endpoint) ?? 0;
  check(count === 1, `Expected exactly one request for "${endpoint}", found ${count}`);
}
for (const endpoint of counts.keys()) {
  check(expected.includes(endpoint), `Unexpected Part 6 request "${endpoint}"`);
}

for (const item of allPart6Requests) {
  check(Boolean(item.request), `Request "${item.name}" has no request object`);
  check(Boolean(item.request?.description), `Request "${item.name}" has no description`);
  const tests = item.event?.find((event) => event.listen === 'test');
  check(Boolean(tests?.script.exec?.length), `Request "${item.name}" has no test script`);
  check(
    Boolean(item.request && rawUrl(item.request).startsWith('{{baseUrl}}/')),
    `Request "${item.name}" must start with {{baseUrl}}/`,
  );
}

// Licence renewal request lives in the Operator onboarding folder.
const operatorPanel = collection.item.find((item) => item.name === '04 - TVDE Operator Panel');
const onboarding = operatorPanel?.item?.find((item) => item.name.startsWith('Onboarding'));
const licence = onboarding?.item?.find((item) => item.name === 'Licence dates (renewal)');
check(Boolean(licence), 'Missing "Licence dates (renewal)" in the Operator onboarding folder');
check(
  Boolean(licence && normalized(licence.request as PostmanRequest) === 'PATCH /operator/licence'),
  'Licence renewal must call PATCH /operator/licence',
);

// Every variable used by Part 6 must exist in the environment.
const envKeys = new Set(environment.values.map((value) => value.key));
const usedVariables = new Set<string>();
for (const item of allPart6Requests) {
  const asJson = JSON.stringify(item);
  for (const match of asJson.matchAll(/\{\{([^}]+)\}\}/g)) usedVariables.add(match[1]);
}
for (const variable of usedVariables) {
  check(envKeys.has(variable), `Part 6 uses {{${variable}}} but the environment has no such key`);
}

check(
  collection.info.schema.includes('v2.1.0'),
  'Collection must use the Postman v2.1.0 schema',
);
check(
  Boolean(collection.info.description?.includes('09 - Part 6')),
  'Collection description must mention the Part 6 folder',
);

// Standalone executable collection used by the Newman workflow.
const STANDALONE_COLLECTION_PATH = path.join(
  ROOT,
  'Documents',
  'Part-6',
  'Part-6-Driver-Operator-Association.postman_collection.json',
);
const STANDALONE_ENVIRONMENT_PATH = path.join(
  ROOT,
  'Documents',
  'Part-6',
  'Part-6-Local.postman_environment.json',
);

check(fs.existsSync(STANDALONE_COLLECTION_PATH), 'Missing the standalone Part 6 collection');
check(fs.existsSync(STANDALONE_ENVIRONMENT_PATH), 'Missing the standalone Part 6 environment');

if (fs.existsSync(STANDALONE_COLLECTION_PATH) && fs.existsSync(STANDALONE_ENVIRONMENT_PATH)) {
  const standalone = JSON.parse(
    fs.readFileSync(STANDALONE_COLLECTION_PATH, 'utf8'),
  ) as PostmanCollection;
  const standaloneEnvironment = JSON.parse(
    fs.readFileSync(STANDALONE_ENVIRONMENT_PATH, 'utf8'),
  ) as PostmanEnvironment;

  check(standalone.item.length === 11, 'Standalone collection must have 11 folders');
  const standaloneRequests = standalone.item.flatMap((group) => group.item ?? []);
  check(
    standaloneRequests.length === 71,
    `Standalone collection must have 71 requests, found ${standaloneRequests.length}`,
  );

  const standaloneEndpoints = new Set(
    standaloneRequests.map((item) => normalized(item.request as PostmanRequest)),
  );
  for (const endpoint of [...expected, 'PATCH /operator/licence']) {
    check(
      standaloneEndpoints.has(endpoint),
      `Standalone collection is missing "${endpoint}"`,
    );
  }

  for (const item of standaloneRequests) {
    check(Boolean(item.request?.description), `Standalone request "${item.name}" has no description`);
    const tests = item.event?.find((event) => event.listen === 'test');
    check(Boolean(tests?.script.exec?.length), `Standalone request "${item.name}" has no test script`);
    check(
      Boolean(item.request && rawUrl(item.request).startsWith('{{baseUrl}}/')),
      `Standalone request "${item.name}" must start with {{baseUrl}}/`,
    );
  }

  const standaloneEnvKeys = new Set(
    standaloneEnvironment.values.map((value) => value.key),
  );
  for (const item of standaloneRequests) {
    for (const match of JSON.stringify(item).matchAll(/\{\{([^}]+)\}\}/g)) {
      check(
        standaloneEnvKeys.has(match[1]),
        `Standalone collection uses {{${match[1]}}} but its environment has no such key`,
      );
    }
  }

  check(
    standalone.info.schema.includes('v2.1.0'),
    'Standalone collection must use the Postman v2.1.0 schema',
  );
}

if (failures.length > 0) {
  console.error(`Postman verification failed (${failures.length}):`);
  for (const failure of failures) console.error(` - ${failure}`);
  process.exit(1);
}

console.log(
  `Postman collections verified: main ${allPart6Requests.length} Part 6 requests / ` +
    `${expected.length} unique endpoints; standalone 71 executable requests / 11 folders; ` +
    'licence renewal present; all variables defined.',
);
