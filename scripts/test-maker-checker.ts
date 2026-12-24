// Local-only guard first: a throwaway local database, a local Redis (DB 14), and no real e-mail,
// SMS, storage or push. Run it with `npm run test:maker-checker`.
import './helpers/isolated-redis-db';
import './helpers/without-step-up';
import './helpers/local-only-env';

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { RideStatus } from '@prisma/client';
import jwt from 'jsonwebtoken';
import { createApp } from '../src/app';
import prisma from '../src/config/db';
import { redis } from '../src/utils/redis';
import { config } from '../src/config';
import { UserService } from '../src/modules/user/user.service';
import { PermissionService } from '../src/modules/permission/permission.service';
import { approvalExecutor } from '../src/modules/approvals/approval.registry';
import { MakerCheckerService } from '../src/modules/approvals/maker-checker.service';
import { ConfigProvider } from '../src/modules/settings/config.provider';
import { releaseRidesOfIneligibleDrivers } from '../src/modules/ride/ride.suspension.service';
import { StepUpService } from '../src/utils/step-up';
import { createPart13Fixtures } from './helpers/part13-fixtures';
import { grantAdminPermissions } from './helpers/admin-permissions';
import { mkUser, runner, sleep } from './helpers/kyc-fixtures';
import { asAdmin } from './helpers/admin-actor';
import { recordPayment } from './helpers/prepay';

/** M9 - the maker-checker engine and the three actions it gates (ADR-006, ADR-015). */

const { section, test: run, finish } = runner();
const test = async (name: string, body: () => Promise<void>): Promise<void> => {
  const limits = await redis.keys('rl:*');
  if (limits.length > 0) await redis.del(...limits);
  await run(name, body);
};

const GATED_KEY = 'eligibility.vehicle_documents.required';
const PLAIN_KEY = 'customers.address.max_count';
const FLAG = 'rides.in_progress_cancellation.enabled';
const REASON = 'approved by the operations review';

let base = '';

interface Admin {
  id: string;
  token: string;
  sessionId: string;
}

const signIn = async (userId: string): Promise<Admin> => {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
  const session = await prisma.session.create({
    data: {
      userId,
      tokenHash: crypto.randomBytes(24).toString('hex'),
      expiresAt: new Date(Date.now() + 3_600_000),
      // An administrator's session is only accepted once its second factor has been checked.
      mfaVerifiedAt: new Date(),
    },
  });
  const token = jwt.sign(
    {
      sub: userId,
      role: user.role,
      sessionId: session.id,
      jti: crypto.randomUUID(),
      iatMs: Date.now(),
    },
    config.jwt.accessSecret,
    { expiresIn: '1h' },
  );
  return { id: userId, token, sessionId: session.id };
};

const mkSuperAdmin = async (): Promise<Admin> => {
  const user = await mkUser('ADMIN');
  await prisma.user.update({ where: { id: user.id }, data: { role: 'SUPER_ADMIN' } });
  return signIn(user.id);
};

/** An ADMIN holding exactly `codes`; without them, everything an ADMIN may hold. */
const mkAdminWith = async (codes?: string[]): Promise<Admin> => {
  const user = await mkUser('ADMIN');
  await prisma.adminProfile.upsert({
    where: { userId: user.id },
    create: { userId: user.id, department: 'SUPPORT' },
    update: {},
  });
  await grantAdminPermissions(user.id, codes);
  return signIn(user.id);
};

interface Reply {
  status: number;
  code?: string;
  data: Record<string, unknown>;
}

const call = async (
  method: string,
  url: string,
  actor: Admin,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<Reply> => {
  const res = await fetch(`${base}/api/v1${url}`, {
    method,
    headers: {
      authorization: `Bearer ${actor.token}`,
      'content-type': 'application/json',
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (await res.json()) as {
    errorCode?: string;
    code?: string;
    error?: { code?: string };
    data?: unknown;
  };
  return {
    status: res.status,
    code: json.errorCode ?? json.code ?? json.error?.code,
    data: (json.data ?? {}) as Record<string, unknown>,
  };
};

const expect = (reply: Reply, status: number, code?: string, label = ''): void => {
  assert.deepEqual(
    [reply.status, code === undefined ? undefined : reply.code],
    [status, code],
    `${label} ${JSON.stringify(reply)}`,
  );
};

const readApproval = (id: string) =>
  prisma.makerCheckerRequest.findUniqueOrThrow({ where: { id } });

const approve = async (actor: Admin, approvalId: string): Promise<Reply> => {
  const { payloadHash } = await readApproval(approvalId);
  return call('POST', `/admin/approvals/${approvalId}/approve`, actor, {
    expectedPayloadHash: payloadHash,
  });
};

const settingRow = (key: string) => prisma.systemSetting.findUniqueOrThrow({ where: { key } });
const historyOf = (approvalId: string) =>
  prisma.settingChangeHistory.findFirstOrThrow({ where: { makerCheckerRequestId: approvalId } });
const auditsOf = (approvalId: string) =>
  prisma.adminAuditLog.findMany({ where: { makerCheckerRequestId: approvalId } });
const eventNames = async (aggregateId: string): Promise<string[]> =>
  (await prisma.outboxEvent.findMany({ where: { aggregateId } })).map((e) => e.eventName).sort();

const putSetting = async (
  actor: Admin,
  key: string,
  value: unknown,
  headers: Record<string, string> = {},
): Promise<Reply> => {
  const row = await settingRow(key);
  return call(
    'PUT',
    `/admin/settings/${key}`,
    actor,
    { value, expectedVersion: row.version, reason: REASON },
    headers,
  );
};

const approvalIdIn = (reply: Reply): string => {
  const nested = reply.data.approval as { approvalId?: string } | undefined;
  const id = nested?.approvalId ?? (reply.data.approvalId as string | undefined);
  assert.ok(id, `no approvalId in ${JSON.stringify(reply)}`);
  return id;
};

/** A pending change of a governed setting: the cheapest request to drive the state machine with. */
const pendingSetting = async (maker: Admin, key: string = GATED_KEY): Promise<string> => {
  const row = await settingRow(key);
  const reply = await putSetting(maker, key, !row.value);
  expect(reply, 202);
  return approvalIdIn(reply);
};

const withdraw = async (maker: Admin, approvalId: string): Promise<void> => {
  expect(
    await call('POST', `/admin/approvals/${approvalId}/cancel`, maker, { reason: REASON }),
    200,
  );
};

const mkCustomer = async () => {
  const user = await prisma.user.create({
    data: {
      email: `m9-${crypto.randomBytes(6).toString('hex')}@deligo.test`,
      role: 'CUSTOMER',
      status: 'ACTIVE',
      isEmailVerified: true,
      referralCode: `M9${crypto.randomBytes(5).toString('hex')}`.toUpperCase(),
    },
  });
  const profile =
    (await prisma.customerProfile.findUnique({ where: { userId: user.id } })) ??
    (await prisma.customerProfile.create({ data: { userId: user.id } }));
  return profile.id;
};

/** A ride with its own fresh Operator, Driver and Vehicle. */
const mkRide = async (status: RideStatus) => {
  const fixtures = await createPart13Fixtures(prisma);
  const assignment = await prisma.driverVehicleAssignment.findFirstOrThrow({
    where: { driverProfileId: fixtures.driverProfileId, status: 'ACTIVE' },
  });
  const ride = await prisma.ride.create({
    data: {
      rideReference: `RIDE-M9-${crypto.randomBytes(6).toString('hex')}`,
      customerId: await mkCustomer(),
      driverProfileId: fixtures.driverProfileId,
      vehicleId: assignment.vehicleId,
      operatorId: fixtures.operatorId,
      status,
      startedAt: status === 'IN_PROGRESS' ? new Date(Date.now() - 600_000) : null,
      vehicleType: 'Sedan',
      pickupAddress: 'Praça do Comércio',
      pickupLatitude: 38.7075,
      pickupLongitude: -9.1364,
      dropoffAddress: 'Parque das Nações',
      dropoffLatitude: 38.7633,
      dropoffLongitude: -9.095,
      estimatedFare: 12,
    },
  });
  await recordPayment(ride.id);
  return { ...ride, driverUserId: fixtures.driverUserId };
};

const readRide = (id: string) => prisma.ride.findUniqueOrThrow({ where: { id } });

async function main(): Promise<void> {
  const server = createApp().listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const root = await mkSuperAdmin();
  const root2 = await mkSuperAdmin();
  const maker = await mkAdminWith();
  const checker = await mkAdminWith();
  const viewer = await mkAdminWith(['admin:approval:view', 'admin:setting:view']);

  section('Settings through the gate (Global Settings 4.5)');

  await test('an ungoverned setting applies at once, with history and audit', async () => {
    await call('GET', '/admin/settings', maker);
    const before = await settingRow(PLAIN_KEY);
    const reply = await putSetting(maker, PLAIN_KEY, 7);
    expect(reply, 200);
    assert.equal(reply.data.applied, true);
    assert.equal((await settingRow(PLAIN_KEY)).value, 7);
    const history = await prisma.settingChangeHistory.findUniqueOrThrow({
      where: { id: reply.data.changeId as string },
    });
    assert.deepEqual(
      [history.status, history.makerCheckerRequestId, history.newVersion],
      ['APPLIED', null, before.version + 1],
    );
    assert.equal(await ConfigProvider.getNumber('customers.address.max_count'), 7);
  });

  await test('a governed setting only waits; the second administrator applies it', async () => {
    const before = await settingRow(GATED_KEY);
    const current = await ConfigProvider.getBoolean(GATED_KEY);
    const reply = await putSetting(maker, GATED_KEY, !current);
    expect(reply, 202);
    const approvalId = approvalIdIn(reply);

    assert.equal((await settingRow(GATED_KEY)).version, before.version);
    assert.equal(await ConfigProvider.getBoolean(GATED_KEY), current);
    assert.equal((await historyOf(approvalId)).status, 'PENDING_APPROVAL');
    const pending = await readApproval(approvalId);
    assert.deepEqual(
      [pending.status, pending.checkerRule, pending.requestedByUserId],
      ['PENDING', 'admin:setting:approve', maker.id],
    );
    const hours = (pending.expiresAt.getTime() - pending.requestedAt.getTime()) / 3_600_000;
    assert.equal(hours, 72);

    expect(await approve(checker, approvalId), 200);
    assert.equal(await ConfigProvider.getBoolean(GATED_KEY), !current, 'the cache is dropped');
    const applied = await historyOf(approvalId);
    assert.deepEqual(
      [applied.status, applied.requestedByUserId, applied.approvedByUserId, applied.newVersion],
      ['APPLIED', maker.id, checker.id, before.version + 1],
    );
    const done = await readApproval(approvalId);
    assert.deepEqual([done.status, done.decidedByUserId], ['APPROVED', checker.id]);
    assert.ok(done.executedAt);
    assert.deepEqual((await auditsOf(approvalId)).map((a) => a.eventType).sort(), [
      'admin.approval.approved',
      'admin.approval.requested',
    ]);
    assert.deepEqual(await eventNames(approvalId), [
      'admin.approval.decided',
      'admin.approval.requested',
    ]);
    expect(await approve(root, approvalId), 409, 'ADMIN_APPROVAL_NOT_PENDING', 'second decision');
    assert.equal((await settingRow(GATED_KEY)).version, before.version + 1);
  });

  await test('the /settings/changes facades decide the same request', async () => {
    const approvalId = await pendingSetting(maker);
    const change = await historyOf(approvalId);
    const url = `/admin/settings/changes/${change.id}`;
    expect(
      await call('POST', `${url}/approve`, maker, {
        expectedPayloadHash: (await readApproval(approvalId)).payloadHash,
      }),
      403,
      'ADMIN_APPROVAL_SELF_APPROVAL_FORBIDDEN',
    );
    expect(await call('POST', `${url}/reject`, checker, { note: 'not this week' }), 200);
    assert.equal((await readApproval(approvalId)).status, 'REJECTED');
    assert.equal((await historyOf(approvalId)).status, 'REJECTED');

    const second = await pendingSetting(maker);
    expect(
      await call('POST', `/admin/settings/changes/${(await historyOf(second)).id}/cancel`, maker, {
        reason: REASON,
      }),
      200,
    );
    assert.equal((await historyOf(second)).status, 'CANCELLED');
  });

  await test('a stale version, an unknown key and a bad value are refused', async () => {
    const row = await settingRow(PLAIN_KEY);
    expect(
      await call('PUT', `/admin/settings/${PLAIN_KEY}`, maker, {
        value: 8,
        expectedVersion: row.version + 5,
        reason: REASON,
      }),
      409,
      'CONFIG_VERSION_CONFLICT',
    );
    assert.equal((await putSetting(maker, PLAIN_KEY, 'many')).status, 422);
    expect(await putSetting(viewer, PLAIN_KEY, 8), 403, 'RBAC_PERMISSION_DENIED', 'no update code');
  });

  section('Who may decide (Admin 5.3)');

  await test('the maker cannot approve, even as SUPER_ADMIN, and the database agrees', async () => {
    const approvalId = await pendingSetting(root);
    expect(await approve(root, approvalId), 403, 'ADMIN_APPROVAL_SELF_APPROVAL_FORBIDDEN');
    await assert.rejects(
      prisma.makerCheckerRequest.update({
        where: { id: approvalId },
        data: {
          status: 'APPROVED',
          closeReason: 'NONE',
          decidedByUserId: root.id,
          decidedAt: new Date(),
          executedAt: new Date(),
          closedAt: new Date(),
        },
      }),
    );
    assert.equal((await readApproval(approvalId)).status, 'PENDING');
    await withdraw(root, approvalId);
  });

  await test('the database keeps a closed request closed and its content fixed', async () => {
    const approvalId = await pendingSetting(maker);
    await assert.rejects(
      prisma.makerCheckerRequest.update({
        where: { id: approvalId },
        data: { payload: { key: GATED_KEY, previousVersion: 0, value: true } },
      }),
    );
    await assert.rejects(
      prisma.makerCheckerRequest.update({
        where: { id: approvalId },
        data: { requestedByUserId: checker.id },
      }),
    );
    await withdraw(maker, approvalId);
    await assert.rejects(
      prisma.makerCheckerRequest.update({
        where: { id: approvalId },
        data: { status: 'PENDING', closeReason: 'NONE', closedAt: null },
      }),
    );
  });

  await test('an administrator without the checker code cannot decide', async () => {
    const approvalId = await pendingSetting(maker);
    expect(await approve(viewer, approvalId), 403, 'RBAC_PERMISSION_DENIED');
    await assert.rejects(
      MakerCheckerService.approve(
        { userId: viewer.id, sessionId: viewer.sessionId, verifyStepUp: async () => null },
        approvalId,
        { expectedPayloadHash: (await readApproval(approvalId)).payloadHash },
      ),
      { code: 'ADMIN_APPROVAL_NOT_ELIGIBLE' },
    );
    expect(await approve(checker, approvalId), 200);
  });

  await test('a payload hash that is not the reviewed one is refused', async () => {
    const approvalId = await pendingSetting(maker);
    expect(
      await call('POST', `/admin/approvals/${approvalId}/approve`, checker, {
        expectedPayloadHash: 'a'.repeat(64),
      }),
      409,
      'ADMIN_APPROVAL_PAYLOAD_CHANGED',
    );
    assert.equal((await readApproval(approvalId)).status, 'PENDING');
    await withdraw(maker, approvalId);
  });

  await test('step-up, when enforced, is required to decide', async () => {
    const approvalId = await pendingSetting(maker);
    const security = config.security as { adminStepUpEnforced: boolean };
    const enforced = security.adminStepUpEnforced;
    security.adminStepUpEnforced = true;
    try {
      const body = { expectedPayloadHash: (await readApproval(approvalId)).payloadHash };
      const url = `/admin/approvals/${approvalId}/approve`;
      expect(await call('POST', url, checker, body), 403, 'AUTH_STEP_UP_REQUIRED');
      const token = await StepUpService.issue({
        userId: checker.id,
        sessionId: checker.sessionId,
        scope: 'PLATFORM_CONFIG_CHANGE',
      });
      expect(await call('POST', url, checker, body, { 'x-step-up-token': token }), 200);
    } finally {
      security.adminStepUpEnforced = enforced;
    }
    const done = await readApproval(approvalId);
    assert.equal(done.deciderStepUpScope, 'PLATFORM_CONFIG_CHANGE');
    assert.ok(done.deciderStepUpVerifiedAt);
  });

  section('State machine');

  await test('one pending request per subject', async () => {
    const approvalId = await pendingSetting(maker);
    const row = await settingRow(GATED_KEY);
    expect(await putSetting(checker, GATED_KEY, !row.value), 409, 'ADMIN_APPROVAL_ALREADY_PENDING');
    await withdraw(maker, approvalId);
  });

  await test('an idempotency key replays the same request and refuses a different one', async () => {
    const row = await settingRow(GATED_KEY);
    const key = { 'idempotency-key': crypto.randomUUID() };
    const first = await putSetting(maker, GATED_KEY, !row.value, key);
    const again = await putSetting(maker, GATED_KEY, !row.value, key);
    expect(again, 202);
    assert.equal(approvalIdIn(again), approvalIdIn(first));
    assert.equal(again.data.changeId, first.data.changeId);
    expect(await putSetting(maker, GATED_KEY, row.value, key), 409, 'ADMIN_IDEMPOTENCY_CONFLICT');
    await withdraw(maker, approvalIdIn(first));
  });

  await test('two simultaneous approvals: one wins and the change happens once', async () => {
    const before = await settingRow(GATED_KEY);
    const approvalId = await pendingSetting(maker);
    const replies = await Promise.all([approve(checker, approvalId), approve(root, approvalId)]);
    assert.deepEqual(replies.map((r) => r.status).sort(), [200, 409], JSON.stringify(replies));
    assert.equal((await settingRow(GATED_KEY)).version, before.version + 1);
  });

  await test('a subject changed since submission: REJECTED as EXECUTION_STALE', async () => {
    const approvalId = await pendingSetting(maker);
    await prisma.systemSetting.update({
      where: { key: GATED_KEY },
      data: { version: { increment: 1 } },
    });
    expect(await approve(checker, approvalId), 409, 'ADMIN_APPROVAL_STALE');
    const closed = await readApproval(approvalId);
    assert.deepEqual([closed.status, closed.closeReason], ['REJECTED', 'EXECUTION_STALE']);
    assert.equal((await historyOf(approvalId)).status, 'REJECTED');
  });

  await test('an executor that fails leaves the request pending and nothing applied', async () => {
    const before = await settingRow(GATED_KEY);
    const approvalId = await pendingSetting(maker);
    const executor = approvalExecutor('SETTING_CHANGE') as { onApproved: unknown };
    const original = executor.onApproved;
    const logged = console.error;
    console.error = (): void => undefined;
    executor.onApproved = async () => {
      throw new Error('boom');
    };
    try {
      expect(await approve(checker, approvalId), 500, 'ADMIN_APPROVAL_EXECUTION_FAILED');
    } finally {
      executor.onApproved = original;
      console.error = logged;
    }
    assert.equal((await readApproval(approvalId)).status, 'PENDING');
    assert.equal((await settingRow(GATED_KEY)).version, before.version);
    expect(await approve(checker, approvalId), 200);
  });

  await test('expiry: the job closes overdue requests once, and late decisions fail', async () => {
    const approvalId = await pendingSetting(maker);
    const later = new Date(Date.now() + 80 * 3_600_000);
    assert.ok((await MakerCheckerService.expireDue(later)) >= 1);
    assert.equal(await MakerCheckerService.expireDue(later), 0);
    const closed = await readApproval(approvalId);
    assert.deepEqual([closed.status, closed.closeReason], ['EXPIRED', 'TIMEOUT']);
    assert.equal((await historyOf(approvalId)).status, 'EXPIRED');
    expect(await approve(checker, approvalId), 409, 'ADMIN_APPROVAL_EXPIRED');
  });

  await test('cancel: the maker or a holder of cancel-any, nobody else', async () => {
    const approvalId = await pendingSetting(maker);
    const url = `/admin/approvals/${approvalId}/cancel`;
    expect(
      await call('POST', url, checker, { reason: REASON }),
      403,
      'ADMIN_APPROVAL_CANCEL_FORBIDDEN',
    );
    expect(await call('POST', url, root, { reason: REASON }), 200);
    assert.equal((await readApproval(approvalId)).closeReason, 'ADMIN_CANCELLED');
    const repeated = await call('POST', url, maker, { reason: REASON });
    assert.deepEqual([repeated.status, repeated.data.status], [200, 'CANCELLED']);
  });

  await test('suspending the maker cancels what they asked for', async () => {
    const leaver = await mkAdminWith();
    const approvalId = await pendingSetting(leaver);
    await UserService.updateUserStatus(asAdmin(root.id), leaver.id, {
      status: 'SUSPENDED',
      reason: 'Test status change',
    });
    const closed = await readApproval(approvalId);
    assert.deepEqual([closed.status, closed.closeReason], ['CANCELLED', 'MAKER_DEACTIVATED']);
  });

  section('Reading requests');

  await test('lists: awaiting me excludes my own; a stranger sees nothing', async () => {
    const approvalId = await pendingSetting(maker);
    const ids = async (actor: Admin, query = ''): Promise<string[]> => {
      const reply = await call('GET', `/admin/approvals?limit=100${query}`, actor);
      expect(reply, 200);
      return (reply.data as unknown as { approvalId: string }[]).map((r) => r.approvalId);
    };
    assert.ok((await ids(checker)).includes(approvalId));
    assert.ok(!(await ids(maker)).includes(approvalId));
    assert.ok((await ids(maker, '&scope=mine')).includes(approvalId));
    assert.ok((await ids(root, '&scope=all')).includes(approvalId));
    expect(
      await call('GET', `/admin/approvals/${approvalId}`, viewer),
      404,
      'ADMIN_APPROVAL_NOT_FOUND',
    );
    const detail = await call('GET', `/admin/approvals/${approvalId}`, checker);
    assert.match(String(detail.data.payloadHash), /^[0-9a-f]{64}$/);
    const policies = await call('GET', '/admin/approvals/policies', checker);
    const actionTypes = (policies.data as unknown as { actionType: string }[]).map(
      (policy) => policy.actionType,
    );
    assert.equal(actionTypes.length, 15);
    assert.ok(actionTypes.includes('REFUND_APPROVAL'));
    assert.ok(actionTypes.includes('WALLET_MANUAL_ADJUSTMENT'));
    for (const actionType of [
      'FINANCIAL_HOLD_RELEASE',
      'EARNING_MANUAL_ADJUSTMENT',
      'PAYOUT_APPROVAL',
      'PAYOUT_OVERRIDE',
      'OPERATOR_AGREEMENT_APPROVAL',
      'SETTLEMENT_APPROVAL',
      'OPERATOR_FINANCIAL_ADJUSTMENT',
    ]) {
      assert.ok(actionTypes.includes(actionType), actionType);
    }
    await withdraw(maker, approvalId);
  });

  section('Tier 3 permission grants (Admin 4.5 G5)');

  const putPermissions = (actor: Admin, userId: string, permissionCodes: string[]) =>
    call('PUT', `/users/${userId}/permissions`, actor, { permissionCodes, reason: REASON });
  const holds = (userId: string, code: string) =>
    PermissionService.hasAdminPermission(userId, code);

  await test('a second SUPER_ADMIN approves; nothing is enforced before that', async () => {
    const target = await mkAdminWith(['admin:user:view']);
    const reply = await putPermissions(root, target.id, [
      'admin:user:view',
      'admin:refund:approve',
    ]);
    expect(reply, 202);
    const approvalId = approvalIdIn(reply);
    assert.equal(await holds(target.id, 'admin:refund:approve'), false);
    expect(await approve(root, approvalId), 403, 'ADMIN_APPROVAL_SELF_APPROVAL_FORBIDDEN');
    expect(await approve(checker, approvalId), 403, 'RBAC_PERMISSION_DENIED');
    expect(await approve(root2, approvalId), 200);
    assert.equal(await holds(target.id, 'admin:refund:approve'), true);
    const audit = await prisma.adminAuditLog.findFirstOrThrow({
      where: { makerCheckerRequestId: approvalId, eventType: { startsWith: 'admin.permission' } },
    });
    assert.equal(audit.actorUserId, root.id, 'the change is the maker’s');
  });

  await test('adding no Tier 3 code needs no approval', async () => {
    const target = await mkAdminWith(['admin:user:view']);
    expect(await putPermissions(root, target.id, ['admin:user:view', 'admin:customer:view']), 200);
    expect(await putPermissions(root, target.id, []), 200);
  });

  await test('the permission set changed meanwhile: the request is stale', async () => {
    const target = await mkAdminWith(['admin:user:view']);
    const reply = await putPermissions(root, target.id, ['admin:refund:approve']);
    const approvalId = approvalIdIn(reply);
    expect(await putPermissions(root, target.id, ['admin:dashboard:view']), 200);
    expect(await approve(root2, approvalId), 409, 'ADMIN_APPROVAL_STALE');
    assert.equal(await holds(target.id, 'admin:refund:approve'), false);
  });

  await test('the subject of a request cannot decide it, even called directly', async () => {
    const target = await mkAdminWith(['admin:user:view']);
    const approvalId = approvalIdIn(
      await putPermissions(root, target.id, ['admin:refund:approve']),
    );
    await assert.rejects(
      MakerCheckerService.approve(
        { userId: target.id, sessionId: target.sessionId, verifyStepUp: async () => null },
        approvalId,
        { expectedPayloadHash: (await readApproval(approvalId)).payloadHash },
      ),
      { code: 'ADMIN_APPROVAL_SUBJECT_SELF_FORBIDDEN' },
    );
    await assert.rejects(
      prisma.makerCheckerRequest.update({
        where: { id: approvalId },
        data: {
          status: 'APPROVED',
          closeReason: 'NONE',
          decidedByUserId: target.id,
          decidedAt: new Date(),
          executedAt: new Date(),
          closedAt: new Date(),
        },
      }),
      'the database refuses it too',
    );
    await withdraw(root, approvalId);
  });

  await test('with no second SUPER_ADMIN the request is refused, not waved through', async () => {
    const target = await mkAdminWith(['admin:user:view']);
    const others = await prisma.user.findMany({
      where: { role: 'SUPER_ADMIN', status: 'ACTIVE', id: { not: root.id } },
      select: { id: true },
    });
    const where = { id: { in: others.map((u) => u.id) } };
    await prisma.user.updateMany({ where, data: { status: 'SUSPENDED' } });
    try {
      expect(
        await putPermissions(root, target.id, ['admin:refund:approve']),
        409,
        'ADMIN_APPROVER_UNAVAILABLE',
      );
    } finally {
      await prisma.user.updateMany({ where, data: { status: 'ACTIVE' } });
    }
    assert.equal(await prisma.makerCheckerRequest.count({ where: { subjectId: target.id } }), 0);
  });

  section('Exceptional termination of a ride in progress (ADR-015)');

  const terminate = (actor: Admin, rideId: string, body: Record<string, unknown>) =>
    call('POST', `/admin/rides/${rideId}/terminate`, actor, body);
  const asCancel = { outcome: 'CANCELLED', reason: 'vehicle involved in a collision' };
  const asComplete = {
    outcome: 'COMPLETED',
    reason: 'the driver app failed at the destination',
    finalDistanceKm: 7.5,
    finalDurationMinutes: 18,
  };

  await test('it is off by default, and the old cancel route refuses a ride in progress', async () => {
    const ride = await mkRide('IN_PROGRESS');
    expect(await terminate(maker, ride.id, asCancel), 409, 'RIDE_EXCEPTIONAL_TERMINATION_DISABLED');
    const direct = await call('POST', `/admin/rides/${ride.id}/cancel`, root, {
      reason: 'just end it',
    });
    expect(direct, 403, 'RIDE_CANCELLATION_NOT_ALLOWED');
    assert.equal((await readRide(ride.id)).status, 'IN_PROGRESS');
  });

  await test('the flag itself is switched on through the gate', async () => {
    const reply = await putSetting(maker, FLAG, true);
    expect(reply, 202);
    assert.equal(await ConfigProvider.getBoolean(FLAG), false);
    expect(await approve(checker, approvalIdIn(reply)), 200);
    assert.equal(await ConfigProvider.getBoolean(FLAG), true);
  });

  await test('cancel: requested by one, carried out when another approves', async () => {
    const ride = await mkRide('IN_PROGRESS');
    const reply = await terminate(maker, ride.id, asCancel);
    expect(reply, 202);
    const approvalId = approvalIdIn(reply);
    assert.equal((await readRide(ride.id)).status, 'IN_PROGRESS');
    expect(await approve(maker, approvalId), 403, 'ADMIN_APPROVAL_SELF_APPROVAL_FORBIDDEN');
    expect(await approve(checker, approvalId), 200);

    assert.equal((await readRide(ride.id)).status, 'CANCELLED');
    const event = await prisma.outboxEvent.findFirstOrThrow({
      where: { aggregateId: ride.id, eventName: 'ride.cancelled' },
    });
    assert.equal((event.payload as Record<string, unknown>).terminationType, 'EXCEPTIONAL');
    const history = await prisma.rideStatusHistory.findFirstOrThrow({
      where: { rideId: ride.id, newStatus: 'CANCELLED' },
    });
    assert.ok(JSON.stringify(history.metadata).includes(approvalId));
  });

  await test('complete: the standard fare is charged and the ride ends COMPLETED', async () => {
    const ride = await mkRide('IN_PROGRESS');
    const reply = await terminate(maker, ride.id, asComplete);
    expect(reply, 202);
    expect(await approve(checker, approvalIdIn(reply)), 200);
    const done = await readRide(ride.id);
    assert.equal(done.status, 'COMPLETED');
    assert.ok(Number(done.finalFare) > 0);
    const event = await prisma.outboxEvent.findFirstOrThrow({
      where: { aggregateId: ride.id, eventName: 'ride.completed' },
    });
    assert.equal((event.payload as Record<string, unknown>).terminationType, 'EXCEPTIONAL');
  });

  await test('only a ride in progress, and only one that has not moved since', async () => {
    const early = await mkRide('ACCEPTED');
    assert.equal((await terminate(maker, early.id, asCancel)).status, 409);

    const ride = await mkRide('IN_PROGRESS');
    const approvalId = approvalIdIn(await terminate(maker, ride.id, asCancel));
    await prisma.ride.update({ where: { id: ride.id }, data: { version: { increment: 1 } } });
    expect(await approve(checker, approvalId), 409, 'ADMIN_APPROVAL_STALE');
    assert.equal((await readRide(ride.id)).status, 'IN_PROGRESS');
  });

  await test('suspending the Driver neither ends the ride nor asks for it', async () => {
    const ride = await mkRide('IN_PROGRESS');
    await UserService.updateUserStatus(asAdmin(root.id), ride.driverUserId, {
      status: 'SUSPENDED',
      reason: 'Test status change',
    });
    const profile = await prisma.driverProfile.findUniqueOrThrow({
      where: { userId: ride.driverUserId },
    });
    await releaseRidesOfIneligibleDrivers([profile.id]);
    assert.equal((await readRide(ride.id)).status, 'IN_PROGRESS');
    assert.equal(await prisma.makerCheckerRequest.count({ where: { subjectId: ride.id } }), 0);
  });

  // Eligibility is re-evaluated off the request; let it finish before the pool closes.
  await sleep(1000);
  server.close();
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    const code = finish();
    await prisma.$disconnect();
    redis.disconnect();
    process.exit(process.exitCode || code);
  });
