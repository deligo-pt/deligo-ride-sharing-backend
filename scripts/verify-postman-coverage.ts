/**
 * Compares the live Express routes with the unified Postman collection: every endpoint must have a
 * request, every request must reach an endpoint that exists, no name may appear twice in one folder,
 * and the "Remaining API Endpoints" folder may not repeat another folder. Opens no connection.
 *
 * Run: `npm run postman:verify:coverage`
 */
import './helpers/isolated-redis-db';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { collectRoutes, createMatcher } from './helpers/route-inventory';

const REMAINING = '99 - Remaining API Endpoints';
/** Requested on purpose, to prove that it answers 404. */
const REMOVED = new Set(['POST /api/v1/vehicles']);

interface Item {
  name: string;
  item?: Item[];
  request?: { method: string; url: { raw: string } };
}

const main = (): void => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- must load after the route inventory
  const { createApp } = require('../src/app') as typeof import('../src/app');
  const routes = collectRoutes(createApp());
  const match = createMatcher(routes);
  assert.ok(routes.length > 400, `only ${routes.length} routes were found`);

  const file = path.resolve(
    __dirname,
    '..',
    'postman',
    'DeliGo Ride-Sharing API.postman_collection.json',
  );
  const collection = JSON.parse(fs.readFileSync(file, 'utf8')) as { item: Item[] };
  const covered = new Map<string, string[]>();
  const stale: string[] = [];
  let requests = 0;
  const visit = (items: Item[], folder: string): void => {
    const names = items.map((item) => item.name);
    assert.equal(new Set(names).size, names.length, `duplicate names in ${folder}`);
    for (const item of items) {
      if (item.item) visit(item.item, `${folder}/${item.name}`);
      if (!item.request) continue;
      requests += 1;
      const { method, url } = item.request;
      const target = url.raw
        .split('?')[0]
        .replace('{{baseUrl}}', '/api/v1')
        .replace('{{serverUrl}}', '')
        .replace(/(.)\/$/, '$1');
      const route = match(method, target);
      if (route) {
        covered.set(route.endpoint, [...(covered.get(route.endpoint) ?? []), folder]);
      } else if (!REMOVED.has(`${method} ${target}`)) {
        stale.push(`${folder}/${item.name}: ${method} ${target}`);
      }
    }
  };
  visit(collection.item, 'collection');
  const missing = routes
    .filter((candidate) => !covered.has(candidate.endpoint))
    .map(({ endpoint }) => endpoint);
  assert.deepEqual(missing, [], 'endpoints without a Postman request');
  assert.deepEqual(stale, [], 'requests to an endpoint that does not exist');
  const repeated = [...covered]
    .filter(([, folders]) => folders.length > 1 && folders.some((name) => name.includes(REMAINING)))
    .map(([endpoint]) => endpoint);
  assert.deepEqual(repeated, [], `${REMAINING} repeats another request`);
  console.log(
    `Postman coverage verified: ${routes.length} endpoints, ${requests} requests, none missing, stale or repeated`,
  );
};

main();
process.exit(0);
