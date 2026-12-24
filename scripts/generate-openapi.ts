/**
 * Writes `docs/backend/openapi/openapi.json` from the live routes and their Zod schemas, or checks
 * that the committed file still matches them (`--check`). Opens no connection.
 *
 * Run: `npm run openapi:generate` or `npm run openapi:verify`
 */
import './helpers/isolated-redis-db';
import fs from 'node:fs';
import path from 'node:path';
import type { Request } from 'express';
import { z, type ZodType } from 'zod';
import { collectRoutes, createMatcher, type RouteEntry } from './helpers/route-inventory';

type Json = Record<string, unknown>;
interface PostmanItem {
  name: string;
  item?: PostmanItem[];
  request?: { method: string; url: { raw: string } };
}

const ROOT = path.resolve(__dirname, '..');
const OUTPUT = path.join(ROOT, 'docs', 'backend', 'openapi', 'openapi.json');
const COLLECTION = path.join(ROOT, 'postman', 'DeliGo Ride-Sharing API.postman_collection.json');

const toSchema = (schema: ZodType): Json => {
  const json = z.toJSONSchema(schema, {
    io: 'input',
    unrepresentable: 'any',
    override: ({ zodSchema, jsonSchema }) => {
      if (zodSchema._zod.def.type === 'date') {
        jsonSchema.type = 'string';
        jsonSchema.format = 'date-time';
      }
    },
  }) as Json;
  delete json.$schema;
  return json;
};

/** The name of the Postman request is the short description people already use. */
const summaries = (routes: RouteEntry[]): Map<string, string> => {
  const names = new Map<string, string>();
  const match = createMatcher(routes);
  const visit = ({ name, item, request }: PostmanItem): void => {
    item?.forEach(visit);
    if (!request) return;
    const target = request.url.raw
      .split('?')[0]
      .replace('{{baseUrl}}', '/api/v1')
      .replace('{{serverUrl}}', '')
      .replace(/(.)\/$/, '$1');
    const route = match(request.method, target);
    if (route && !names.has(route.endpoint))
      names.set(route.endpoint, name.replace(/^\d+\w?\s*-\s*/, ''));
  };
  (JSON.parse(fs.readFileSync(COLLECTION, 'utf8')) as PostmanItem).item?.forEach(visit);
  return names;
};

const response = (description: string, schema: string): Json => ({
  description,
  headers: { 'X-Request-Id': { $ref: '#/components/headers/RequestId' } },
  content: { 'application/json': { schema: { $ref: `#/components/schemas/${schema}` } } },
});

const build = (): Json => {
  /* eslint-disable @typescript-eslint/no-require-imports -- must load after the route inventory */
  const { createApp } = require('../src/app') as typeof import('../src/app');
  const { schemasOf } =
    require('../src/middlewares/validateRequest') as typeof import('../src/middlewares/validateRequest');
  const auth = require('../src/middlewares/auth') as typeof import('../src/middlewares/auth');
  /* eslint-enable @typescript-eslint/no-require-imports */
  const routes = collectRoutes(createApp());
  const names = summaries(routes);
  const paths: Record<string, Json> = {};

  for (const { method, path: routePath, endpoint, handlers } of routes) {
    const targets = handlers.flatMap((handler) => {
      const schemas = schemasOf(handler);
      // A schema that is chosen per request is described by the one an empty request gets.
      return schemas
        ? [
            typeof schemas === 'function'
              ? schemas({ body: {}, params: {}, query: {} } as Request)
              : schemas,
          ]
        : [];
    });
    const parameters: Json[] = [...routePath.matchAll(/:(\w+)/g)].map(([, name]) => ({
      name,
      in: 'path',
      required: true,
      schema: { type: 'string' },
    }));
    const rest: Json[] = [];
    for (const { params, query } of targets) {
      const known = (params ? toSchema(params).properties : undefined) as Json | undefined;
      for (const parameter of parameters) {
        parameter.schema = known?.[String(parameter.name)] ?? parameter.schema;
      }
      if (!query) continue;
      const { properties = {}, required = [] } = toSchema(query) as {
        properties?: Json;
        required?: string[];
      };
      for (const [name, schema] of Object.entries(properties)) {
        rest.push({ name, in: 'query', required: required.includes(name), schema });
      }
    }
    const body = targets.find((target) => target.body)?.body;
    const signIn = [auth.authenticate, auth.authenticateOnboarding, auth.authenticateRideCancel];
    const security = signIn.some((handler) => handlers.includes(handler))
      ? [{ bearerAuth: [] }]
      : handlers.includes(auth.optionalAuthenticate) && [{}, { bearerAuth: [] }];
    const segments = routePath.replace('/api/v1/', '/').split('/').filter(Boolean);
    const url = routePath.replace(/:(\w+)/g, '{$1}');
    (paths[url] ??= {})[method.toLowerCase()] = {
      tags: [
        segments[0] === 'admin' && segments[1] ? `admin/${segments[1]}` : (segments[0] ?? 'root'),
      ],
      summary: names.get(endpoint) ?? endpoint,
      operationId: `${method.toLowerCase()}_${segments.join('_').replace(/[^\w]/g, '')}`,
      ...(security && { security }),
      ...(parameters.length + rest.length > 0 && { parameters: [...parameters, ...rest] }),
      ...(body && {
        requestBody: {
          required: true,
          content: { 'application/json': { schema: toSchema(body) } },
        },
      }),
      responses: { '2XX': response('Success', 'Success'), default: response('Error', 'Error') },
    };
  }

  return {
    openapi: '3.1.0',
    info: {
      title: 'DeliGo API',
      version: 'v1',
      description:
        'Generated from the routes and request schemas (npm run openapi:generate). Response data, permissions and error codes are described in docs/backend/modules and docs/frontend.',
    },
    servers: [{ url: '/' }],
    paths,
    components: {
      securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
      headers: {
        RequestId: {
          description: 'Also in the error body and in the server logs',
          schema: { type: 'string' },
        },
      },
      schemas: {
        Success: {
          type: 'object',
          required: ['success', 'message'],
          properties: {
            success: { const: true },
            message: { type: 'string' },
            meta: {
              type: 'object',
              description: 'Page information of a list',
              additionalProperties: true,
            },
            data: {},
          },
        },
        Error: {
          type: 'object',
          required: ['success', 'statusCode', 'message', 'code', 'errorSources'],
          properties: {
            success: { const: false },
            statusCode: { type: 'integer' },
            message: { type: 'string' },
            code: { type: 'string' },
            errorSources: {
              type: 'array',
              items: {
                type: 'object',
                properties: { path: { type: 'string' }, message: { type: 'string' } },
              },
            },
            requestId: { type: 'string' },
            meta: { type: 'object', additionalProperties: true },
          },
        },
      },
    },
  };
};

const document = build();
const text = `${JSON.stringify(document, null, 1)}\n`;
const count = Object.values(document.paths as Json).flatMap((entry) => Object.keys(entry as Json));
if (process.argv.includes('--check')) {
  const committed = fs.existsSync(OUTPUT)
    ? fs.readFileSync(OUTPUT, 'utf8').replace(/\r\n/g, '\n')
    : '';
  if (committed !== text) {
    console.error('openapi.json is out of date: run `npm run openapi:generate`');
    process.exit(1);
  }
  console.log(`OpenAPI document verified: ${count.length} operations`);
} else {
  fs.mkdirSync(path.dirname(OUTPUT), { recursive: true });
  fs.writeFileSync(OUTPUT, text, 'utf8');
  console.log(
    `OpenAPI document written: ${count.length} operations, ${Math.round(text.length / 1024)} KB`,
  );
}
process.exit(0);
