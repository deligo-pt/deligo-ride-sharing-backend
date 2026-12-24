/**
 * Regression tests for errors raised by the body parsers (express.json / express.urlencoded).
 *
 * They are plain Errors carrying a `type`, and used to fall through errorHandler to a 500
 * INTERNAL_SERVER_ERROR (and a persisted error-log row). They must be client errors:
 *
 *   entity.parse.failed  -> 400 INVALID_JSON
 *   entity.too.large     -> 413 PAYLOAD_TOO_LARGE
 *   charset.unsupported  -> 415 UNSUPPORTED_MEDIA_TYPE
 *   encoding.unsupported -> 415 UNSUPPORTED_MEDIA_TYPE
 *
 * The response must not repeat anything from the request body or the parser's own message, and
 * must not carry a stack (NODE_ENV=development normally adds one). Existing handling (validation,
 * unknown route, the JSON-only auth guard) must be unchanged.
 *
 * Needs a LOCAL database and Redis and NODE_ENV=development. Run with `pnpm run test:error-handler`.
 * It creates no data and contacts no e-mail, SMS or identity provider.
 */
import './helpers/local-only-env';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../src/app';
import prisma from '../src/config/db';
import { redis } from '../src/utils/redis';
import { errorHandler } from '../src/middlewares/errorHandler';
import { AppError } from '../src/utils/errors';

let baseUrl = '';
let passed = 0;
const failures: string[] = [];

const test = async (name: string, fn: () => Promise<void>): Promise<void> => {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failures.push(name);
    console.log(`  ✗ ${name}\n      ${(err as Error).message}`);
  }
};

interface Result {
  status: number;
  text: string;
  requestId: string | null;
  body: {
    success?: boolean;
    statusCode?: number;
    code?: string;
    message?: string;
    requestId?: string;
    stack?: string;
  };
}

const clearRateLimits = async (): Promise<void> => {
  const keys = await redis.keys('rl:*');
  if (keys.length > 0) await redis.del(...keys);
};

const send = async (
  method: string,
  route: string,
  headers: Record<string, string>,
  body?: string,
): Promise<Result> => {
  await clearRateLimits();
  const response = await fetch(`${baseUrl}${route}`, { method, headers, body });
  const text = await response.text();
  let parsed: Result['body'] = {};
  try {
    parsed = JSON.parse(text) as Result['body'];
  } catch {
    // the assertions below report a non-JSON answer
  }
  const requestId = response.headers.get('x-request-id');
  return { status: response.status, text, requestId, body: parsed };
};

const JSON_HEADERS = { 'content-type': 'application/json' };
const LOGIN = '/auth/login';
// A marker that must never be echoed back.
const MARKER = 'zz-secret-marker-9137';

const expectError = (r: Result, status: number, code: string, message: string): void => {
  assert.equal(r.status, status, `HTTP ${r.status}: ${r.text.slice(0, 200)}`);
  assert.equal(r.body.success, false);
  assert.equal(r.body.statusCode, status);
  assert.equal(r.body.code, code);
  assert.equal(r.body.message, message);
  assert.ok(r.requestId);
  assert.equal(r.body.requestId, r.requestId, 'the body names the request');
  assert.equal('stack' in r.body, false, 'the response must not carry a stack');
  assert.equal(r.text.includes(MARKER), false, 'the response must not repeat the request body');
};

// Runs the handler alone and returns the errorSources it would send for these details.
const sourcesFor = (details: unknown): unknown => {
  let body: { errorSources?: unknown } = {};
  const res = {
    headersSent: false,
    setHeader: () => res,
    status: () => res,
    json: (payload: typeof body) => {
      body = payload;
      return res;
    },
  };
  errorHandler(
    new AppError('Refused', 409, 'REFUSED', details),
    { method: 'GET', originalUrl: '/test', headers: {} } as never,
    res as never,
    () => undefined,
  );
  return body.errorSources;
};

const errorLogCount = (): Promise<number> => prisma.errorLog.count();

async function run(): Promise<void> {
  const server = http.createServer(createApp());
  await new Promise<void>((resolve) => server.listen(0, () => resolve()));
  const address = server.address();
  baseUrl = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}/api/v1`;

  try {
    console.log('\nBody-parser errors are client errors');

    await test('malformed JSON -> 400 INVALID_JSON, no parser detail, no stack', async () => {
      const r = await send('POST', LOGIN, JSON_HEADERS, `{"email": "${MARKER}", bad`);
      expectError(r, 400, 'INVALID_JSON', 'Request body is not valid JSON');
      assert.deepEqual(r.body, {
        success: false,
        statusCode: 400,
        message: 'Request body is not valid JSON',
        code: 'INVALID_JSON',
        errorSources: [{ path: '', message: 'Request body is not valid JSON' }],
        requestId: r.requestId,
      });
    });

    await test('malformed JSON on a route outside /auth gives the same answer', async () => {
      const r = await send('POST', '/rides/estimate', JSON_HEADERS, `{${MARKER}`);
      expectError(r, 400, 'INVALID_JSON', 'Request body is not valid JSON');
    });

    await test('malformed JSON is a 4xx, so it is not written to the error log', async () => {
      const before = await errorLogCount();
      await send('POST', LOGIN, JSON_HEADERS, '{bad');
      // persistErrorLog is fire-and-forget; give a (wrong) write time to land.
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.equal(await errorLogCount(), before);
    });

    await test('body larger than the limit -> 413 PAYLOAD_TOO_LARGE', async () => {
      const padding = 'a'.repeat(11 * 1024 * 1024);
      const r = await send('POST', LOGIN, JSON_HEADERS, JSON.stringify({ email: MARKER, padding }));
      expectError(r, 413, 'PAYLOAD_TOO_LARGE', 'Request body is too large');
    });

    await test('unsupported charset -> 415 UNSUPPORTED_MEDIA_TYPE', async () => {
      const r = await send(
        'POST',
        LOGIN,
        { 'content-type': 'application/json; charset=iso-8859-1' },
        `{"email":"${MARKER}"}`,
      );
      expectError(r, 415, 'UNSUPPORTED_MEDIA_TYPE', 'Unsupported charset in the request body');
    });

    await test('unsupported content encoding -> 415 UNSUPPORTED_MEDIA_TYPE', async () => {
      const r = await send(
        'POST',
        LOGIN,
        { ...JSON_HEADERS, 'content-encoding': 'x-unknown' },
        `{"email":"${MARKER}"}`,
      );
      expectError(
        r,
        415,
        'UNSUPPORTED_MEDIA_TYPE',
        'Unsupported content encoding in the request body',
      );
    });

    console.log('\nExisting error handling is unchanged');

    await test('valid JSON that fails validation -> 422 VALIDATION_ERROR', async () => {
      const r = await send('POST', LOGIN, JSON_HEADERS, JSON.stringify({ email: 'not-an-email' }));
      assert.equal(r.status, 422, r.text.slice(0, 200));
      assert.equal(r.body.code, 'VALIDATION_ERROR');
    });

    await test('unknown route -> 404', async () => {
      const r = await send('GET', '/definitely-not-a-route', {});
      assert.equal(r.status, 404, r.text.slice(0, 200));
      assert.equal(r.body.success, false);
    });

    await test('a form post to an auth route is still 415 UNSUPPORTED_MEDIA_TYPE (JSON-only guard)', async () => {
      const r = await send(
        'POST',
        LOGIN,
        { 'content-type': 'application/x-www-form-urlencoded' },
        'email=a%40deligo.test&password=x',
      );
      assert.equal(r.status, 415, r.text.slice(0, 200));
      assert.equal(r.body.code, 'UNSUPPORTED_MEDIA_TYPE');
    });

    await test('a missing token on a protected route is still 401', async () => {
      const r = await send('GET', '/profile/me', {});
      assert.equal(r.status, 401, r.text.slice(0, 200));
      assert.equal(r.body.code, 'UNAUTHORIZED');
    });

    console.log('\nError details');

    await test('named scalar details reach the client', async () => {
      assert.deepEqual(sourcesFor({ available: '12.50', status: 'APPROVED' }), [
        { path: 'available', message: '12.50' },
        { path: 'status', message: 'APPROVED' },
      ]);
      assert.deepEqual(sourcesFor({ operatorIds: [null, MARKER] }), [
        { path: 'operatorIds', message: MARKER },
      ]);
    });

    await test('internal details are not sent', async () => {
      assert.deepEqual(sourcesFor({ providerCode: MARKER, sessionId: MARKER, distanceKm: 3 }), [
        { path: '', message: 'Refused' },
      ]);
    });
  } finally {
    await clearRateLimits();
    server.close();
    await prisma.$disconnect();
    redis.disconnect();
  }
}

run()
  .then(() => {
    process.stdout.write(`\n${passed} passed, ${failures.length} failed\n`);
    process.exit(failures.length === 0 ? 0 : 1);
  })
  .catch((err: unknown) => {
    console.error('\n❌ Error-handler tests could not run:', err);
    process.exit(1);
  });
