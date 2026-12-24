/** Completeness audit of the Part 22 Postman folder. Read-only: no database or Redis. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const POSTMAN = path.resolve(__dirname, '..', 'postman');
const FOLDER = '22 - Part 22 System Architecture & Infrastructure';

interface Item {
  name: string;
  description?: string;
  item?: Item[];
  request?: { method: string; url: { raw: string }; description?: string };
  event?: Array<{ listen: string; script: { exec?: string[] } }>;
  response?: unknown[];
}
const collection = JSON.parse(
  fs.readFileSync(path.join(POSTMAN, 'DeliGo Ride-Sharing API.postman_collection.json'), 'utf8'),
) as { item: Item[] };

const folders = collection.item.filter((item) => item.name.includes('Part 22'));
assert.equal(folders.length, 1, 'expected exactly one Part 22 folder');
const [folder] = folders;
assert.equal(folder.name, FOLDER);
assert.ok(folder.description, 'the folder needs a description');
const requests = folder.item ?? [];
assert.equal(requests.length, 6, `expected 6 requests, found ${requests.length}`);
assert.equal(new Set(requests.map((item) => item.name)).size, requests.length, 'duplicate names');
for (const item of requests) {
  assert.ok(item.request?.description, `${item.name} has no description`);
  assert.ok(
    item.event?.some((event) => event.listen === 'test' && event.script.exec?.length),
    `${item.name} has no test`,
  );
  assert.equal(item.response?.length ?? 0, 0, `${item.name} must not include saved examples`);
}

const present = new Set(requests.map(({ request }) => `${request!.method} ${request!.url.raw}`));
const expected = ['live', 'ready', 'dependencies'].map(
  (name) => `GET {{serverUrl}}/health/${name}`,
);
for (const endpoint of expected)
  assert.ok(present.has(endpoint), `missing Part 22 request: ${endpoint}`);

console.log(
  `Part 22 Postman folder verified: ${requests.length} requests cover ${expected.length} endpoints`,
);
