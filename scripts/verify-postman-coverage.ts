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
import express, { type Application } from 'express';

/** Express 5 does not expose the path of a mounted router, so it is noted while the app is built. */
interface RouteLike {
  methods: Record<string, boolean>;
}
type Mount = { paths: string[]; router?: object; route?: RouteLike };
const mounts = new Map<object, Mount[]>();
const note = (owner: object, mount: Mount): void => {
  mounts.set(owner, [...(mounts.get(owner) ?? []), mount]);
};
const isRouter = (value: unknown): value is object =>
  typeof value === 'function' && 'stack' in value && 'route' in value;

const prototype = (express.Router as unknown as { prototype: object }).prototype as {
  use: (this: object, ...args: unknown[]) => unknown;
  route: (this: object, path: string) => RouteLike;
};
const { use, route } = prototype;
prototype.use = function trackedUse(...args) {
  const [first, ...rest] = args.flat(9);
  const paths = typeof first === 'string' ? [first] : ['/'];
  for (const handler of typeof first === 'string' ? rest : [first, ...rest]) {
    if (isRouter(handler)) note(this, { paths, router: handler });
  }
  return use.apply(this, args);
};
prototype.route = function trackedRoute(routePath) {
  const created = route.call(this, routePath);
  note(this, { paths: [routePath], route: created });
  return created;
};

const REMAINING = '99 - Remaining API Endpoints';
/** Requested on purpose, to prove that it answers 404. */
const REMOVED = new Set(['POST /api/v1/vehicles']);

interface Item {
  name: string;
  item?: Item[];
  request?: { method: string; url: { raw: string } };
}

const collectRoutes = (app: Application & { router: object }): string[] => {
  const found = new Set<string>();
  const walk = (owner: object, prefix: string): void => {
    for (const mount of mounts.get(owner) ?? []) {
      for (const part of mount.paths) {
        const full = `${prefix}/${part}`.replace(/\/+/g, '/').replace(/(.)\/$/, '$1');
        if (mount.router) walk(mount.router, full);
        for (const method of Object.keys(mount.route?.methods ?? {}))
          found.add(`${method.toUpperCase()} ${full}`);
      }
    }
  };
  walk(app.router, '');
  return [...found].sort();
};

const main = (): void => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- must load after the tracking above
  const { createApp } = require('../src/app') as typeof import('../src/app');
  const routes = collectRoutes(createApp()).map((endpoint) => {
    const [method, routePath] = endpoint.split(' ') as [string, string];
    return {
      endpoint,
      method,
      pattern: new RegExp(`^${routePath.replace(/:\w+/g, '[^/]+')}$`),
      parameters: routePath.split(':').length,
    };
  });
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
      const [match] = routes
        .filter((candidate) => candidate.method === method && candidate.pattern.test(target))
        .sort((a, b) => a.parameters - b.parameters);
      if (match) {
        covered.set(match.endpoint, [...(covered.get(match.endpoint) ?? []), folder]);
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
