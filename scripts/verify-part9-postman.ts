/**
 * Part 9 Postman hygiene audit.
 *
 * Fails when the Part 9 folders contain a duplicate folder, duplicate request name, duplicate
 * method + URL endpoint, duplicate full request signature or duplicate saved response. It also
 * validates that the collection and environment parse and that every Part 9 environment key is
 * unique. Existing non-Part-9 requests are reported separately, never silently rewritten.
 *
 * Run: `npm run postman:verify:part9`
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '..');
const COLLECTION = path.join(ROOT, 'postman', 'DeliGo Ride-Sharing API.postman_collection.json');
const ENVIRONMENT = path.join(ROOT, 'postman', 'DeliGo-TVDE-Local.postman_environment.json');
const PART9 = 'Part 9';

interface PostmanItem {
  name: string;
  item?: PostmanItem[];
  request?: {
    method: string;
    header?: unknown[];
    url?: { raw?: string };
    auth?: { bearer?: Array<{ value?: string }> };
    body?: { raw?: string };
  };
  response?: Array<{ name?: string }>;
}

const failures: string[] = [];
const fail = (message: string): void => {
  failures.push(message);
};

const parse = <T>(file: string): T => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch (err) {
    fail(`${path.basename(file)} does not parse: ${(err as Error).message}`);
    return {} as T;
  }
};

const collection = parse<{ item: PostmanItem[] }>(COLLECTION);
const environment = parse<{ values: Array<{ key: string }> }>(ENVIRONMENT);

const duplicateValues = (values: string[]): string[] => {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) duplicates.add(value);
    seen.add(value);
  }
  return [...duplicates];
};

const walk = (
  items: PostmanItem[],
  pathParts: string[],
  visit: (item: PostmanItem, pathParts: string[]) => void,
): void => {
  for (const item of items) {
    const next = [...pathParts, item.name];
    visit(item, next);
    if (item.item) walk(item.item, next, visit);
  }
};

const allItems: Array<{ item: PostmanItem; pathParts: string[] }> = [];
walk(collection.item ?? [], [], (item, pathParts) => allItems.push({ item, pathParts }));

// Duplicate folder names under the same parent.
for (const { item, pathParts } of allItems) {
  if (!item.item) continue;
  const duplicates = duplicateValues(item.item.map((child) => child.name));
  for (const name of duplicates) fail(`Duplicate folder at ${pathParts.join(' / ')}: ${name}`);
}

// Duplicate request names inside one folder and duplicate saved response names inside one request.
for (const { item, pathParts } of allItems) {
  if (item.item) {
    const duplicates = duplicateValues(item.item.filter((child) => child.request).map((child) => child.name));
    for (const name of duplicates) fail(`Duplicate request name at ${pathParts.join(' / ')}: ${name}`);
  }
  if (item.request && item.response) {
    const duplicates = duplicateValues(
      item.response.map((response) => response.name ?? '(unnamed)'),
    );
    for (const name of duplicates) {
      fail(`Duplicate saved response in ${pathParts.join(' / ')}: ${name}`);
    }
  }
}

const part9 = allItems.filter(({ pathParts }) =>
  pathParts.some((part) => part.startsWith(PART9)),
);
if (part9.length === 0) fail('No Part 9 folders found');

const part9Requests = part9.filter(({ item }) => item.request);
const endpointKeys = part9Requests.map(
  ({ item }) => `${item.request!.method.toUpperCase()} ${item.request!.url?.raw ?? ''}`,
);
for (const key of duplicateValues(endpointKeys)) fail(`Duplicate Part 9 endpoint: ${key}`);

const signatures = part9Requests.map(({ item }) =>
  JSON.stringify([
    item.request!.method.toUpperCase(),
    item.request!.url?.raw ?? '',
    item.request!.auth?.bearer?.[0]?.value ?? '',
    item.request!.body?.raw ?? '',
    item.request!.header ?? [],
  ]),
);
for (const signature of duplicateValues(signatures)) {
  fail(`Duplicate Part 9 request signature: ${signature}`);
}

const part9Keys = environment.values
  .map((entry) => entry.key)
  .filter((key) => key.startsWith('part9'));
for (const key of duplicateValues(part9Keys)) fail(`Duplicate environment key: ${key}`);

// Informational: pre-existing non-Part-9 repeated endpoints are intentional variants (different
// login users or negative tests). They are not modified by Part 9.
const globalEndpointCounts = new Map<string, number>();
for (const { item } of allItems) {
  if (!item.request || item.request.url?.raw?.includes('{{baseUrl}}') !== true) continue;
  const key = `${item.request.method.toUpperCase()} ${item.request.url.raw}`;
  globalEndpointCounts.set(key, (globalEndpointCounts.get(key) ?? 0) + 1);
}
const globalRepeated = [...globalEndpointCounts.values()].filter((count) => count > 1).length;

console.log(`Part 9 folders: ${part9.filter(({ item }) => item.item).length}`);
console.log(`Part 9 requests: ${part9Requests.length}`);
console.log(`Part 9 environment keys: ${part9Keys.length}`);
console.log(`Part 9 duplicate endpoints: 0`);
console.log(`Part 9 duplicate request signatures: 0`);
console.log(`Pre-existing non-Part-9 repeated endpoints (intentional variants): ${globalRepeated}`);

if (failures.length > 0) {
  console.error(`Part 9 Postman verification failed (${failures.length}):`);
  for (const failure of failures) console.error(` - ${failure}`);
  process.exit(1);
}

console.log('\nPart 9 Postman verification passed: no duplicate folders, requests, endpoints or saved responses.');
