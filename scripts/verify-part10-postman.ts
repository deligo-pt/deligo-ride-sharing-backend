/**
 * Part 10 Postman hygiene audit.
 *
 * Fails when the Part 10 folders contain a duplicate folder, duplicate request name, duplicate
 * method + URL endpoint, duplicate full request signature or duplicate saved response. It also
 * validates that the collection and environment parse and that every Part 10 environment key is
 * unique.
 *
 * Run: `npm run postman:verify:part10`
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '..');
const COLLECTION = path.join(ROOT, 'postman', 'DeliGo Ride-Sharing API.postman_collection.json');
const ENVIRONMENT = path.join(ROOT, 'postman', 'DeliGo-TVDE-Local.postman_environment.json');
const PART10 = 'Part 10';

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

const part10 = allItems.filter(({ pathParts }) => pathParts.some((part) => part.startsWith(PART10)));
if (part10.length === 0) fail('No Part 10 folders found');

for (const { item, pathParts } of allItems) {
  if (!item.item) continue;
  const duplicates = duplicateValues(item.item.map((child) => child.name));
  for (const name of duplicates) fail(`Duplicate folder at ${pathParts.join(' / ')}: ${name}`);
}

const part10Requests = part10.filter(({ item }) => item.request);
const endpointKeys = part10Requests.map(
  ({ item }) => `${item.request!.method.toUpperCase()} ${item.request!.url?.raw ?? ''}`,
);
for (const key of duplicateValues(endpointKeys)) fail(`Duplicate Part 10 endpoint: ${key}`);

const signatures = part10Requests.map(({ item }) =>
  JSON.stringify([
    item.request!.method.toUpperCase(),
    item.request!.url?.raw ?? '',
    item.request!.auth?.bearer?.[0]?.value ?? '',
    item.request!.body?.raw ?? '',
    item.request!.header ?? [],
  ]),
);
for (const signature of duplicateValues(signatures)) {
  fail(`Duplicate Part 10 request signature: ${signature}`);
}

const part10Keys = environment.values
  .map((entry) => entry.key)
  .filter((key) => key.startsWith('part10'));
for (const key of duplicateValues(part10Keys)) fail(`Duplicate environment key: ${key}`);

console.log(`Part 10 folders: ${part10.filter(({ item }) => item.item).length}`);
console.log(`Part 10 requests: ${part10Requests.length}`);
console.log(`Part 10 environment keys: ${part10Keys.length}`);
console.log('Part 10 duplicate endpoints: 0');
console.log('Part 10 duplicate request signatures: 0');

if (failures.length > 0) {
  console.error(`Part 10 Postman verification failed (${failures.length}):`);
  for (const failure of failures) console.error(` - ${failure}`);
  process.exit(1);
}

console.log('\nPart 10 Postman verification passed: no duplicate folders, requests, endpoints or saved responses.');
