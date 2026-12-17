/**
 * Part 11, Step 3: an Admin sets the Operator's IMT licence expiry.
 *
 *   PATCH /api/v1/kyc/operators/:id/licence-expiry   body: { "licenceExpiresAt": "<ISO 8601 UTC>" }
 *
 * Goes through the real app over HTTP with real logins and checks:
 *  - ADMIN and SUPER_ADMIN can set and replace the date; DRIVER, FLEET_MANAGER and TVDE_OPERATOR
 *    get 403 and no token gets 401 (CUSTOMER has no password login, so it has no token here; it is
 *    refused by the same `authorize('ADMIN')` check);
 *  - only `TvdeOperator.licenceExpiresAt` changes: status, review fields, documents and the
 *    account are untouched, and the uploaded licence certificate is NOT marked verified;
 *  - a past date is accepted with the dispatch warning, a future date has no warning;
 *  - invalid input (missing, null, empty, date-only, offset, impossible date, non-string, extra
 *    keys such as licenceIssuedAt) is 422 and persists nothing;
 *  - unknown user 404, non-Operator target 400, DRAFT Operator 400;
 *  - a genuinely blocked Operator (block-user: account and Operator both SUSPENDED) can still be
 *    given a date, and both statuses stay as the block left them;
 *  - the update takes the same per-user lock as the other KYC actions: while another transaction
 *    holds it, the update waits, then decides on the state it finds, and it serializes with a real
 *    competing block-user without either overwriting the other;
 *  - a failing log sink cannot turn a committed update into an error response;
 *  - an Operator cannot set the date through onboarding (business and documents requests);
 *  - accept-user still approves an Operator with no body and no expiry required;
 *  - GET /kyc/pending exposes licenceExpiresAt on the Operator profile.
 *
 * Needs a LOCAL database and Redis (see scripts/helpers/local-only-env.ts, which refuses anything
 * else) and NODE_ENV=development. Everything it creates is removed at the end. It runs in its own
 * Redis database (scripts/helpers/isolated-redis-db.ts) and clears only the `rl:*` rate-limit
 * keys inside it between calls; it never deletes a key from any other database.
 * Run: `pnpm run test:operator-licence-expiry`.
 */
import './helpers/local-only-env';
import { operatorFileKey } from './helpers/private-files';
import './helpers/without-step-up';
import { isolatedRedisDb } from './helpers/isolated-redis-db';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import bcrypt from 'bcrypt';
import type { OperatorStatus, UserRole } from '@prisma/client';
import { createApp } from '../src/app';
import { REQUIRED_ONBOARDING_DOCUMENT_TYPES } from '../src/modules/operator/operator.constant';
import prisma from '../src/config/db';
import { withoutAuditedUsers } from './helpers/audited-users';
import { redis } from '../src/utils/redis';
import { grantAdminPermissions } from './helpers/admin-permissions';
import { withAdminMfa } from './helpers/admin-mfa';

const RUN = crypto.randomBytes(3).toString('hex');
const PASSWORD = 'Test@12345';
const FUTURE = '2031-06-30T00:00:00.000Z';
const FUTURE_2 = '2033-01-15T00:00:00.000Z';
const PAST = '2020-01-01T00:00:00.000Z';

/** The private key of `name`, in that Operator's own folder. */
const fileKey = (owner: { operatorId: string }, name: string): string =>
  operatorFileKey(owner.operatorId, `${RUN}-${name}`);

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

let passed = 0;
const userIds: string[] = [];
const operatorIds: string[] = [];

const test = async (name: string, fn: () => Promise<void>): Promise<void> => {
  await fn();
  passed += 1;
  console.log(`✅ ${name}`);
};

const createUser = async (role: UserRole, label: string, withProfile = false) => {
  const email = `oplic.${RUN}.${label}@deligo.test`;
  const user = await prisma.user.create({
    data: {
      email,
      role,
      status: 'ACTIVE',
      isEmailVerified: true,
      referralCode: `OL${RUN}${label}`.toUpperCase().slice(0, 14),
    },
  });
  userIds.push(user.id);
  if (role === 'ADMIN') await grantAdminPermissions(user.id);
  await prisma.account.create({
    data: {
      userId: user.id,
      provider: 'CREDENTIALS',
      providerAccountId: user.id,
      email,
      passwordHash: await bcrypt.hash(PASSWORD, 10),
    },
  });
  if (withProfile) {
    await prisma.adminProfile.create({
      data: {
        userId: user.id,
        accessLabel: role === 'SUPER_ADMIN' ? null : 'SUPPORT',
        department: role === 'SUPER_ADMIN' ? 'PLATFORM_ADMINISTRATION' : 'SUPPORT',
      },
    });
  }
  return { id: user.id, email };
};

/** An Operator user with a TvdeOperator row in the given status. */
const createOperator = async (
  label: string,
  status: OperatorStatus,
  extra: { licenceExpiresAt?: Date | null; userStatus?: 'ACTIVE' | 'PENDING_VERIFICATION' } = {},
) => {
  const user = await createUser('TVDE_OPERATOR', label);
  if (extra.userStatus) {
    await prisma.user.update({ where: { id: user.id }, data: { status: extra.userStatus } });
  }
  const operator = await prisma.tvdeOperator.create({
    data: {
      userId: user.id,
      status,
      tradingName: `Operator ${RUN} ${label}`,
      imtLicenceNumber: `IMT-${RUN}-${label}`,
      nif: `NIF${RUN}${label}`,
      submittedAt: status === 'DRAFT' ? null : new Date(),
      licenceExpiresAt: extra.licenceExpiresAt ?? null,
    },
  });
  operatorIds.push(operator.id);
  return { userId: user.id, email: user.email, operatorId: operator.id };
};

const operatorRow = (operatorId: string) =>
  prisma.tvdeOperator.findUniqueOrThrow({ where: { id: operatorId } });

/** Everything on the row except the two columns this endpoint is allowed to touch. */
const untouchedColumns = (row: Awaited<ReturnType<typeof operatorRow>>): Json =>
  Object.fromEntries(
    Object.entries(row).filter(([key]) => key !== 'licenceExpiresAt' && key !== 'updatedAt'),
  );

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Waits until `count` database sessions are blocked on a row lock of the account-status kind. */
const waitForLockWaiters = async (count: number): Promise<void> => {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const rows = await prisma.$queryRaw<Array<{ waiting: bigint }>>`
      SELECT count(*) AS waiting FROM pg_stat_activity
      WHERE datname = current_database()
        AND pid <> pg_backend_pid()
        AND wait_event_type = 'Lock'
        AND query ILIKE '%FOR NO KEY UPDATE%'`;
    if (Number(rows[0].waiting) >= count) return;
    assert.ok(Date.now() < deadline, `${count} request(s) never reached the lock wait`);
    await sleep(25);
  }
};

type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

/**
 * Takes the same row lock as KycService.lockAccountStatus and keeps it until release() is called.
 * `action` runs inside that transaction, just before it commits.
 */
const holdAccountLock = async (userId: string, action: (tx: Tx) => Promise<void> = async () => {}) => {
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  let locked!: () => void;
  const hasLock = new Promise<void>((resolve) => (locked = resolve));
  const done = prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "users" WHERE "id" = ${userId} FOR NO KEY UPDATE`;
      locked();
      await released;
      await action(tx);
    },
    { timeout: 30_000, maxWait: 10_000 },
  );
  await Promise.race([hasLock, done]);
  return { release, done };
};

const isPending = async (request: Promise<unknown>): Promise<boolean> =>
  (await Promise.race([request, Promise.resolve('pending')])) === 'pending';

async function run(): Promise<void> {
  const server = http.createServer(createApp());
  await new Promise<void>((resolve) => server.listen(0, () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const base = `http://127.0.0.1:${port}/api/v1`;

  const clearRateLimits = async (): Promise<void> => {
    // The counters belong to this run's own Redis database. Refuse to delete anything if the
    // connection is not on it, so a wrong REDIS_URL can never reach another application's keys.
    assert.ok(
      isolatedRedisDb !== 0 && redis.options.db === isolatedRedisDb,
      'refusing to clear rate limits: the test is not on its dedicated Redis database',
    );
    const keys = await redis.keys('rl:*');
    if (keys.length > 0) await redis.del(...keys);
  };
  const call = async (method: string, path: string, token?: string, body?: unknown) => {
    await clearRateLimits();
    const response = await fetch(`${base}${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as Json };
  };
  const login = async (portal: string, email: string): Promise<string> => {
    await clearRateLimits();
    const post = async (path: string, body: unknown) => {
      const response = await fetch(`${base}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      return { status: response.status, json: (await response.json()) as Json };
    };
    const { status, json } = await withAdminMfa(
      email,
      () => post(`/auth/${portal}/login`, { email, password: PASSWORD }),
      (response) => response.json.data,
      (body) => post('/auth/login/mfa', body),
    );
    assert.equal(status, 200, `${portal} login`);
    return json.data.tokens.accessToken as string;
  };
  const setExpiry = (token: string | undefined, userId: string, body: unknown) =>
    // Every change of the date needs a reason for the audit log.
    call('PATCH', `/kyc/operators/${userId}/licence-expiry`, token, {
      reason: 'Licence checked',
      ...(body as object),
    });

  // --- actors -------------------------------------------------------------------------------
  const admin = await createUser('ADMIN', 'admin', true);
  const superAdmin = await createUser('SUPER_ADMIN', 'super', true);
  const driver = await createUser('DRIVER', 'driver');
  await prisma.driverProfile.create({ data: { userId: driver.id, kycStatus: 'PENDING_DOCS' } });
  const fleetManager = await createUser('FLEET_MANAGER', 'fleet');

  const adminToken = await login('admin', admin.email);
  const superToken = await login('admin', superAdmin.email);
  const driverToken = await login('driver', driver.email);

  // The main target: an APPROVED Operator that also has an uploaded (unverified) licence document.
  const approved = await createOperator('apr', 'APPROVED');
  const licenceDocument = await prisma.tvdeOperatorDocument.create({
    data: {
      operatorId: approved.operatorId,
      type: 'IMT_LICENCE_CERTIFICATE',
      fileUrl: fileKey(approved, 'imt'),
      uploadedById: approved.userId,
    },
  });
  const approvedToken = await login('operator', approved.email);

  // A Fleet Manager signs in only with an ACTIVE membership of an Operator.
  await prisma.operatorMember.create({
    data: {
      userId: fleetManager.id,
      tvdeOperatorId: approved.operatorId,
      status: 'ACTIVE',
      activatedAt: new Date(),
    },
  });
  const fleetToken = await login('fleet-manager', fleetManager.email);

  await test('ADMIN sets a valid expiry on an APPROVED Operator; only licenceExpiresAt changes', async () => {
    const before = await operatorRow(approved.operatorId);
    const userBefore = await prisma.user.findUniqueOrThrow({ where: { id: approved.userId } });
    assert.equal(before.licenceExpiresAt, null);

    const response = await setExpiry(adminToken, approved.userId, { licenceExpiresAt: FUTURE });
    assert.equal(response.status, 200);
    assert.equal(response.body.success, true);
    assert.equal(response.body.message, 'Operator licence expiry updated successfully');
    const data = response.body.data as Json;
    assert.deepEqual(Object.keys(data).sort(), [
      'message',
      'operator',
      'previousLicenceExpiresAt',
      'userId',
      'warning',
    ]);
    assert.equal(data.userId, approved.userId);
    assert.equal(data.previousLicenceExpiresAt, null);
    assert.equal(data.warning, null, 'a future date carries no warning');
    assert.deepEqual(Object.keys(data.operator).sort(), [
      'id',
      'imtLicenceNumber',
      'licenceExpiresAt',
      'status',
      'tradingName',
      'updatedAt',
    ]);
    assert.equal(data.operator.id, approved.operatorId);
    assert.equal(data.operator.status, 'APPROVED');
    assert.equal(data.operator.licenceExpiresAt, FUTURE);

    const after = await operatorRow(approved.operatorId);
    assert.equal(after.licenceExpiresAt?.toISOString(), FUTURE);
    assert.deepEqual(untouchedColumns(after), untouchedColumns(before), 'no other column changed');
    const userAfter = await prisma.user.findUniqueOrThrow({ where: { id: approved.userId } });
    assert.deepEqual(userAfter, userBefore, 'the account is untouched');
  });

  await test('the uploaded licence certificate is not marked verified by this endpoint', async () => {
    const document = await prisma.tvdeOperatorDocument.findUniqueOrThrow({
      where: { id: licenceDocument.id },
    });
    assert.equal(document.status, 'SUBMITTED');
    assert.equal(document.reviewedAt, null);
    assert.equal(document.reviewedById, null);
    assert.equal(document.expiresAt, null, 'TvdeOperatorDocument.expiresAt is not used');
  });

  await test('SUPER_ADMIN can set the expiry too, and an Admin can replace an existing date', async () => {
    const replaced = await setExpiry(superToken, approved.userId, { licenceExpiresAt: FUTURE_2 });
    assert.equal(replaced.status, 200);
    assert.equal(replaced.body.data.previousLicenceExpiresAt, FUTURE);
    assert.equal(replaced.body.data.operator.licenceExpiresAt, FUTURE_2);
    assert.equal((await operatorRow(approved.operatorId)).licenceExpiresAt?.toISOString(), FUTURE_2);

    const again = await setExpiry(adminToken, approved.userId, { licenceExpiresAt: FUTURE });
    assert.equal(again.status, 200);
    assert.equal(again.body.data.previousLicenceExpiresAt, FUTURE_2);
    assert.equal((await operatorRow(approved.operatorId)).licenceExpiresAt?.toISOString(), FUTURE);
  });

  await test('a past date is accepted and returns the dispatch warning', async () => {
    const before = await operatorRow(approved.operatorId);
    const response = await setExpiry(adminToken, approved.userId, { licenceExpiresAt: PAST });
    assert.equal(response.status, 200);
    assert.equal(response.body.data.operator.licenceExpiresAt, PAST);
    const warning = response.body.data.warning as string;
    assert.equal(typeof warning, 'string');
    assert.match(warning, /in the past/);
    assert.match(warning, /blocks dispatch eligibility immediately/);
    assert.match(warning, /every Driver associated with this Operator/);
    const after = await operatorRow(approved.operatorId);
    assert.equal(after.licenceExpiresAt?.toISOString(), PAST);
    assert.deepEqual(untouchedColumns(after), untouchedColumns(before));
    // Put a valid date back for the later tests.
    await setExpiry(adminToken, approved.userId, { licenceExpiresAt: FUTURE });
  });

  await test('every non-DRAFT Operator status may be updated, and the status stays as it was', async () => {
    const statuses: OperatorStatus[] = [
      'SUBMITTED',
      'UNDER_REVIEW',
      'APPROVED',
      'REJECTED',
      'SUSPENDED',
      'DEACTIVATED',
    ];
    for (const status of statuses) {
      const target = await createOperator(`st${status.slice(0, 5).toLowerCase()}`, status);
      const before = await operatorRow(target.operatorId);
      const response = await setExpiry(adminToken, target.userId, { licenceExpiresAt: FUTURE });
      assert.equal(response.status, 200, status);
      assert.equal(response.body.data.operator.status, status);
      const after = await operatorRow(target.operatorId);
      assert.equal(after.licenceExpiresAt?.toISOString(), FUTURE, status);
      assert.deepEqual(untouchedColumns(after), untouchedColumns(before), status);
    }
  });

  await test('a blocked Operator (account and Operator both SUSPENDED, as block-user leaves them) can still get a date', async () => {
    // Built with the real block-user endpoint, so the fixture is exactly what production produces.
    const target = await createOperator('blocked', 'APPROVED');
    const block = await call('PATCH', `/kyc/${target.userId}/block-user`, adminToken, { reason: 'Test block' });
    assert.equal(block.status, 200);

    const userBefore = await prisma.user.findUniqueOrThrow({ where: { id: target.userId } });
    const before = await operatorRow(target.operatorId);
    assert.equal(userBefore.status, 'SUSPENDED', 'the account is blocked');
    assert.equal(userBefore.previousStatus, 'ACTIVE');
    assert.equal(before.status, 'SUSPENDED', 'the Operator is blocked');
    assert.equal(before.previousStatus, 'APPROVED');
    assert.equal(before.reviewedById, admin.id);

    const response = await setExpiry(adminToken, target.userId, { licenceExpiresAt: FUTURE });
    assert.equal(response.status, 200, 'a blocked account does not stop the Admin entering a date');
    assert.equal(response.body.data.operator.status, 'SUSPENDED');

    const userAfter = await prisma.user.findUniqueOrThrow({ where: { id: target.userId } });
    const after = await operatorRow(target.operatorId);
    assert.deepEqual(userAfter, userBefore, 'the account row is untouched: still SUSPENDED');
    assert.equal(after.status, 'SUSPENDED');
    assert.equal(after.previousStatus, 'APPROVED');
    assert.equal(after.licenceExpiresAt?.toISOString(), FUTURE);
    assert.deepEqual(untouchedColumns(after), untouchedColumns(before), 'no other column changed');

    // The date does not disturb the block: unblocking still restores both earlier states.
    const unblock = await call('PATCH', `/kyc/${target.userId}/unblock-user`, adminToken, { reason: 'Test unblock' });
    assert.equal(unblock.status, 200);
    assert.equal((await operatorRow(target.operatorId)).status, 'APPROVED');
    assert.equal(
      (await prisma.user.findUniqueOrThrow({ where: { id: target.userId } })).status,
      'ACTIVE',
    );
    assert.equal(
      (await operatorRow(target.operatorId)).licenceExpiresAt?.toISOString(),
      FUTURE,
      'and the date survives the unblock',
    );
  });

  await test('the update waits for the account-status lock, then decides on the state it finds', async () => {
    // Another transaction holds the lock and, before committing, moves the Operator to DRAFT: a
    // state the endpoint refuses. An update that checked the status before taking the lock (or
    // never took it) would not see DRAFT and would save the date.
    const target = await createOperator('lockwait', 'SUBMITTED');
    const holder = await holdAccountLock(target.userId, async (tx) => {
      await tx.tvdeOperator.update({ where: { id: target.operatorId }, data: { status: 'DRAFT' } });
    });

    const request = setExpiry(adminToken, target.userId, { licenceExpiresAt: FUTURE });
    await waitForLockWaiters(1);
    assert.ok(await isPending(request), 'the request is blocked while the lock is held');
    assert.equal((await operatorRow(target.operatorId)).licenceExpiresAt, null, 'nothing saved yet');

    holder.release();
    await holder.done;
    const response = await request;
    assert.equal(response.status, 400, 'it saw the DRAFT state committed under the lock');
    assert.match(JSON.stringify(response.body), /not submitted onboarding/);
    const after = await operatorRow(target.operatorId);
    assert.equal(after.status, 'DRAFT', 'the other transaction\'s change is intact');
    assert.equal(after.licenceExpiresAt, null, 'and no date was written');
  });

  await test('it serializes with a real block-user: neither overwrites the other, in either order', async () => {
    const target = await createOperator('race', 'APPROVED');
    const holder = await holdAccountLock(target.userId);

    // Both are real HTTP requests, parked behind the same lock. Which one gets the lock first is
    // up to the database, so the assertions below hold for either order.
    const block = call('PATCH', `/kyc/${target.userId}/block-user`, adminToken, { reason: 'Test block' });
    const expiry = setExpiry(adminToken, target.userId, { licenceExpiresAt: FUTURE });
    await waitForLockWaiters(2);
    assert.ok(await isPending(block), 'block-user is waiting for the lock');
    assert.ok(await isPending(expiry), 'the expiry update is waiting for the lock');
    assert.equal((await operatorRow(target.operatorId)).status, 'APPROVED', 'nothing applied yet');

    holder.release();
    await holder.done;
    const [blocked, updated] = await Promise.all([block, expiry]);
    assert.equal(blocked.status, 200);
    assert.equal(updated.status, 200);
    assert.ok(['APPROVED', 'SUSPENDED'].includes(updated.body.data.operator.status));

    const user = await prisma.user.findUniqueOrThrow({ where: { id: target.userId } });
    const operator = await operatorRow(target.operatorId);
    assert.equal(user.status, 'SUSPENDED');
    assert.equal(user.previousStatus, 'ACTIVE');
    assert.equal(operator.status, 'SUSPENDED', 'the block was not undone by the date update');
    assert.equal(operator.previousStatus, 'APPROVED', 'the block recorded the real earlier status');
    assert.equal(operator.reviewedById, admin.id);
    assert.equal(operator.licenceExpiresAt?.toISOString(), FUTURE, 'the date was not lost to the block');

    // Two date updates racing on one Operator serialize too: each reports the value it replaced.
    const second = await createOperator('race2', 'APPROVED');
    const lock = await holdAccountLock(second.userId);
    const first = setExpiry(adminToken, second.userId, { licenceExpiresAt: FUTURE });
    const other = setExpiry(superToken, second.userId, { licenceExpiresAt: FUTURE_2 });
    await waitForLockWaiters(2);
    lock.release();
    await lock.done;
    const results = await Promise.all([first, other]);
    assert.deepEqual(results.map((r) => r.status), [200, 200]);
    const inputs = [FUTURE, FUTURE_2];
    const previous = results.map((r) => r.body.data.previousLicenceExpiresAt as string | null);
    const final = (await operatorRow(second.operatorId)).licenceExpiresAt?.toISOString();
    // Whoever ran first replaced nothing; whoever ran second replaced exactly the first one's date,
    // and the stored date is the second one's. If the two had overlapped, both would report null.
    assert.equal(previous.filter((value) => value === null).length, 1, 'exactly one saw an empty date');
    const firstIndex = previous.findIndex((value) => value === null);
    const secondIndex = 1 - firstIndex;
    assert.equal(previous[secondIndex], inputs[firstIndex], 'the later update saw the earlier one');
    assert.equal(final, inputs[secondIndex], 'the later update is the one that is stored');
  });

  await test('a failing log sink cannot turn a committed update into an error response', async () => {
    const target = await createOperator('logfail', 'APPROVED');
    const original = console.info;
    let thrown = 0;
    console.info = (...args: unknown[]): void => {
      if (String(args[0]).startsWith('[kyc] Operator licence expiry set')) {
        thrown += 1;
        throw new Error('log sink broke');
      }
      original(...args);
    };
    let response;
    try {
      response = await setExpiry(adminToken, target.userId, { licenceExpiresAt: FUTURE });
    } finally {
      console.info = original;
    }
    assert.equal(thrown, 1, 'the audit log line was attempted and failed');
    assert.equal(response.status, 200);
    assert.equal(response.body.data.operator.licenceExpiresAt, FUTURE);
    assert.equal((await operatorRow(target.operatorId)).licenceExpiresAt?.toISOString(), FUTURE);
  });

  await test('DRAFT Operator is rejected (400) and nothing is saved', async () => {
    const draft = await createOperator('draft', 'DRAFT');
    const response = await setExpiry(adminToken, draft.userId, { licenceExpiresAt: FUTURE });
    assert.equal(response.status, 400);
    assert.match(JSON.stringify(response.body), /not submitted onboarding/);
    assert.equal((await operatorRow(draft.operatorId)).licenceExpiresAt, null);
  });

  await test('non-existent user is 404; a non-Operator target is 400', async () => {
    const missing = await setExpiry(adminToken, crypto.randomUUID(), { licenceExpiresAt: FUTURE });
    assert.equal(missing.status, 404);

    const notOperator = await setExpiry(adminToken, driver.id, { licenceExpiresAt: FUTURE });
    assert.equal(notOperator.status, 400);
    assert.match(JSON.stringify(notOperator.body), /TVDE_OPERATOR/);
    const notOperatorAdmin = await setExpiry(adminToken, admin.id, { licenceExpiresAt: FUTURE });
    assert.equal(notOperatorAdmin.status, 400);

    // An Operator account without an Operator profile is a missing profile (404), not a crash.
    const bare = await createUser('TVDE_OPERATOR', 'bare');
    const noProfile = await setExpiry(adminToken, bare.id, { licenceExpiresAt: FUTURE });
    assert.equal(noProfile.status, 404);
  });

  await test('invalid input is 422 and persists nothing', async () => {
    const target = await createOperator('inval', 'UNDER_REVIEW', {
      licenceExpiresAt: new Date(FUTURE),
    });
    const before = await operatorRow(target.operatorId);

    const bodies: Array<[string, unknown]> = [
      ['missing field', {}],
      ['null', { licenceExpiresAt: null }],
      ['empty string', { licenceExpiresAt: '' }],
      ['date-only', { licenceExpiresAt: '2030-12-31' }],
      ['offset', { licenceExpiresAt: '2030-12-31T00:00:00+01:00' }],
      ['local time (no Z)', { licenceExpiresAt: '2030-12-31T00:00:00' }],
      ['impossible date', { licenceExpiresAt: '2030-02-30T00:00:00Z' }],
      ['not a date', { licenceExpiresAt: 'tomorrow' }],
      ['number', { licenceExpiresAt: 1893456000000 }],
      ['boolean', { licenceExpiresAt: true }],
      ['licenceIssuedAt is not accepted', { licenceExpiresAt: FUTURE_2, licenceIssuedAt: PAST }],
      ['licenceIssuedAt alone', { licenceIssuedAt: PAST }],
      ['unknown key', { licenceExpiresAt: FUTURE_2, status: 'APPROVED' }],
    ];
    for (const [label, body] of bodies) {
      const response = await setExpiry(adminToken, target.userId, body);
      assert.equal(response.status, 422, label);
      assert.equal(response.body.success, false, label);
    }
    const noBody = await call('PATCH', `/kyc/operators/${target.userId}/licence-expiry`, adminToken);
    assert.equal(noBody.status, 422, 'no body at all');
    const badId = await call('PATCH', '/kyc/operators/not-a-uuid/licence-expiry', adminToken, {
      licenceExpiresAt: FUTURE_2,
    });
    assert.equal(badId.status, 422, 'invalid user id');

    const after = await operatorRow(target.operatorId);
    assert.equal(after.licenceExpiresAt?.toISOString(), FUTURE, 'the stored date is unchanged');
    assert.deepEqual(after, before, 'the whole row is unchanged, updatedAt included');
  });

  await test('the error names the field for a clearing attempt (null cannot clear the date)', async () => {
    const response = await setExpiry(adminToken, approved.userId, { licenceExpiresAt: null });
    assert.equal(response.status, 422);
    assert.ok(JSON.stringify(response.body).includes('licenceExpiresAt'));
    assert.equal((await operatorRow(approved.operatorId)).licenceExpiresAt?.toISOString(), FUTURE);
  });

  await test('DRIVER, FLEET_MANAGER and TVDE_OPERATOR get 403; no token gets 401; nothing changes', async () => {
    const before = await operatorRow(approved.operatorId);
    const attempts: Array<[string, string | undefined]> = [
      ['no token', undefined],
      ['driver', driverToken],
      ['fleet manager', fleetToken],
      ['the Operator itself', approvedToken],
    ];
    for (const [label, token] of attempts) {
      const response = await setExpiry(token, approved.userId, { licenceExpiresAt: FUTURE_2 });
      assert.equal(response.status, token ? 403 : 401, label);
    }
    assert.deepEqual(await operatorRow(approved.operatorId), before);
  });

  await test('an Operator cannot set the date through onboarding requests', async () => {
    const editable = await createOperator('edit', 'REJECTED', {
      licenceExpiresAt: new Date(FUTURE),
    });
    const token = await login('operator', editable.email);
    const before = await operatorRow(editable.operatorId);

    const business = await call('PATCH', '/operator/onboarding/business', token, {
      tradingName: `Operator ${RUN} edit renamed`,
      imtLicenceNumber: `IMT-${RUN}-edit`,
      nif: `NIF${RUN}edit`,
      licenceExpiresAt: '2099-01-01T00:00:00Z',
      licenceIssuedAt: '2000-01-01T00:00:00Z',
    });
    assert.equal(business.status, 200);
    assert.equal(business.body.data.licenceExpiresAt, FUTURE, 'the response still shows the old date');

    const documents = await call('PATCH', '/operator/onboarding/documents', token, {
      imtLicenceCertificateKey: fileKey(editable, 'edit-imt'),
      licenceExpiresAt: '2099-01-01T00:00:00Z',
    });
    assert.equal(documents.status, 200);
    assert.equal(documents.body.data.licenceExpiresAt, FUTURE);

    const after = await operatorRow(editable.operatorId);
    assert.equal(after.licenceExpiresAt?.toISOString(), FUTURE, 'the stored date is unchanged');
    assert.equal(after.licenceIssuedAt, null, 'licenceIssuedAt is not writable either');
    assert.equal(after.tradingName, `Operator ${RUN} edit renamed`, 'the legitimate field did save');
    assert.equal(before.licenceExpiresAt?.toISOString(), FUTURE);
    const document = await prisma.tvdeOperatorDocument.findFirstOrThrow({
      where: { operatorId: editable.operatorId, type: 'IMT_LICENCE_CERTIFICATE', isCurrent: true },
    });
    assert.equal(document.expiresAt, null, 'TvdeOperatorDocument.expiresAt stays unused');
  });

  /** Every document approval needs, so that the licence date is what these tests vary. */
  const completeDocuments = async (owner: { operatorId: string; userId: string }): Promise<void> => {
    await prisma.tvdeOperatorDocument.createMany({
      data: REQUIRED_ONBOARDING_DOCUMENT_TYPES.map((type) => ({
        operatorId: owner.operatorId,
        type,
        fileUrl: fileKey(owner, `doc-${type}`),
        uploadedById: owner.userId,
      })),
    });
  };
  const acceptOperator = (userId: string) =>
    call('PATCH', `/kyc/${userId}/accept-user`, adminToken, { reason: 'Test approval' });

  await test('accept-user needs an unexpired licence date, and keeps the review fields after', async () => {
    const pending = await createOperator('acc', 'SUBMITTED', { userStatus: 'PENDING_VERIFICATION' });
    await completeDocuments(pending);

    const early = await acceptOperator(pending.userId);
    assert.equal(early.status, 409);
    assert.equal((await operatorRow(pending.operatorId)).status, 'SUBMITTED');

    assert.equal((await setExpiry(adminToken, pending.userId, { licenceExpiresAt: FUTURE })).status, 200);
    const response = await acceptOperator(pending.userId);
    assert.equal(response.status, 200);
    assert.equal(response.body.data.status, 'ACTIVE');
    const operator = await operatorRow(pending.operatorId);
    assert.equal(operator.status, 'APPROVED');
    assert.equal(operator.reviewedById, admin.id);
    assert.equal(operator.licenceExpiresAt?.toISOString(), FUTURE, 'approval does not change the date');
    const documents = await prisma.tvdeOperatorDocument.findMany({
      where: { operatorId: pending.operatorId },
    });
    assert.ok(documents.every((d) => d.status === 'VERIFIED'));

    // A later Admin entry changes the date only; the approval fields stay as the review set them.
    const reviewFields = {
      status: operator.status,
      reviewedAt: operator.reviewedAt,
      reviewedById: operator.reviewedById,
      lastVerifiedAt: operator.lastVerifiedAt,
    };
    assert.equal((await setExpiry(adminToken, pending.userId, { licenceExpiresAt: FUTURE_2 })).status, 200);
    const after = await operatorRow(pending.operatorId);
    assert.deepEqual(
      {
        status: after.status,
        reviewedAt: after.reviewedAt,
        reviewedById: after.reviewedById,
        lastVerifiedAt: after.lastVerifiedAt,
      },
      reviewFields,
    );
    assert.equal(after.licenceExpiresAt?.toISOString(), FUTURE_2);
  });

  await test('GET /kyc/pending exposes licenceExpiresAt on the Operator profile', async () => {
    const queued = await createOperator('que', 'SUBMITTED', {
      licenceExpiresAt: new Date(FUTURE_2),
      userStatus: 'PENDING_VERIFICATION',
    });
    const unset = await createOperator('uns', 'UNDER_REVIEW', { userStatus: 'PENDING_VERIFICATION' });

    for (const path of ['/kyc/pending?role=TVDE_OPERATOR&limit=100', '/kyc/pending?limit=100']) {
      const response = await setPending(path);
      const item = response.find((i) => i.id === queued.userId);
      assert.ok(item, `${path}: queued Operator present`);
      assert.deepEqual(
        Object.keys(item.tvdeOperatorProfile).sort(),
        [
          'contactEmail',
          'contactPhone',
          'createdAt',
          'documents',
          'id',
          'imtLicenceNumber',
          'legalCompanyName',
          'licenceExpiresAt',
          'nif',
          'operatorReference',
          'photoUrl',
          'status',
          'submittedAt',
          'tradingName',
        ],
        `${path}: Operator profile keys`,
      );
      assert.equal(item.tvdeOperatorProfile.licenceExpiresAt, FUTURE_2);
      const notSet = response.find((i) => i.id === unset.userId);
      assert.ok(notSet, `${path}: unset Operator present`);
      assert.equal(notSet.tvdeOperatorProfile.licenceExpiresAt, null);
    }

    async function setPending(path: string): Promise<Json[]> {
      const response = await call('GET', path, adminToken);
      assert.equal(response.status, 200, path);
      return response.body.data.items as Json[];
    }
  });

  // block-user and unblock-user send their notification without being awaited. Let those writes
  // land before cleanup deletes the users, so no late insert fails on a deleted user.
  let lastCount = -1;
  for (let stable = 0, polls = 0; stable < 3 && polls < 40; polls += 1) {
    const count = await prisma.notification.count({ where: { userId: { in: userIds } } });
    stable = count === lastCount ? stable + 1 : 0;
    lastCount = count;
    await sleep(50);
  }

  console.log(`\n${passed} tests passed`);
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

const cleanup = async (): Promise<void> => {
  // Memberships and Operators reference users with Restrict, so they go before the users.
  await prisma.operatorMember.deleteMany({ where: { userId: { in: userIds } } });
  await prisma.tvdeOperatorDocument.deleteMany({ where: { operatorId: { in: operatorIds } } });
  await prisma.operatorAuditLog.deleteMany({ where: { tvdeOperatorId: { in: operatorIds } } });
  await prisma.operatorLicenceRenewal.deleteMany({
    where: { tvdeOperatorId: { in: operatorIds } },
  });
  await prisma.tvdeOperator.deleteMany({ where: { id: { in: operatorIds } } });
  const removable = await withoutAuditedUsers(prisma, userIds);
  await prisma.user.deleteMany({ where: { id: { in: removable } } });
};

run()
  .then(async () => {
    await cleanup();
    await prisma.$disconnect();
    redis.disconnect();
    process.exit(0);
  })
  .catch(async (err) => {
    console.error('❌ Test run failed:', err);
    await cleanup().catch(() => undefined);
    await prisma.$disconnect().catch(() => undefined);
    redis.disconnect();
    process.exit(1);
  });
