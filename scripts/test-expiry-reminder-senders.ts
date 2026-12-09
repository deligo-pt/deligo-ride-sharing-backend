/**
 * Part 11, Step 5.5: the additive Push and Email senders
 * (src/modules/expiry-reminder/expiry-reminder.push.ts and expiry-reminder.email.ts).
 *
 * Pure stubs: no database, no Redis, no network, no .env, no config import. Firebase is a stub,
 * and Resend is either a stub or the REAL installed SDK driven through a stubbed `fetch`, so the
 * idempotency header and the SDK's real error shape are checked without sending anything.
 *
 *   npm run test:expiry-reminder-senders
 */
import assert from 'node:assert/strict';
import { Resend } from 'resend';
import { isInvalidTokenError } from '../src/modules/notification/notification.fcm-error';
import {
  classifyResendError,
  createPrismaEmailContactStore,
  sendExpiryReminderEmail,
  type EmailContact,
  type EmailSenderDeps,
  type ResendClient,
  type ResendEmailPayload,
  type ResendEmailResponse,
} from '../src/modules/expiry-reminder/expiry-reminder.email';
import {
  classifyPushError,
  createPrismaPushTokenStore,
  sendExpiryReminderPush,
  type PushMessage,
  type PushSenderDeps,
} from '../src/modules/expiry-reminder/expiry-reminder.push';

let passed = 0;
const failures: string[] = [];
const test = async (name: string, fn: () => Promise<void> | void): Promise<void> => {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failures.push(name);
    console.error(`  ✗ ${name}\n    ${error instanceof Error ? error.message : String(error)}`);
  }
};

// ---- log capture ----------------------------------------------------------------------------

const logged: string[] = [];
const realConsole = { ...console };
const captureLogs = (): void => {
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    console[level] = (...args: unknown[]): void => {
      logged.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
    };
  }
};
const restoreLogs = (): void => {
  Object.assign(console, realConsole);
};
/** Runs `fn` with console captured; returns what was printed. */
const withLogs = async <T>(fn: () => Promise<T>): Promise<[T, string]> => {
  const start = logged.length;
  captureLogs();
  try {
    const result = await fn();
    return [result, logged.slice(start).join('\n')];
  } finally {
    restoreLogs();
  }
};

/** Stubs may be told to fail with any value (a string, null, a plain object), as real providers do. */
const fail = (value: unknown): never => {
  throw value;
};

const firebaseError = (code: string, message = 'provider message'): Error =>
  Object.assign(new Error(message), { code });

// ---- push stubs -----------------------------------------------------------------------------

const TOKEN = 'fcm-SECRET-TOKEN-0123456789';

interface PushStub {
  deps: PushSenderDeps;
  sent: PushMessage[];
  cleared: Array<[string, string]>;
  lookups: string[];
}
const pushStub = (options: {
  token?: string | null;
  sendResult?: string;
  sendError?: unknown;
  lookupError?: unknown;
  clearError?: unknown;
}): PushStub => {
  const stub: PushStub = { deps: undefined as never, sent: [], cleared: [], lookups: [] };
  stub.deps = {
    messaging: {
      send: async (message) => {
        stub.sent.push(message);
        if (options.sendError !== undefined) return fail(options.sendError);
        return options.sendResult ?? 'projects/p/messages/0:123';
      },
    },
    tokens: {
      getFcmToken: async (userId) => {
        stub.lookups.push(userId);
        if (options.lookupError !== undefined) return fail(options.lookupError);
        return options.token === undefined ? TOKEN : options.token;
      },
      clearFcmToken: async (userId, token) => {
        if (options.clearError !== undefined) return fail(options.clearError);
        stub.cleared.push([userId, token]);
      },
    },
  };
  return stub;
};
const pushInput = { userId: 'user-1', title: 'Title', body: 'Body' };

// ---- email stubs ----------------------------------------------------------------------------

const ADDRESS = 'person.secret@example.com';
const PROVIDER_TEXT = `rejected recipient ${ADDRESS} with api key re_SECRETKEY`;

interface EmailStub {
  deps: EmailSenderDeps;
  calls: Array<{ payload: ResendEmailPayload; options?: { idempotencyKey?: string } }>;
}
const emailStub = (options: {
  contact?: EmailContact | null;
  response?: ResendEmailResponse;
  throws?: unknown;
  lookupError?: unknown;
  noClient?: boolean;
}): EmailStub => {
  const stub: EmailStub = { deps: undefined as never, calls: [] };
  const resend: ResendClient = {
    emails: {
      send: async (payload, requestOptions) => {
        stub.calls.push({ payload, options: requestOptions });
        if (options.throws !== undefined) return fail(options.throws);
        return options.response ?? { data: { id: 'email-id-1' }, error: null };
      },
    },
  };
  stub.deps = {
    resend: options.noClient ? null : resend,
    from: 'noreply@deligo.test',
    contacts: {
      getEmailContact: async () => {
        if (options.lookupError !== undefined) return fail(options.lookupError);
        return options.contact === undefined
          ? { email: ADDRESS, isEmailVerified: true }
          : options.contact;
      },
    },
  };
  return stub;
};
const emailInput = { userId: 'user-1', subject: 'Subject', html: '<p>Hi</p>', text: 'Hi' };
const apiError = (name: string, statusCode: number | null): ResendEmailResponse => ({
  data: null,
  error: { name, statusCode },
});

const main = async (): Promise<void> => {
  console.log('\nPush sender');

  await test('provider accepted: SENT with the provider message id', async () => {
    const stub = pushStub({ sendResult: 'projects/p/messages/abc' });
    const result = await sendExpiryReminderPush(stub.deps, {
      ...pushInput,
      data: { type: 'EXPIRY_REMINDER' },
    });
    assert.deepEqual(result, { outcome: 'SENT', providerMessageId: 'projects/p/messages/abc' });
    assert.deepEqual(stub.sent, [
      {
        token: TOKEN,
        notification: { title: 'Title', body: 'Body' },
        data: { type: 'EXPIRY_REMINDER' },
      },
    ]);
  });

  await test('the token is read from the store at send time, once per send', async () => {
    const stub = pushStub({});
    await sendExpiryReminderPush(stub.deps, pushInput);
    await sendExpiryReminderPush(stub.deps, pushInput);
    assert.deepEqual(stub.lookups, ['user-1', 'user-1']);
  });

  await test('empty data is omitted; an empty provider id is still SENT', async () => {
    const stub = pushStub({ sendResult: '' });
    const result = await sendExpiryReminderPush(stub.deps, { ...pushInput, data: {} });
    assert.deepEqual(result, { outcome: 'SENT' });
    assert.ok(!('data' in stub.sent[0]));
  });

  await test('missing token (null, empty, blank): SKIPPED NO_PUSH_TOKEN and nothing is sent', async () => {
    for (const token of [null, '', '   ']) {
      const stub = pushStub({ token });
      assert.deepEqual(await sendExpiryReminderPush(stub.deps, pushInput), {
        outcome: 'SKIPPED',
        reason: 'NO_PUSH_TOKEN',
      });
      assert.equal(stub.sent.length, 0);
    }
  });

  await test('invalid / unregistered token: permanent PUSH_TOKEN_INVALID and the token is cleared', async () => {
    for (const error of [
      firebaseError('messaging/registration-token-not-registered'),
      firebaseError('messaging/invalid-registration-token'),
      firebaseError(
        'messaging/invalid-argument',
        'The registration token is not a valid FCM registration token',
      ),
    ]) {
      const stub = pushStub({ sendError: error });
      assert.deepEqual(await sendExpiryReminderPush(stub.deps, pushInput), {
        outcome: 'FAILED',
        retryable: false,
        code: 'PUSH_TOKEN_INVALID',
      });
      assert.deepEqual(stub.cleared, [['user-1', TOKEN]]);
    }
  });

  await test('a failed cleanup does not change the result and logs no token', async () => {
    const stub = pushStub({
      sendError: firebaseError('messaging/registration-token-not-registered', TOKEN),
      clearError: new Error(`db down for ${TOKEN}`),
    });
    const [result, output] = await withLogs(() => sendExpiryReminderPush(stub.deps, pushInput));
    assert.deepEqual(result, { outcome: 'FAILED', retryable: false, code: 'PUSH_TOKEN_INVALID' });
    assert.match(output, /could not clear/);
    assert.ok(!output.includes(TOKEN));
  });

  await test('transient provider errors are retryable and never clear the token', async () => {
    const cases: Array<[string, string]> = [
      ['messaging/server-unavailable', 'PUSH_PROVIDER_UNAVAILABLE'],
      ['messaging/internal-error', 'PUSH_PROVIDER_UNAVAILABLE'],
      ['messaging/unknown-error', 'PUSH_UNKNOWN_ERROR'], // unreadable response: may have left
      ['messaging/message-rate-exceeded', 'PUSH_RATE_LIMITED'],
      ['messaging/device-message-rate-exceeded', 'PUSH_RATE_LIMITED'],
      ['messaging/topics-message-rate-exceeded', 'PUSH_RATE_LIMITED'],
      ['app/network-error', 'PUSH_NETWORK_ERROR'],
      ['app/network-timeout', 'PUSH_NETWORK_ERROR'],
    ];
    for (const [code, expected] of cases) {
      const stub = pushStub({ sendError: firebaseError(code) });
      assert.deepEqual(
        await sendExpiryReminderPush(stub.deps, pushInput),
        { outcome: 'FAILED', retryable: true, code: expected },
        code,
      );
      assert.equal(stub.cleared.length, 0, code);
    }
  });

  await test('permanent provider errors are not retryable and never clear the token', async () => {
    const cases: Array<[string, string]> = [
      ['messaging/invalid-argument', 'PUSH_REQUEST_REJECTED'], // not about the token
      ['messaging/invalid-payload', 'PUSH_REQUEST_REJECTED'],
      ['messaging/invalid-data-payload-key', 'PUSH_REQUEST_REJECTED'],
      ['messaging/payload-size-limit-exceeded', 'PUSH_REQUEST_REJECTED'],
      ['messaging/invalid-package-name', 'PUSH_REQUEST_REJECTED'],
      ['messaging/mismatched-credential', 'PUSH_PROVIDER_AUTH'],
      ['messaging/third-party-auth-error', 'PUSH_PROVIDER_AUTH'],
      ['messaging/authentication-error', 'PUSH_PROVIDER_AUTH'],
      ['app/invalid-credential', 'PUSH_PROVIDER_AUTH'],
    ];
    for (const [code, expected] of cases) {
      const stub = pushStub({ sendError: firebaseError(code, 'Invalid argument provided.') });
      assert.deepEqual(
        await sendExpiryReminderPush(stub.deps, pushInput),
        { outcome: 'FAILED', retryable: false, code: expected },
        code,
      );
      assert.equal(stub.cleared.length, 0, code);
    }
  });

  await test('an unrecognised error is reported (not swallowed) and treated as transient', async () => {
    for (const error of [new Error('boom'), 'a string', null, undefined, { code: 42 }, {}]) {
      const stub = pushStub({ sendError: error === undefined ? new Error('x') : error });
      assert.deepEqual(await sendExpiryReminderPush(stub.deps, pushInput), {
        outcome: 'FAILED',
        retryable: true,
        code: 'PUSH_UNKNOWN_ERROR',
      });
    }
  });

  await test('a token lookup failure is a retryable failure and nothing is sent', async () => {
    const stub = pushStub({ lookupError: new Error('db down') });
    assert.deepEqual(await sendExpiryReminderPush(stub.deps, pushInput), {
      outcome: 'FAILED',
      retryable: true,
      code: 'PUSH_TOKEN_LOOKUP_FAILED',
    });
    assert.equal(stub.sent.length, 0);
  });

  await test('no result or log ever contains the token, whatever the error says', async () => {
    const errors: unknown[] = [
      firebaseError('messaging/registration-token-not-registered', `bad ${TOKEN}`),
      firebaseError('messaging/server-unavailable', `down ${TOKEN}`),
      firebaseError('messaging/invalid-argument', `${TOKEN} invalid`),
      new Error(`mystery ${TOKEN}`),
    ];
    for (const error of errors) {
      const stub = pushStub({ sendError: error });
      const [result, output] = await withLogs(() => sendExpiryReminderPush(stub.deps, pushInput));
      assert.ok(!JSON.stringify(result).includes(TOKEN));
      assert.ok(!output.includes(TOKEN));
    }
    const ok = pushStub({});
    const [result, output] = await withLogs(() => sendExpiryReminderPush(ok.deps, pushInput));
    assert.ok(!JSON.stringify(result).includes(TOKEN) && !output.includes(TOKEN));
  });

  await test('a result has only the documented shape', async () => {
    const shapes = new Set<string>();
    for (const stub of [
      pushStub({}),
      pushStub({ token: null }),
      pushStub({ sendError: firebaseError('messaging/internal-error') }),
    ]) {
      shapes.add(
        Object.keys(await sendExpiryReminderPush(stub.deps, pushInput))
          .sort()
          .join(','),
      );
    }
    assert.deepEqual([...shapes].sort(), [
      'code,outcome,retryable',
      'outcome,providerMessageId',
      'outcome,reason',
    ]);
  });

  console.log('\nPush: shared token classification and cleanup');

  await test('isInvalidTokenError behaves exactly as the original NotificationService test did', () => {
    // The original, kept here verbatim to prove the extraction changed nothing.
    const original = (err: unknown): boolean => {
      const { code = '', message = '' } = (err ?? {}) as { code?: string; message?: string };
      return (
        code === 'messaging/registration-token-not-registered' ||
        code === 'messaging/invalid-registration-token' ||
        (code === 'messaging/invalid-argument' && /registration token/i.test(message))
      );
    };
    const codes = [
      '',
      'messaging/registration-token-not-registered',
      'messaging/invalid-registration-token',
      'messaging/invalid-argument',
      'messaging/server-unavailable',
      'app/network-error',
    ];
    const messages = ['', 'Invalid Registration Token', 'registration token', 'something else'];
    let checked = 0;
    for (const code of codes) {
      for (const message of messages) {
        assert.equal(isInvalidTokenError({ code, message }), original({ code, message }));
        checked += 1;
      }
    }
    for (const odd of [null, undefined, 'x', 7, {}, { code: null }]) {
      assert.equal(isInvalidTokenError(odd), original(odd));
    }
    assert.ok(checked > 20);
    assert.equal(
      classifyPushError(firebaseError('messaging/invalid-registration-token')).clearToken,
      true,
    );
  });

  await test('the Prisma token store reads and clears exactly like NotificationService.sendPush', async () => {
    const calls: Array<{ op: string; args: unknown }> = [];
    const db = {
      user: {
        findUnique: async (args: unknown) => {
          calls.push({ op: 'findUnique', args });
          return { fcmToken: TOKEN };
        },
        updateMany: async (args: unknown) => {
          calls.push({ op: 'updateMany', args });
          return { count: 1 };
        },
      },
    };
    const store = createPrismaPushTokenStore(db);
    assert.equal(await store.getFcmToken('u1'), TOKEN);
    await store.clearFcmToken('u1', TOKEN);
    assert.deepEqual(calls, [
      { op: 'findUnique', args: { where: { id: 'u1' }, select: { fcmToken: true } } },
      // only while the stored token is still the one that failed
      {
        op: 'updateMany',
        args: { where: { id: 'u1', fcmToken: TOKEN }, data: { fcmToken: null } },
      },
    ]);
    const noUser = createPrismaPushTokenStore({
      user: { findUnique: async () => null, updateMany: async () => ({}) },
    });
    assert.equal(await noUser.getFcmToken('missing'), null);
  });

  await test('the sender writes nothing but the dead-token clear (no other store call)', async () => {
    const ok = pushStub({});
    await sendExpiryReminderPush(ok.deps, pushInput);
    assert.equal(ok.cleared.length, 0);
    const transient = pushStub({ sendError: firebaseError('messaging/internal-error') });
    await sendExpiryReminderPush(transient.deps, pushInput);
    assert.equal(transient.cleared.length, 0);
  });

  console.log('\nEmail sender');

  await test('provider accepted: SENT with the message id, address verified and passed through', async () => {
    const stub = emailStub({});
    const result = await sendExpiryReminderEmail(stub.deps, emailInput);
    assert.deepEqual(result, { outcome: 'SENT', providerMessageId: 'email-id-1' });
    assert.equal(stub.calls.length, 1);
    assert.deepEqual(stub.calls[0].payload, {
      from: 'noreply@deligo.test',
      to: ADDRESS,
      subject: 'Subject',
      html: '<p>Hi</p>',
      text: 'Hi',
    });
    assert.equal(stub.calls[0].options, undefined); // no key supplied, none invented
  });

  await test('a provider response without a message id is still SENT, without an id', async () => {
    for (const response of [
      { data: {}, error: null },
      { data: null, error: null },
      { data: { id: '' }, error: null },
    ] satisfies ResendEmailResponse[]) {
      const stub = emailStub({ response });
      assert.deepEqual(await sendExpiryReminderEmail(stub.deps, emailInput), { outcome: 'SENT' });
    }
  });

  await test('missing email (null, empty, blank, unknown user): SKIPPED NO_EMAIL, nothing sent', async () => {
    for (const contact of [
      { email: null, isEmailVerified: true },
      { email: '', isEmailVerified: true },
      { email: '   ', isEmailVerified: true },
      { email: null, isEmailVerified: false },
      null,
    ]) {
      const stub = emailStub({ contact });
      assert.deepEqual(await sendExpiryReminderEmail(stub.deps, emailInput), {
        outcome: 'SKIPPED',
        reason: 'NO_EMAIL',
      });
      assert.equal(stub.calls.length, 0);
    }
  });

  await test('unverified email: SKIPPED EMAIL_NOT_VERIFIED; only a strict true passes', async () => {
    for (const isEmailVerified of [false, undefined, null, 'true', 1] as unknown as boolean[]) {
      const stub = emailStub({ contact: { email: ADDRESS, isEmailVerified } });
      assert.deepEqual(await sendExpiryReminderEmail(stub.deps, emailInput), {
        outcome: 'SKIPPED',
        reason: 'EMAIL_NOT_VERIFIED',
      });
      assert.equal(stub.calls.length, 0);
    }
  });

  await test('the address is read at send time, once per send, for the given user', async () => {
    const seen: string[] = [];
    const stub = emailStub({});
    stub.deps.contacts.getEmailContact = async (userId) => {
      seen.push(userId);
      return { email: ADDRESS, isEmailVerified: true };
    };
    await sendExpiryReminderEmail(stub.deps, emailInput);
    await sendExpiryReminderEmail(stub.deps, { ...emailInput, userId: 'user-2' });
    assert.deepEqual(seen, ['user-1', 'user-2']);
  });

  await test('Resend not configured: permanent EMAIL_PROVIDER_CONFIG (after the skip checks)', async () => {
    assert.deepEqual(
      await sendExpiryReminderEmail(emailStub({ noClient: true }).deps, emailInput),
      {
        outcome: 'FAILED',
        retryable: false,
        code: 'EMAIL_PROVIDER_CONFIG',
      },
    );
    assert.deepEqual(
      await sendExpiryReminderEmail(emailStub({ noClient: true, contact: null }).deps, emailInput),
      { outcome: 'SKIPPED', reason: 'NO_EMAIL' },
    );
  });

  await test('contact lookup failure: retryable EMAIL_CONTACT_LOOKUP_FAILED, nothing sent', async () => {
    const stub = emailStub({ lookupError: new Error('db down') });
    assert.deepEqual(await sendExpiryReminderEmail(stub.deps, emailInput), {
      outcome: 'FAILED',
      retryable: true,
      code: 'EMAIL_CONTACT_LOOKUP_FAILED',
    });
    assert.equal(stub.calls.length, 0);
  });

  await test('permanent provider failures are not retryable', async () => {
    const cases: Array<[string, number, string]> = [
      ['validation_error', 422, 'EMAIL_REQUEST_REJECTED'],
      ['invalid_parameter', 422, 'EMAIL_REQUEST_REJECTED'],
      ['missing_required_field', 422, 'EMAIL_REQUEST_REJECTED'],
      ['invalid_api_key', 403, 'EMAIL_PROVIDER_CONFIG'],
      ['missing_api_key', 401, 'EMAIL_PROVIDER_CONFIG'],
      ['restricted_api_key', 401, 'EMAIL_PROVIDER_CONFIG'],
      ['invalid_from_address', 422, 'EMAIL_PROVIDER_CONFIG'],
      ['monthly_quota_exceeded', 429, 'EMAIL_QUOTA_EXCEEDED'],
      ['security_error', 451, 'EMAIL_BLOCKED'],
      ['invalid_idempotency_key', 400, 'EMAIL_IDEMPOTENCY_KEY_REJECTED'],
      ['invalid_idempotent_request', 409, 'EMAIL_IDEMPOTENCY_KEY_REJECTED'],
    ];
    for (const [name, status, code] of cases) {
      const stub = emailStub({ response: apiError(name, status) });
      assert.deepEqual(
        await sendExpiryReminderEmail(stub.deps, emailInput),
        { outcome: 'FAILED', retryable: false, code },
        name,
      );
    }
  });

  await test('transient provider failures are retryable', async () => {
    const cases: Array<[string, number | null, string]> = [
      ['rate_limit_exceeded', 429, 'EMAIL_RATE_LIMITED'],
      ['daily_quota_exceeded', 429, 'EMAIL_DAILY_QUOTA_EXCEEDED'],
      ['concurrent_idempotent_requests', 409, 'EMAIL_IDEMPOTENCY_IN_PROGRESS'],
      ['internal_server_error', 500, 'EMAIL_PROVIDER_UNAVAILABLE'],
      ['application_error', 503, 'EMAIL_PROVIDER_UNAVAILABLE'],
      ['application_error', null, 'EMAIL_PROVIDER_UNAVAILABLE'], // no HTTP answer (network)
    ];
    for (const [name, status, code] of cases) {
      const stub = emailStub({ response: apiError(name, status) });
      assert.deepEqual(
        await sendExpiryReminderEmail(stub.deps, emailInput),
        { outcome: 'FAILED', retryable: true, code },
        `${name}/${status}`,
      );
    }
  });

  await test('the same HTTP status is judged by the error name first, then by the status', async () => {
    // 429 is retryable for a rate limit but not for the monthly quota; 409 differs by name too.
    assert.equal(
      classifyResendError({ name: 'rate_limit_exceeded', statusCode: 429 }).retryable,
      true,
    );
    assert.equal(
      classifyResendError({ name: 'monthly_quota_exceeded', statusCode: 429 }).retryable,
      false,
    );
    assert.equal(
      classifyResendError({ name: 'concurrent_idempotent_requests', statusCode: 409 }).retryable,
      true,
    );
    assert.equal(
      classifyResendError({ name: 'invalid_idempotent_request', statusCode: 409 }).retryable,
      false,
    );
    // a name this version does not know: the status decides
    for (const [status, retryable] of [
      [429, true],
      [408, true],
      [425, true],
      [500, true],
      [502, true],
      [400, false],
      [401, false],
      [404, false],
      [422, false],
    ] as const) {
      assert.equal(
        classifyResendError({ name: 'brand_new_error', statusCode: status }).retryable,
        retryable,
        `${status}`,
      );
    }
    // application_error with a 4xx status (a non-JSON error page) is not transient
    assert.equal(
      classifyResendError({ name: 'application_error', statusCode: 404 }).retryable,
      false,
    );
    // nothing usable at all: transient and unknown
    for (const odd of [undefined, null, {}, 'x', { name: 5 }]) {
      assert.deepEqual(classifyResendError(odd), { code: 'EMAIL_UNKNOWN_ERROR', retryable: true });
    }
  });

  await test('a thrown send is reported as a retryable unknown failure, not swallowed', async () => {
    const stub = emailStub({ throws: new Error(PROVIDER_TEXT) });
    assert.deepEqual(await sendExpiryReminderEmail(stub.deps, emailInput), {
      outcome: 'FAILED',
      retryable: true,
      code: 'EMAIL_UNKNOWN_ERROR',
    });
  });

  await test('no result or log contains the address, the key or the provider message', async () => {
    const stubs = [
      emailStub({}),
      emailStub({ contact: { email: ADDRESS, isEmailVerified: false } }),
      emailStub({ throws: new Error(PROVIDER_TEXT) }),
      emailStub({
        response: {
          data: null,
          error: { name: 'validation_error', statusCode: 422, message: PROVIDER_TEXT } as never,
        },
      }),
      emailStub({
        response: {
          data: null,
          error: { name: 'rate_limit_exceeded', statusCode: 429, message: PROVIDER_TEXT } as never,
        },
      }),
    ];
    for (const stub of stubs) {
      const [result, output] = await withLogs(() => sendExpiryReminderEmail(stub.deps, emailInput));
      const text = JSON.stringify(result) + output;
      assert.ok(
        !text.includes(ADDRESS) &&
          !text.includes('re_SECRETKEY') &&
          !text.includes('rejected recipient'),
      );
    }
  });

  await test('the Prisma contact store selects only the address and the verification flag', async () => {
    const calls: unknown[] = [];
    const store = createPrismaEmailContactStore({
      user: {
        findUnique: async (args) => {
          calls.push(args);
          return { email: ADDRESS, isEmailVerified: true };
        },
      },
    });
    assert.deepEqual(await store.getEmailContact('u1'), { email: ADDRESS, isEmailVerified: true });
    assert.deepEqual(calls, [
      { where: { id: 'u1' }, select: { email: true, isEmailVerified: true } },
    ]);
    const missing = createPrismaEmailContactStore({ user: { findUnique: async () => null } });
    assert.equal(await missing.getEmailContact('x'), null);
  });

  console.log('\nEmail: idempotency (against the REAL installed Resend SDK, fetch stubbed)');

  const realFetch = globalThis.fetch;
  interface FetchCall {
    url: string;
    headers: Headers;
    body: Record<string, unknown>;
  }
  const withFetch = async <T>(
    respond: () => Response | Promise<Response>,
    fn: (calls: FetchCall[]) => Promise<T>,
  ): Promise<T> => {
    const calls: FetchCall[] = [];
    globalThis.fetch = async (url: unknown, init?: RequestInit) => {
      calls.push({
        url: String(url),
        headers: new Headers(init?.headers),
        body: JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as Record<
          string,
          unknown
        >,
      });
      return respond();
    };
    try {
      return await fn(calls);
    } finally {
      globalThis.fetch = realFetch;
    }
  };
  const realDeps = (): EmailSenderDeps => ({
    resend: new Resend('re_test_key_not_real'),
    from: 'noreply@deligo.test',
    contacts: emailStub({}).deps.contacts,
  });
  const json = (status: number, body: unknown): Response =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  await test('the SDK sends the supplied key as the Idempotency-Key header', async () => {
    await withFetch(
      () => json(200, { id: 'real-sdk-id' }),
      async (calls) => {
        const result = await sendExpiryReminderEmail(realDeps(), {
          ...emailInput,
          idempotencyKey: 'reminder/abc:123',
        });
        assert.deepEqual(result, { outcome: 'SENT', providerMessageId: 'real-sdk-id' });
        assert.equal(calls.length, 1);
        assert.equal(calls[0].headers.get('idempotency-key'), 'reminder/abc:123');
        assert.match(calls[0].url, /\/emails$/);
        assert.equal(calls[0].body.to, ADDRESS);
      },
    );
  });

  await test('without a key the SDK sends no Idempotency-Key header', async () => {
    await withFetch(
      () => json(200, { id: 'x' }),
      async (calls) => {
        await sendExpiryReminderEmail(realDeps(), emailInput);
        assert.equal(calls[0].headers.get('idempotency-key'), null);
      },
    );
  });

  await test('an unusable key is rejected before anything is sent', async () => {
    await withFetch(
      () => json(200, { id: 'x' }),
      async (calls) => {
        for (const idempotencyKey of ['', ' ', 'has space', 'new\nline', 'naïve']) {
          assert.deepEqual(
            await sendExpiryReminderEmail(realDeps(), { ...emailInput, idempotencyKey }),
            { outcome: 'FAILED', retryable: false, code: 'EMAIL_IDEMPOTENCY_KEY_REJECTED' },
            JSON.stringify(idempotencyKey),
          );
        }
        assert.equal(calls.length, 0);
      },
    );
  });

  await test('the real SDK error shapes classify as designed (429, 422, 500, bad JSON, network)', async () => {
    const cases: Array<[() => Response | Promise<Response>, boolean, string]> = [
      [
        () => json(429, { name: 'rate_limit_exceeded', statusCode: 429, message: PROVIDER_TEXT }),
        true,
        'EMAIL_RATE_LIMITED',
      ],
      [
        () => json(422, { name: 'validation_error', statusCode: 422, message: PROVIDER_TEXT }),
        false,
        'EMAIL_REQUEST_REJECTED',
      ],
      [
        () => json(500, { name: 'internal_server_error', statusCode: 500, message: 'x' }),
        true,
        'EMAIL_PROVIDER_UNAVAILABLE',
      ],
      [
        () => new Response('<html>Bad Gateway</html>', { status: 502 }),
        true,
        'EMAIL_PROVIDER_UNAVAILABLE',
      ],
      [
        () => new Response('<html>Not Found</html>', { status: 404 }),
        false,
        'EMAIL_REQUEST_REJECTED',
      ],
      [
        () => {
          throw new TypeError('fetch failed');
        },
        true,
        'EMAIL_PROVIDER_UNAVAILABLE',
      ],
    ];
    for (const [respond, retryable, code] of cases) {
      const [result, output] = await withLogs(() =>
        withFetch(respond, () => sendExpiryReminderEmail(realDeps(), emailInput)),
      );
      assert.deepEqual(result, { outcome: 'FAILED', retryable, code });
      assert.ok(!JSON.stringify(result).includes(ADDRESS) && !output.includes(ADDRESS));
    }
  });

  console.log('\nBoundary');

  await test('no sender call writes anything except the optional dead-token clear', async () => {
    // The only mutating function in the whole sender surface is PushTokenStore.clearFcmToken.
    const push = pushStub({});
    const email = emailStub({});
    await sendExpiryReminderPush(push.deps, pushInput);
    await sendExpiryReminderEmail(email.deps, emailInput);
    assert.equal(push.cleared.length, 0);
    assert.equal(Object.keys(email.deps.contacts).join(), 'getEmailContact');
  });
};

main()
  .catch((error) => {
    restoreLogs();
    failures.push('fatal');
    console.error(error);
  })
  .finally(() => {
    restoreLogs();
    console.log(`\n${passed} passed, ${failures.length} failed`);
    if (failures.length) {
      console.error(`Failed: ${failures.join(', ')}`);
      process.exit(1);
    }
  });
