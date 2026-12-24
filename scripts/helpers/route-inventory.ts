/**
 * Lists every route of the live Express app with the handlers in front of it. Express 5 does not
 * expose the path of a mounted router, so it is noted while the app is built: import this file
 * before anything that imports `src/app`.
 */
import express, { type Application } from 'express';

interface RouteLike {
  methods: Record<string, boolean>;
  stack: Array<{ method?: string; handle: object }>;
}
interface Mount {
  path: string;
  router?: object;
  route?: RouteLike;
  middleware?: object;
}

export interface RouteEntry {
  method: string;
  path: string;
  endpoint: string;
  /** Middleware of the routers above it, then its own handlers. */
  handlers: object[];
}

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
  const path = typeof first === 'string' ? first : '/';
  for (const handler of typeof first === 'string' ? rest : [first, ...rest]) {
    note(
      this,
      isRouter(handler) ? { path, router: handler } : { path, middleware: handler as object },
    );
  }
  return use.apply(this, args);
};
prototype.route = function trackedRoute(routePath) {
  const created = route.call(this, routePath);
  note(this, { path: routePath, route: created });
  return created;
};

export const collectRoutes = (app: Application): RouteEntry[] => {
  const found = new Map<string, RouteEntry>();
  const walk = (owner: object, prefix: string, inherited: object[]): void => {
    const above = [...inherited];
    for (const mount of mounts.get(owner) ?? []) {
      if (mount.middleware) {
        if (mount.path === '/') above.push(mount.middleware);
        continue;
      }
      const path = `${prefix}/${mount.path}`.replace(/\/+/g, '/').replace(/(.)\/$/, '$1');
      if (mount.router) walk(mount.router, path, above);
      for (const name of Object.keys(mount.route?.methods ?? {})) {
        const method = name.toUpperCase();
        const endpoint = `${method} ${path}`;
        if (found.has(endpoint)) continue; // Express answers with the first match.
        const own = mount.route!.stack.filter((layer) => layer.method === name);
        const handlers = [...above, ...own.map((layer) => layer.handle)];
        found.set(endpoint, { method, path, endpoint, handlers });
      }
    }
  };
  walk((app as Application & { router: object }).router, '', []);
  return [...found.values()].sort((a, b) => (a.endpoint < b.endpoint ? -1 : 1));
};

/** Matches a request path to the route Express would choose: fewest parameters first. */
export const createMatcher = (
  routes: RouteEntry[],
): ((method: string, path: string) => RouteEntry | undefined) => {
  const candidates = routes
    .map((entry) => ({
      entry,
      pattern: new RegExp(`^${entry.path.replace(/:\w+/g, '[^/]+')}$`),
      parameters: entry.path.split(':').length,
    }))
    .sort((a, b) => a.parameters - b.parameters);
  return (method, path) =>
    candidates.find(({ entry, pattern }) => entry.method === method && pattern.test(path))?.entry;
};
