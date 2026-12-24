import './helpers/local-only-env';
import './helpers/without-step-up';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import prisma from '../src/config/db';
import {
  ADMIN_PERMISSION_CATALOGUE,
  type AdminPermissionDefinition,
} from '../src/modules/admin/admin-permission-catalogue';
import {
  AdminPermissionRegistryError,
  declareAdminPermissionUsage,
  getEffectivePermissionRisk,
  resetDeclaredAdminPermissionUsage,
  syncAdminPermissions,
  validateAdminPermissionRegistry,
  validateCatalogue,
} from '../src/modules/admin/admin-permission.registry';
import {
  AdminAuditService,
  AUDIT_SUMMARY_MAX_BYTES,
  computeAdminAuditEntryHash,
  validateAuditReason,
} from '../src/modules/admin/admin-audit.service';
import {
  ADMIN_ACCOUNT_RESOURCE,
  ADMIN_PERMISSION_SET_RESOURCE,
  projectAuditSummary,
  registerAuditProjection,
} from '../src/modules/admin/admin-audit.projection';
import { AdminProfileProvisioner } from '../src/modules/admin/admin-profile.provisioner';
import { translateAdminInvariantError } from '../src/modules/admin/admin-invariants';
import { PermissionService } from '../src/modules/permission/permission.service';
import { requireAdminPermission } from '../src/middlewares/adminPermission';
import redis from '../src/utils/redis-client';

/**
 * M2 - Admin P0 primitives. Needs a throwaway local database with every migration applied.
 * Covers:
 *   1. The permission catalogue and its startup validation (unregistered `admin:*` codes fail startup).
 *   2. PermissionService / UserPermission (replace semantics, grant rules, DB guards).
 *   3. AdminAuditService: immutable AdminAuditLog rows for Tier 2/3 actions; DB triggers block
 *      UPDATE / DELETE / TRUNCATE; redaction, hashing, idempotency, denials.
 *   4. AdminProfileProvisioner and the AdminProfile guards.
 *   5. The last active SUPER_ADMIN cannot be suspended, deactivated, demoted, deleted or have the
 *      role revoked, also under concurrency.
 *   6. The requireAdminPermission guard.
 *
 * Audit rows are append-only and reference their users, so the users this script creates cannot be
 * deleted afterwards. That is intended: it is why this only runs against a throwaway database. The
 * fixtures are made inactive at the end so they never count as an active SUPER_ADMIN.
 */

const RUN = crypto.randomBytes(3).toString('hex');
let emailCounter = 0;
let codeCounter = 0;
const fixtureIds: string[] = [];

type Role = 'ADMIN' | 'SUPER_ADMIN' | 'CUSTOMER' | 'DRIVER';

const mkUser = async (role: Role, status: 'ACTIVE' | 'SUSPENDED' = 'ACTIVE') => {
  const user = await prisma.user.create({
    data: {
      email: `adm.${RUN}.${++emailCounter}@deligo.test`,
      role,
      status,
      isEmailVerified: true,
      referralCode: `AD${RUN.toUpperCase()}${(++codeCounter).toString(36).toUpperCase().padStart(3, '0')}`,
    },
  });
  fixtureIds.push(user.id);
  return user;
};

const mkAdmin = async (role: 'ADMIN' | 'SUPER_ADMIN' = 'ADMIN') => {
  const user = await mkUser(role);
  const profile = await prisma.$transaction((tx) =>
    AdminProfileProvisioner.ensure(tx, { userId: user.id, role, displayName: `Fixture ${RUN}` }),
  );
  return { user, profileId: profile.id };
};

const errText = (err: unknown): string => {
  const parts: string[] = [];
  let current: unknown = err;
  for (let i = 0; i < 4 && current instanceof Error; i += 1) {
    parts.push(current.message);
    current = (current as Error & { cause?: unknown }).cause;
  }
  return parts.join(' | ');
};

const rejects = async (promise: Promise<unknown>, pattern: RegExp): Promise<void> =>
  assert.rejects(promise, (err: unknown) => pattern.test(errText(err)));

const rejectsWithCode = async (promise: Promise<unknown>, code: string): Promise<void> =>
  assert.rejects(promise, (err: unknown) => (err as { code?: string }).code === code);

const failures: string[] = [];
let passed = 0;
const section = (title: string): void => {
  process.stdout.write(`\n── ${title}\n`);
};
const test = async (name: string, body: () => Promise<void>): Promise<void> => {
  try {
    await body();
    passed += 1;
    process.stdout.write(`✅ ${name}\n`);
  } catch (err) {
    failures.push(name);
    const reason = errText(err).split('\n').filter(Boolean).slice(0, 3).join(' | ');
    process.stdout.write(`❌ ${name}\n   ${reason}\n`);
  }
};

class Rollback extends Error {}

/** Runs `body` in a transaction that is always rolled back. */
const inRolledBackTx = async <T>(
  body: (tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0]) => Promise<T>,
): Promise<T> => {
  let result: T | undefined;
  try {
    await prisma.$transaction(async (tx) => {
      result = await body(tx);
      throw new Rollback();
    });
  } catch (err) {
    if (!(err instanceof Rollback)) throw err;
  }
  return result as T;
};

const REPO_ROOT = path.resolve(__dirname, '..');
const runChild = (code: string) =>
  spawnSync(process.execPath, ['-r', 'ts-node/register/transpile-only', '-e', code], {
    cwd: REPO_ROOT,
    env: process.env,
    encoding: 'utf8',
    timeout: 180_000,
  });

const auditRows = (where: Record<string, unknown>) =>
  prisma.adminAuditLog.findMany({ where, orderBy: { seq: 'asc' } });

// --------------------------------------------------------------------------------------------

async function catalogueTests(): Promise<void> {
  section('Permission catalogue and startup validation');

  await test('the catalogue is well formed and matches the specification tables', async () => {
    assert.deepEqual(validateCatalogue(), []);
    assert.equal(ADMIN_PERMISSION_CATALOGUE.length, 149);
    const tiers = ADMIN_PERMISSION_CATALOGUE.reduce<Record<string, number>>((acc, d) => {
      acc[d.tier] = (acc[d.tier] ?? 0) + 1;
      return acc;
    }, {});
    assert.deepEqual(tiers, { T1: 73, T2: 46, T3: 30 });
    assert.equal(ADMIN_PERMISSION_CATALOGUE.filter((d) => d.superAdminOnly).length, 11);
  });

  await test('selected codes carry the specified tier, SA mark, step-up and approval type', async () => {
    const find = (code: string) =>
      ADMIN_PERMISSION_CATALOGUE.find((d) => d.code === code) as AdminPermissionDefinition;
    const manage = find('admin:permission:manage');
    assert.equal(manage.tier, 'T3');
    assert.equal(manage.superAdminOnly, true);
    assert.deepEqual(manage.stepUp, ['ADMIN_PERMISSION_CHANGE']);
    assert.deepEqual(manage.makerChecker, ['ADMIN_PERMISSION_CHANGE_HIGH_PRIVILEGE']);
    const suspend = find('admin:driver:suspend');
    assert.equal(suspend.tier, 'T2');
    assert.deepEqual(suspend.stepUp, ['ACCOUNT_SECURITY_CHANGE']);
    const status = find('admin:account:manage-status');
    assert.deepEqual(status.stepUp.slice().sort(), [
      'ADMIN_PERMISSION_CHANGE',
      'PRIVILEGED_ACCOUNT_DEACTIVATION',
    ]);
    const pii = find('admin:user:view-pii');
    assert.equal(pii.dataAccessLog, true);
    assert.deepEqual(pii.stepUp, ['SENSITIVE_DATA_ACCESS']);
    const refund = find('admin:refund:approve');
    assert.deepEqual(refund.makerChecker, ['REFUND_APPROVAL']);
    assert.equal(find('admin:user:view').tier, 'T1');
  });

  await test('syncing the catalogue creates one Permission row per code, idempotently', async () => {
    const first = await syncAdminPermissions(prisma);
    assert.equal(first.total, 149);
    const second = await syncAdminPermissions(prisma);
    assert.equal(second.created, 0);
    assert.equal(second.updated, 0);
    const rows = await prisma.permission.findMany({ where: { domain: 'admin' } });
    for (const definition of ADMIN_PERMISSION_CATALOGUE) {
      const row = rows.find((r) => r.code === definition.code);
      assert.ok(row, `${definition.code} registered`);
      assert.equal(row.scopeType, 'PLATFORM');
      assert.equal(row.isSensitive, definition.tier !== 'T1');
      assert.equal(row.description, definition.purpose);
      assert.equal(row.code, `${row.domain}:${row.resource}:${row.action}`);
    }
  });

  await test('a route naming an unregistered admin code fails when it is declared', async () => {
    assert.throws(
      () => declareAdminPermissionUsage('admin:nothing:here', 'GET /x'),
      AdminPermissionRegistryError,
    );
    assert.throws(
      () => requireAdminPermission('admin:typo:view'),
      /not in the admin permission catalogue/,
    );
    assert.doesNotThrow(() => requireAdminPermission('admin:user:view'));
    resetDeclaredAdminPermissionUsage();
  });

  await test('the process stops at startup when a route names an unregistered code', async () => {
    const child = runChild(
      "require('./src/middlewares/adminPermission').requireAdminPermission('admin:unregistered:thing'); console.log('STARTED');",
    );
    assert.notEqual(child.status, 0, 'child must exit non-zero');
    assert.ok(!child.stdout.includes('STARTED'));
    assert.match(`${child.stderr}`, /not in the admin permission catalogue/);
  });

  await test('an unclassified code in the database is treated as Tier 3 and SA, and is not grantable', async () => {
    const risk = getEffectivePermissionRisk('admin:legacy:thing');
    assert.equal(risk.tier, 'T3');
    assert.equal(risk.superAdminOnly, true);
    assert.equal(risk.unclassified, true);

    const actor = await mkAdmin('SUPER_ADMIN');
    const target = await mkAdmin('ADMIN');
    await rejectsWithCode(
      PermissionService.setAdminPermissions({
        userId: target.user.id,
        permissionCodes: ['admin:legacy:thing'],
        actorUserId: actor.user.id,
        reason: 'attempt to grant an unclassified code',
      }),
      'ADMIN_PERMISSION_UNCLASSIFIED',
    );
  });

  await test('startup: strict mode fails on an unclassified database code, development warns', async () => {
    await prisma.permission.create({
      data: {
        code: 'admin:legacy:thing',
        domain: 'admin',
        resource: 'legacy',
        action: 'thing',
        scopeType: 'PLATFORM',
        description: 'left over from an older release',
      },
    });
    try {
      await assert.rejects(
        validateAdminPermissionRegistry(prisma, { strict: true }),
        (err: unknown) =>
          err instanceof AdminPermissionRegistryError && /admin:legacy:thing/.test(err.message),
      );
      const warnings: string[] = [];
      const report = await validateAdminPermissionRegistry(prisma, {
        strict: false,
        warn: (m) => warnings.push(m),
      });
      assert.deepEqual(report.unclassified, ['admin:legacy:thing']);
      assert.equal(warnings.length, 1);

      const child = runChild(
        "const p=require('./src/config/db').default; require('./src/modules/admin/admin-access-control.startup').initializeAdminAccessControl(p,{strict:true}).then(()=>{console.log('STARTED');process.exit(0)})",
      );
      assert.equal(child.status, 1, `startup must exit 1, got ${child.status}\n${child.stderr}`);
      assert.ok(!child.stdout.includes('STARTED'));
      assert.match(`${child.stderr}`, /Unclassified admin permission/);
    } finally {
      await prisma.permission.delete({ where: { code: 'admin:legacy:thing' } });
    }
  });

  await test('startup succeeds on a clean registry and reports the catalogue size', async () => {
    const report = await validateAdminPermissionRegistry(prisma, { strict: true });
    assert.equal(report.sync.total, 149);
    assert.deepEqual(report.unclassified, []);
  });

  await test('the database refuses malformed or wildcard permission codes', async () => {
    for (const code of ['admin:*:view', 'admin:user', 'Admin:user:view', 'admin:user:view:extra']) {
      await rejects(
        prisma.permission.create({
          data: {
            code,
            domain: 'admin',
            resource: 'x',
            action: 'y',
            scopeType: 'PLATFORM',
            description: 'x',
          },
        }),
        /permissions_code_(format|parts)_chk|violates check constraint/,
      );
    }
    await rejects(
      prisma.permission.create({
        data: {
          code: 'admin:fleet:view',
          domain: 'admin',
          resource: 'fleet',
          action: 'view',
          scopeType: 'OPERATOR',
          description: 'x',
        },
      }),
      /permissions_domain_scope_chk|violates check constraint/,
    );
  });
}

// --------------------------------------------------------------------------------------------

async function permissionServiceTests(): Promise<void> {
  section('PermissionService and UserPermission');

  const sa = await mkAdmin('SUPER_ADMIN');
  const admin = await mkAdmin('ADMIN');
  const reason = 'quarterly access review for the support team';
  const set = (codes: string[], extra: Record<string, unknown> = {}) =>
    PermissionService.setAdminPermissions({
      userId: admin.user.id,
      permissionCodes: codes,
      actorUserId: sa.user.id,
      reason,
      ...extra,
    });

  await test('replace semantics: grant, revoke and re-grant keep one row per code', async () => {
    const first = await set(['admin:user:view', 'admin:customer:view', 'admin:dashboard:view']);
    assert.equal(first.changed, true);
    assert.deepEqual(first.granted, [
      'admin:customer:view',
      'admin:dashboard:view',
      'admin:user:view',
    ]);
    assert.ok(await PermissionService.hasAdminPermission(admin.user.id, 'admin:user:view'));

    const second = await set(['admin:user:view']);
    assert.deepEqual(second.revoked, ['admin:customer:view', 'admin:dashboard:view']);
    assert.equal(
      await PermissionService.hasAdminPermission(admin.user.id, 'admin:customer:view'),
      false,
    );

    const revokedRow = await prisma.userPermission.findFirstOrThrow({
      where: { userId: admin.user.id, permission: { code: 'admin:customer:view' } },
    });
    assert.ok(revokedRow.revokedAt, 'revoked rows are kept');
    assert.equal(revokedRow.revokedByUserId, sa.user.id);

    const third = await set(['admin:user:view', 'admin:customer:view']);
    assert.deepEqual(third.granted, ['admin:customer:view']);
    const regranted = await prisma.userPermission.findFirstOrThrow({
      where: { userId: admin.user.id, permission: { code: 'admin:customer:view' } },
    });
    assert.equal(regranted.id, revokedRow.id, 're-grant reuses the row');
    assert.equal(regranted.revokedAt, null);
    assert.equal(await prisma.userPermission.count({ where: { userId: admin.user.id } }), 3);
  });

  await test('an unchanged set writes nothing and records nothing', async () => {
    const before = await prisma.adminAuditLog.count({ where: { targetUserId: admin.user.id } });
    const result = await set(['admin:customer:view', 'admin:user:view']);
    assert.equal(result.changed, false);
    assert.equal(result.auditEntryId, null);
    assert.equal(
      await prisma.adminAuditLog.count({ where: { targetUserId: admin.user.id } }),
      before,
    );
  });

  await test('every change writes an AdminAuditLog entry with the permission set before and after', async () => {
    const rows = await auditRows({
      targetUserId: admin.user.id,
      eventType: 'admin.permissions.updated',
    });
    assert.ok(rows.length >= 3);
    const last = rows[rows.length - 1];
    assert.equal(last.module, 'admin');
    assert.equal(last.actorUserId, sa.user.id);
    assert.equal(last.actorType, 'SUPER_ADMIN');
    assert.equal(last.actorAdminProfileId, sa.profileId);
    assert.equal(last.permissionCode, 'admin:permission:manage');
    assert.equal(last.reason, reason);
    assert.equal(last.resourceType, ADMIN_PERMISSION_SET_RESOURCE);
    assert.deepEqual(last.changedFields, ['permissionCodes']);
    assert.deepEqual((last.afterSummary as { permissionCodes: string[] }).permissionCodes, [
      'admin:customer:view',
      'admin:user:view',
    ]);
    assert.deepEqual((last.beforeSummary as { permissionCodes: string[] }).permissionCodes, [
      'admin:user:view',
    ]);
    assert.equal(last.severity, 'HIGH', 'admin:permission:manage is Tier 3');
  });

  await test('the grant rules are enforced', async () => {
    await rejectsWithCode(set(['admin:account:update']), 'RBAC_PERMISSION_NOT_GRANTABLE'); // SA-only (G2)
    await mkAdmin('SUPER_ADMIN'); // somebody must be able to approve
    const waiting = await set(['admin:user:view', 'admin:refund:approve']); // T3 (G5)
    assert.equal(waiting.changed, false);
    assert.ok(waiting.pendingApproval, 'a Tier 3 code waits for a second SUPER_ADMIN');
    assert.equal(
      await PermissionService.hasAdminPermission(admin.user.id, 'admin:refund:approve'),
      false,
    );
    await rejectsWithCode(set(['admin:*:view']), 'RBAC_PERMISSION_INVALID'); // no wildcard (G8)
    await rejectsWithCode(set(['admin:user:nonexistent']), 'ADMIN_PERMISSION_UNCLASSIFIED');
    await prisma.permission.update({
      where: { code: 'admin:dashboard:view' },
      data: { isActive: false },
    });
    try {
      await rejectsWithCode(set(['admin:dashboard:view']), 'RBAC_PERMISSION_UNKNOWN');
    } finally {
      await prisma.permission.update({
        where: { code: 'admin:dashboard:view' },
        data: { isActive: true },
      });
    }
    await rejectsWithCode(
      PermissionService.setAdminPermissions({
        userId: sa.user.id,
        permissionCodes: [],
        actorUserId: sa.user.id,
        reason,
      }),
      'RBAC_SELF_GRANT_FORBIDDEN',
    ); // G3
    await rejectsWithCode(
      PermissionService.setAdminPermissions({
        userId: sa.user.id,
        permissionCodes: ['admin:user:view'],
        actorUserId: admin.user.id,
        reason,
      }),
      'RBAC_PERMISSION_DENIED',
    ); // an ADMIN cannot change permissions
    const second = await mkAdmin('SUPER_ADMIN');
    await rejectsWithCode(
      PermissionService.setAdminPermissions({
        userId: second.user.id,
        permissionCodes: ['admin:user:view'],
        actorUserId: sa.user.id,
        reason,
      }),
      'RBAC_PERMISSION_NOT_GRANTABLE',
    ); // G4: SUPER_ADMIN authority is implicit
    const customer = await mkUser('CUSTOMER');
    await rejectsWithCode(
      PermissionService.setAdminPermissions({
        userId: customer.id,
        permissionCodes: ['admin:user:view'],
        actorUserId: sa.user.id,
        reason,
      }),
      'RBAC_PERMISSION_NOT_GRANTABLE',
    );
  });

  await test('a reason is required, and must not carry personal data', async () => {
    await rejectsWithCode(set(['admin:user:view'], { reason: '' }), 'ADMIN_REASON_INVALID');
    await rejectsWithCode(set(['admin:user:view'], { reason: 'ab' }), 'ADMIN_REASON_INVALID');
    await rejectsWithCode(
      set(['admin:user:view'], { reason: 'x'.repeat(501) }),
      'ADMIN_REASON_INVALID',
    );
    await rejectsWithCode(
      set(['admin:user:view'], { reason: 'asked by maria@example.com' }),
      'ADMIN_REASON_INVALID',
    );
    await rejectsWithCode(
      set(['admin:user:view'], { reason: 'call her on +351 912 345 678' }),
      'ADMIN_REASON_INVALID',
    );
    await rejectsWithCode(
      set(['admin:user:view'], { reason: 'refund to PT50 0002 0123 1234 5678 9015 4' }),
      'ADMIN_REASON_INVALID',
    );
    assert.equal(validateAuditReason('ticket 4411 escalated by the support lead'), null);
    assert.equal(
      validateAuditReason('approval 3f2a9c1e-77d4-4b1f-9a55-0d3c1f6a8b21 reviewed'),
      null,
    );
  });

  await test('optimistic locking on AdminProfile.version returns a conflict', async () => {
    const profile = await prisma.adminProfile.findUniqueOrThrow({
      where: { userId: admin.user.id },
    });
    await rejectsWithCode(
      set(['admin:user:view', 'admin:dashboard:view'], { expectedVersion: profile.version + 5 }),
      'ADMIN_ACCOUNT_VERSION_CONFLICT',
    );
    assert.equal(
      await PermissionService.hasAdminPermission(admin.user.id, 'admin:dashboard:view'),
      false,
    );
    await set(['admin:user:view', 'admin:dashboard:view'], { expectedVersion: profile.version });
    const after = await prisma.adminProfile.findUniqueOrThrow({ where: { userId: admin.user.id } });
    assert.equal(after.version, profile.version + 1);
  });

  await test('the change and its audit entry are atomic: a failed audit write changes nothing', async () => {
    const target = await mkAdmin('ADMIN');
    await prisma.$executeRawUnsafe(
      `ALTER TABLE "admin_audit_logs" ADD CONSTRAINT "m2_test_block_writes" CHECK (false) NOT VALID`,
    );
    try {
      await rejectsWithCode(
        PermissionService.setAdminPermissions({
          userId: target.user.id,
          permissionCodes: ['admin:user:view'],
          actorUserId: sa.user.id,
          reason,
        }),
        'ADMIN_AUDIT_WRITE_FAILED',
      );
    } finally {
      await prisma.$executeRawUnsafe(
        `ALTER TABLE "admin_audit_logs" DROP CONSTRAINT "m2_test_block_writes"`,
      );
    }
    assert.equal(await prisma.userPermission.count({ where: { userId: target.user.id } }), 0);
    assert.equal(await prisma.adminAuditLog.count({ where: { targetUserId: target.user.id } }), 0);
  });

  await test('the database refuses a live platform grant to anyone but an ADMIN, and malformed scopes', async () => {
    const permission = await prisma.permission.findUniqueOrThrow({
      where: { code: 'admin:user:view' },
    });
    const base = {
      permissionId: permission.id,
      scopeType: 'PLATFORM' as const,
      scopeKey: 'PLATFORM',
      grantedByUserId: sa.user.id,
    };
    const driver = await mkUser('DRIVER');
    const second = await mkAdmin('SUPER_ADMIN');
    await rejects(
      prisma.userPermission.create({ data: { ...base, userId: driver.id } }),
      /RBAC_PERMISSION_NOT_GRANTABLE/,
    );
    await rejects(
      prisma.userPermission.create({ data: { ...base, userId: second.user.id } }),
      /RBAC_PERMISSION_NOT_GRANTABLE/,
    );
    // a revoked row is history and is not checked
    await prisma.userPermission.create({
      data: { ...base, userId: driver.id, revokedAt: new Date(), revokedByUserId: sa.user.id },
    });
    await rejects(
      prisma.userPermission.create({
        data: { ...base, userId: admin.user.id, scopeType: 'OPERATOR', scopeKey: 'x' },
      }),
      /user_permissions_scope_chk|violates check constraint/,
    );
    await rejects(
      prisma.userPermission.create({ data: { ...base, userId: admin.user.id, scopeKey: 'other' } }),
      /user_permissions_scope_chk|violates check constraint/,
    );
    await rejects(
      prisma.userPermission.create({
        data: { ...base, userId: admin.user.id, revokedByUserId: sa.user.id },
      }),
      /user_permissions_revocation_chk|violates check constraint|Unique constraint/,
    );
  });

  await test('the unique key (userId, permissionId, scopeKey) holds', async () => {
    const permission = await prisma.permission.findUniqueOrThrow({
      where: { code: 'admin:user:view' },
    });
    await rejects(
      prisma.userPermission.create({
        data: {
          userId: admin.user.id,
          permissionId: permission.id,
          scopeType: 'PLATFORM',
          scopeKey: 'PLATFORM',
          grantedByUserId: sa.user.id,
        },
      }),
      /Unique constraint|unique/i,
    );
  });
}

// --------------------------------------------------------------------------------------------

async function auditTests(): Promise<void> {
  section('AdminAuditLog and AdminAuditService');

  const sa = await mkAdmin('SUPER_ADMIN');
  const admin = await mkAdmin('ADMIN');
  const subject = await mkUser('DRIVER');

  const entryFor = (over: Record<string, unknown> = {}) => ({
    actor: { type: 'ADMIN' as const, userId: admin.user.id, sessionId: 'session-1' },
    module: 'driver',
    eventType: 'driver.account.status.changed',
    action: 'STATUS_CHANGE' as const,
    resourceType: ADMIN_ACCOUNT_RESOURCE,
    resourceId: subject.id,
    targetUserId: subject.id,
    permissionCode: 'admin:driver:suspend', // Tier 2
    reason: 'repeated document fraud reports reviewed',
    ...over,
  });

  await test('a Tier 2 action writes an immutable entry with severity NOTICE', async () => {
    const result = await prisma.$transaction((tx) =>
      AdminAuditService.record(tx, {
        ...entryFor(),
        changedFields: ['status'],
        before: { role: 'DRIVER', status: 'ACTIVE', displayName: 'Maria Silva', unlisted: 'x' },
        after: { role: 'DRIVER', status: 'SUSPENDED', displayName: 'Maria Silva' },
      }),
    );
    assert.equal(result.duplicate, false);
    const row = await prisma.adminAuditLog.findFirstOrThrow({ where: { id: result.id } });
    assert.equal(row.severity, 'NOTICE');
    assert.equal(row.result, 'SUCCESS');
    assert.equal(row.actorType, 'ADMIN');
    assert.equal(row.actorAdminProfileId, admin.profileId);
    assert.equal(row.actorRole, 'ADMIN');
    assert.equal(row.targetUserId, subject.id);
    assert.equal(row.sessionId, 'session-1');
    assert.equal(row.schemaVersion, 1);
    assert.deepEqual(row.beforeSummary, { role: 'DRIVER', status: 'ACTIVE' });
    assert.deepEqual(row.afterSummary, { role: 'DRIVER', status: 'SUSPENDED' });
    const serialized = JSON.stringify(row, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
    assert.ok(!serialized.includes('Maria'), 'no display name is stored');
    assert.ok(!serialized.includes('unlisted'), 'unlisted fields are dropped');
  });

  await test('a Tier 3 action writes severity HIGH, and a CRITICAL override is kept', async () => {
    const t3 = await prisma.$transaction((tx) =>
      AdminAuditService.record(
        tx,
        entryFor({ permissionCode: 'admin:refund:approve', eventType: 'refund.approved' }),
      ),
    );
    assert.equal(
      (await prisma.adminAuditLog.findFirstOrThrow({ where: { id: t3.id } })).severity,
      'HIGH',
    );
    const critical = await prisma.$transaction((tx) =>
      AdminAuditService.record(
        tx,
        entryFor({ severity: 'CRITICAL', eventType: 'admin.account.suspended' }),
      ),
    );
    assert.equal(
      (await prisma.adminAuditLog.findFirstOrThrow({ where: { id: critical.id } })).severity,
      'CRITICAL',
    );
    const lowered = await prisma.$transaction((tx) =>
      AdminAuditService.record(
        tx,
        entryFor({
          severity: 'INFO',
          permissionCode: 'admin:refund:approve',
          eventType: 'refund.approved',
        }),
      ),
    );
    assert.equal(
      (await prisma.adminAuditLog.findFirstOrThrow({ where: { id: lowered.id } })).severity,
      'HIGH',
      'severity cannot be set below the tier default',
    );
  });

  await test('Tier 2 and Tier 3 entries need a reason; Tier 1 does not', async () => {
    await rejectsWithCode(
      prisma.$transaction((tx) => AdminAuditService.record(tx, entryFor({ reason: undefined }))),
      'ADMIN_REASON_REQUIRED',
    );
    await rejectsWithCode(
      prisma.$transaction((tx) =>
        AdminAuditService.record(
          tx,
          entryFor({ permissionCode: 'admin:refund:approve', reason: undefined }),
        ),
      ),
      'ADMIN_REASON_REQUIRED',
    );
    const t1 = await prisma.$transaction((tx) =>
      AdminAuditService.record(
        tx,
        entryFor({
          permissionCode: 'admin:user:view',
          reason: undefined,
          eventType: 'user.viewed',
        }),
      ),
    );
    assert.equal(
      (await prisma.adminAuditLog.findFirstOrThrow({ where: { id: t1.id } })).severity,
      'INFO',
    );
  });

  await test('the entry hash is the SHA-256 of its canonical content and can be recomputed from the row', async () => {
    const result = await prisma.$transaction((tx) =>
      AdminAuditService.record(tx, {
        ...entryFor({ stepUp: { scope: 'ACCOUNT_SECURITY_CHANGE', verifiedAt: new Date() } }),
        after: { status: 'SUSPENDED', role: 'DRIVER' },
        changedFields: ['status'],
      }),
    );
    const row = await prisma.adminAuditLog.findFirstOrThrow({ where: { id: result.id } });
    assert.match(row.entryHash, /^[0-9a-f]{64}$/);
    assert.equal(row.entryHash, result.entryHash);
    assert.equal(
      computeAdminAuditEntryHash(row as unknown as Record<string, unknown>),
      row.entryHash,
    );
    const tampered = { ...row, reason: 'something else entirely' };
    assert.notEqual(
      computeAdminAuditEntryHash(tampered),
      row.entryHash,
    );
    assert.equal(row.stepUpScope, 'ACCOUNT_SECURITY_CHANGE');
  });

  await test('no network identifier or personal column exists on the table', async () => {
    const columns = await prisma.$queryRaw<{ column_name: string }[]>`
      SELECT column_name FROM information_schema.columns WHERE table_name = 'admin_audit_logs'`;
    const names = columns.map((c) => c.column_name.toLowerCase());
    for (const forbidden of ['ipaddress', 'ip', 'useragent', 'displayname', 'email', 'phone']) {
      assert.ok(!names.includes(forbidden), `${forbidden} must not be a column`);
    }
  });

  await test('summaries: no projection means no summary; MASK and HASH work; oversize keeps a digest', async () => {
    assert.equal(projectAuditSummary('NO_SUCH_RESOURCE', { a: 1 }), null);
    registerAuditProjection('M2_TEST_RESOURCE', [
      { path: 'plain', masking: 'NONE' },
      { path: 'secretish', masking: 'MASK' },
      { path: 'destination', masking: 'HASH' },
      { path: 'dropped', masking: 'OMIT' },
      { path: 'nested.value', masking: 'NONE' },
    ]);
    const summary = projectAuditSummary('M2_TEST_RESOURCE', {
      plain: 'ok',
      secretish: 'abcdef',
      destination: 'PT50000201231234567890154',
      dropped: 'never',
      other: 'never',
      nested: { value: 3, other: 'never' },
    }) as Record<string, unknown>;
    assert.equal(summary.plain, 'ok');
    assert.equal(summary.secretish, '***ef');
    assert.match(String(summary.destination), /^sha256:[0-9a-f]{16}$/);
    assert.ok(!('dropped' in summary) && !('other' in summary));
    assert.deepEqual(summary.nested, { value: 3 });

    registerAuditProjection('M2_BIG_RESOURCE', [{ path: 'blob', masking: 'NONE' }]);
    const big = await prisma.$transaction((tx) =>
      AdminAuditService.record(tx, {
        actor: { type: 'SYSTEM' },
        module: 'admin',
        eventType: 'admin.test.oversize',
        action: 'UPDATE',
        resourceType: 'M2_BIG_RESOURCE',
        after: { blob: 'x'.repeat(AUDIT_SUMMARY_MAX_BYTES + 100) },
        changedFields: ['blob'],
      }),
    );
    const row = await prisma.adminAuditLog.findFirstOrThrow({ where: { id: big.id } });
    const stored = row.afterSummary as { _oversize?: boolean; digest?: string };
    assert.equal(stored._oversize, true);
    assert.match(String(stored.digest), /^[0-9a-f]{64}$/);
  });

  await test('a repeated sourceEventId is ignored, and only one row exists', async () => {
    const sourceEventId = `evt-${RUN}-1`;
    const occurredAt = new Date();
    const send = () =>
      prisma.$transaction((tx) =>
        AdminAuditService.record(tx, {
          actor: { type: 'SYSTEM' },
          module: 'wallet',
          eventType: 'wallet.adjustment.applied',
          action: 'EXECUTE',
          resourceType: 'WALLET',
          sourceEventId,
          occurredAt,
        }),
      );
    const first = await send();
    const second = await send();
    assert.equal(first.duplicate, false);
    assert.equal(second.duplicate, true);
    assert.equal(
      await prisma.adminAuditLog.count({ where: { module: 'wallet', sourceEventId } }),
      1,
    );
  });

  await test('invalid event types and missing actors are refused', async () => {
    await rejectsWithCode(
      prisma.$transaction((tx) =>
        AdminAuditService.record(tx, entryFor({ eventType: 'NotDotted' })),
      ),
      'ADMIN_AUDIT_EVENT_INVALID',
    );
    await assert.rejects(
      prisma.$transaction((tx) =>
        AdminAuditService.record(tx, entryFor({ actor: { type: 'ADMIN', userId: null } })),
      ),
    );
    await rejects(
      prisma.$executeRawUnsafe(
        `INSERT INTO admin_audit_logs (id, "actorType", module, "eventType", action, "resourceType", result, severity, "correlationId", "entryHash")
         VALUES ('x','ADMIN','m','a.b','CREATE','R','SUCCESS','INFO','c','${'0'.repeat(64)}')`,
      ),
      /admin_audit_logs_actor_chk|violates check constraint/,
    );
  });

  await test('a failed audit write rolls back the caller transaction (no async fallback)', async () => {
    const email = `adm.${RUN}.rollback@deligo.test`;
    await prisma.$executeRawUnsafe(
      `ALTER TABLE "admin_audit_logs" ADD CONSTRAINT "m2_test_block_writes2" CHECK (false) NOT VALID`,
    );
    try {
      await rejectsWithCode(
        prisma.$transaction(async (tx) => {
          await tx.user.create({
            data: {
              email,
              role: 'CUSTOMER',
              referralCode: `RB${RUN.toUpperCase()}`,
              isEmailVerified: true,
            },
          });
          await AdminAuditService.record(tx, entryFor());
        }),
        'ADMIN_AUDIT_WRITE_FAILED',
      );
    } finally {
      await prisma.$executeRawUnsafe(
        `ALTER TABLE "admin_audit_logs" DROP CONSTRAINT "m2_test_block_writes2"`,
      );
    }
    assert.equal(await prisma.user.count({ where: { email } }), 0);
  });

  await test('the table is append-only: UPDATE, DELETE and TRUNCATE are rejected by the database', async () => {
    const row = await prisma.adminAuditLog.findFirstOrThrow({
      where: { actorUserId: admin.user.id },
    });
    const total = await prisma.adminAuditLog.count();

    await rejects(
      prisma.$executeRawUnsafe(
        `UPDATE "admin_audit_logs" SET "reason" = 'edited' WHERE id = '${row.id}'`,
      ),
      /append-only/,
    );
    await rejects(
      prisma.$executeRawUnsafe(`DELETE FROM "admin_audit_logs" WHERE id = '${row.id}'`),
      /append-only/,
    );
    await rejects(prisma.$executeRawUnsafe(`TRUNCATE "admin_audit_logs"`), /append-only/);
    await rejects(
      prisma.adminAuditLog.update({
        where: { id_occurredAt: { id: row.id, occurredAt: row.occurredAt } },
        data: { reason: 'edited' },
      }),
      /append-only/,
    );
    await rejects(prisma.adminAuditLog.deleteMany({ where: { id: row.id } }), /append-only/);

    // the partitions are guarded directly too, not only through the parent
    const partitions = await prisma.$queryRaw<{ child: string }[]>`
      SELECT c.relname AS child FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
       WHERE i.inhparent = 'admin_audit_logs'::regclass`;
    assert.ok(
      partitions.length >= 25,
      `expected the pre-created partitions, got ${partitions.length}`,
    );
    const home = await prisma.$queryRaw<{ child: string }[]>`
      SELECT tableoid::regclass::text AS child FROM admin_audit_logs WHERE id = ${row.id}`;
    await rejects(
      prisma.$executeRawUnsafe(
        `UPDATE "${home[0].child}" SET "reason" = 'edited' WHERE id = '${row.id}'`,
      ),
      /append-only/,
    );
    await rejects(
      prisma.$executeRawUnsafe(`DELETE FROM "${home[0].child}" WHERE id = '${row.id}'`),
      /append-only/,
    );
    await rejects(prisma.$executeRawUnsafe(`TRUNCATE "${home[0].child}"`), /append-only/);
    await rejects(prisma.$executeRawUnsafe(`TRUNCATE "admin_audit_logs_default"`), /append-only/);

    const after = await prisma.adminAuditLog.findFirstOrThrow({ where: { id: row.id } });
    assert.equal(after.reason, row.reason);
    assert.equal(await prisma.adminAuditLog.count(), total);
  });

  await test('rows route to their monthly partition; unmatched months land in the default partition', async () => {
    const now = new Date();
    const inWindow = await prisma.$transaction((tx) =>
      AdminAuditService.record(tx, {
        actor: { type: 'SYSTEM' },
        module: 'admin',
        eventType: 'admin.test.partition',
        action: 'CREATE',
        resourceType: 'T',
        occurredAt: new Date(Date.UTC(2027, 5, 15)),
      }),
    );
    const far = await prisma.$transaction((tx) =>
      AdminAuditService.record(tx, {
        actor: { type: 'SYSTEM' },
        module: 'admin',
        eventType: 'admin.test.partition',
        action: 'CREATE',
        resourceType: 'T',
        occurredAt: new Date(Date.UTC(2040, 0, 15)),
      }),
    );
    const where = async (id: string) =>
      (
        await prisma.$queryRaw<
          { child: string }[]
        >`SELECT tableoid::regclass::text AS child FROM admin_audit_logs WHERE id = ${id}`
      )[0].child;
    assert.equal(await where(inWindow.id), 'admin_audit_logs_y2027m06');
    assert.equal(await where(far.id), 'admin_audit_logs_default');
    void now;
  });

  await test('ensurePartitions is idempotent and never throws', async () => {
    const first = await AdminAuditService.ensurePartitions(prisma, 3);
    assert.notEqual(first, null);
    assert.equal(await AdminAuditService.ensurePartitions(prisma, 3), 0);
    const broken = {
      $queryRaw: () => Promise.reject(new Error('db down')),
    } as unknown as Parameters<typeof AdminAuditService.ensurePartitions>[0];
    assert.equal(await AdminAuditService.ensurePartitions(broken), null);
  });

  await test('a correction is a new entry that points at the original, which stays unchanged', async () => {
    const original = await prisma.adminAuditLog.findFirstOrThrow({
      where: { actorUserId: admin.user.id },
    });
    const correction = await prisma.$transaction((tx) =>
      AdminAuditService.record(
        tx,
        entryFor({
          eventType: 'admin.audit.correction',
          correctsEntryId: original.id,
          permissionCode: 'admin:audit-log:verify',
          reason: undefined,
        }),
      ),
    );
    const row = await prisma.adminAuditLog.findFirstOrThrow({ where: { id: correction.id } });
    assert.equal(row.correctsEntryId, original.id);
    const unchanged = await prisma.adminAuditLog.findFirstOrThrow({ where: { id: original.id } });
    assert.equal(unchanged.entryHash, original.entryHash);
  });

  await test('denials: Tier 2/3 are recorded and rate limited, Tier 1 is not, and it never throws', async () => {
    AdminAuditService.resetDenialRateLimit();
    const denied = (code: string) =>
      AdminAuditService.recordDenied({
        actor: { type: 'ADMIN', userId: admin.user.id },
        module: 'admin',
        eventType: 'admin.access.denied',
        resourceType: 'ROUTE',
        resourceId: 'POST /x',
        permissionCode: code,
      });
    assert.equal(await denied('admin:user:view'), false, 'Tier 1 is not recorded');
    const results: boolean[] = [];
    for (let i = 0; i < 8; i += 1) results.push(await denied('admin:refund:approve'));
    assert.equal(
      results.filter(Boolean).length,
      5,
      'rate limited to 5 per actor and code per window',
    );
    const rows = await auditRows({
      actorUserId: admin.user.id,
      eventType: 'admin.access.denied',
      permissionCode: 'admin:refund:approve',
    });
    assert.equal(rows.length, 5);
    assert.equal(rows[0].result, 'DENIED');
    assert.equal(rows[0].action, 'DENY');
    assert.equal(rows[0].severity, 'HIGH');

    AdminAuditService.resetDenialRateLimit();
    const brokenDb = {
      adminProfile: { findUnique: () => Promise.reject(new Error('db down')) },
      adminAuditLog: { createMany: () => Promise.reject(new Error('db down')) },
    } as unknown as NonNullable<Parameters<typeof AdminAuditService.recordDenied>[1]>['db'];
    const result = await AdminAuditService.recordDenied(
      {
        actor: { type: 'ADMIN', userId: admin.user.id },
        module: 'admin',
        eventType: 'admin.access.denied',
        resourceType: 'ROUTE',
        permissionCode: 'admin:refund:approve',
      },
      { db: brokenDb },
    );
    assert.equal(result, false);
    AdminAuditService.resetDenialRateLimit();
  });

  void sa;
}

// --------------------------------------------------------------------------------------------

async function profileTests(): Promise<void> {
  section('AdminProfile and the provisioner');

  await test('ensure creates one profile, and a repeat is a no-op that returns the same id', async () => {
    const user = await mkUser('ADMIN');
    const first = await prisma.$transaction((tx) =>
      AdminProfileProvisioner.ensure(tx, {
        userId: user.id,
        role: 'ADMIN',
        displayName: 'Admin Fixture',
        createdByUserId: user.id,
      }),
    );
    assert.equal(first.created, true);
    const second = await prisma.$transaction((tx) =>
      AdminProfileProvisioner.ensure(tx, {
        userId: user.id,
        role: 'ADMIN',
        displayName: 'Changed Name',
      }),
    );
    assert.equal(second.created, false);
    assert.equal(second.id, first.id);
    const row = await prisma.adminProfile.findUniqueOrThrow({ where: { userId: user.id } });
    assert.equal(row.displayName, 'Admin Fixture', 'the first write wins');
    assert.equal(row.department, 'SUPPORT');
    assert.equal(row.accessLabel, 'SUPPORT');
    assert.equal(row.onboardingStatus, 'INVITED');
    assert.equal(row.version, 0);
    assert.deepEqual(row.extraPermissionCodes, []);
    assert.equal(await prisma.adminProfile.count({ where: { userId: user.id } }), 1);
  });

  await test('a SUPER_ADMIN profile defaults to platform administration with no access label', async () => {
    const user = await mkUser('SUPER_ADMIN');
    await prisma.$transaction((tx) =>
      AdminProfileProvisioner.ensure(tx, { userId: user.id, role: 'SUPER_ADMIN' }),
    );
    const row = await prisma.adminProfile.findUniqueOrThrow({ where: { userId: user.id } });
    assert.equal(row.department, 'PLATFORM_ADMINISTRATION');
    assert.equal(row.accessLabel, null);
  });

  await test('the profile is created in the User transaction: a rollback leaves neither', async () => {
    const email = `adm.${RUN}.tx@deligo.test`;
    await assert.rejects(
      prisma.$transaction(async (tx) => {
        const user = await tx.user.create({
          data: {
            email,
            role: 'ADMIN',
            referralCode: `TX${RUN.toUpperCase()}`,
            isEmailVerified: true,
          },
        });
        await AdminProfileProvisioner.ensure(tx, { userId: user.id, role: 'ADMIN' });
        throw new Rollback();
      }),
      Rollback,
    );
    assert.equal(await prisma.user.count({ where: { email } }), 0);
  });

  await test('a profile must belong to an administrator, and its owner never changes', async () => {
    const customer = await mkUser('CUSTOMER');
    const driver = await mkUser('DRIVER');
    await rejects(
      prisma.$transaction((tx) =>
        AdminProfileProvisioner.ensure(tx, { userId: customer.id, role: 'ADMIN' }),
      ),
      /ADMIN_PROFILE_USER_NOT_ADMIN/,
    );
    const err = await prisma
      .$transaction((tx) =>
        AdminProfileProvisioner.ensure(tx, { userId: driver.id, role: 'ADMIN' }),
      )
      .catch((e: unknown) => e);
    assert.equal(translateAdminInvariantError(err)?.code, 'ADMIN_PROFILE_USER_NOT_ADMIN');

    const a = await mkAdmin('ADMIN');
    const b = await mkAdmin('ADMIN');
    await rejects(
      prisma.adminProfile.update({ where: { userId: a.user.id }, data: { userId: b.user.id } }),
      /ADMIN_PROFILE_USER_IMMUTABLE|Unique constraint/,
    );
    await rejects(
      prisma.$executeRawUnsafe(
        `UPDATE admin_profiles SET "userId" = '${customer.id}' WHERE id = '${a.profileId}'`,
      ),
      /ADMIN_PROFILE_USER_IMMUTABLE/,
    );
  });

  await test('profile columns keep their constraints', async () => {
    const a = await mkAdmin('ADMIN');
    await rejects(
      prisma.adminProfile.update({
        where: { userId: a.user.id },
        data: { activatedAt: new Date() },
      }),
      /admin_profiles_activatedAt_chk|violates check constraint/,
    );
    await rejects(
      prisma.adminProfile.update({
        where: { userId: a.user.id },
        data: { anonymizedAt: new Date() },
      }),
      /admin_profiles_anonymized_chk|violates check constraint/,
    );
    await prisma.adminProfile.update({
      where: { userId: a.user.id },
      data: { onboardingStatus: 'ACTIVATED', activatedAt: new Date() },
    });
  });
}

// --------------------------------------------------------------------------------------------

async function lastSuperAdminTests(): Promise<void> {
  section('Last active SUPER_ADMIN protection');

  const keep = await mkAdmin('SUPER_ADMIN');
  const activeOthers = async (tx: { user: typeof prisma.user }) =>
    (
      await tx.user.findMany({
        where: {
          role: 'SUPER_ADMIN',
          status: 'ACTIVE',
          isDeleted: false,
          id: { not: keep.user.id },
        },
        select: { id: true },
      })
    ).map((u) => u.id);

  /** Leaves `keep` as the only active SUPER_ADMIN, inside the (to be rolled back) transaction. */
  const reduceToOne = async (tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0]) => {
    const others = await activeOthers(tx);
    if (others.length > 0)
      await tx.user.updateMany({ where: { id: { in: others } }, data: { status: 'SUSPENDED' } });
    assert.equal((await activeOthers(tx)).length, 0);
  };

  const expectLast = async (
    attempt: (tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0]) => Promise<unknown>,
  ) => {
    const err = await prisma
      .$transaction(async (tx) => {
        await reduceToOne(tx);
        await attempt(tx);
      })
      .then(
        () => null,
        (e: unknown) => e,
      );
    assert.ok(err, 'the change must be rejected');
    assert.match(errText(err), /USER_LAST_SUPER_ADMIN/);
    const translated = translateAdminInvariantError(err);
    assert.equal(translated?.code, 'USER_LAST_SUPER_ADMIN');
    assert.equal(translated?.statusCode, 409);
  };

  await test('suspending the last active SUPER_ADMIN is rejected', async () => {
    await expectLast((tx) =>
      tx.user.update({ where: { id: keep.user.id }, data: { status: 'SUSPENDED' } }),
    );
  });

  await test('deactivating the last active SUPER_ADMIN is rejected', async () => {
    await expectLast((tx) =>
      tx.user.update({ where: { id: keep.user.id }, data: { status: 'DEACTIVATED' } }),
    );
  });

  await test('demoting the last active SUPER_ADMIN is rejected', async () => {
    await expectLast((tx) =>
      tx.user.update({ where: { id: keep.user.id }, data: { role: 'ADMIN' } }),
    );
    await expectLast((tx) =>
      tx.user.update({ where: { id: keep.user.id }, data: { role: 'CUSTOMER' } }),
    );
  });

  await test('soft-deleting or deleting the last active SUPER_ADMIN is rejected', async () => {
    await expectLast((tx) =>
      tx.user.update({ where: { id: keep.user.id }, data: { isDeleted: true } }),
    );
    await expectLast((tx) =>
      tx.$executeRawUnsafe(`DELETE FROM users WHERE id = '${keep.user.id}'`),
    );
  });

  await test('revoking the SUPER_ADMIN role binding of the last active SUPER_ADMIN is rejected', async () => {
    await expectLast((tx) =>
      tx.userRoleBinding.update({
        where: { userId_role: { userId: keep.user.id, role: 'SUPER_ADMIN' } },
        data: { revokedAt: new Date() },
      }),
    );
  });

  await test('with another active SUPER_ADMIN, the same changes are allowed (rolled back here)', async () => {
    const other = await mkAdmin('SUPER_ADMIN');
    await inRolledBackTx(async (tx) => {
      await tx.user.update({ where: { id: other.user.id }, data: { status: 'SUSPENDED' } });
      await tx.user.update({ where: { id: other.user.id }, data: { status: 'ACTIVE' } });
      await tx.user.update({ where: { id: other.user.id }, data: { role: 'ADMIN' } });
    });
    // and a non-SUPER_ADMIN is never affected
    const admin = await mkAdmin('ADMIN');
    await prisma.user.update({ where: { id: admin.user.id }, data: { status: 'SUSPENDED' } });
    await prisma.user.update({ where: { id: other.user.id }, data: { status: 'DEACTIVATED' } });
  });

  await test('two concurrent suspensions of the last two SUPER_ADMINs: exactly one succeeds', async () => {
    const a = await mkAdmin('SUPER_ADMIN');
    const b = await mkAdmin('SUPER_ADMIN');
    const parked = (
      await prisma.user.findMany({
        where: {
          role: 'SUPER_ADMIN',
          status: 'ACTIVE',
          isDeleted: false,
          id: { notIn: [a.user.id, b.user.id] },
        },
        select: { id: true },
      })
    ).map((u) => u.id);
    await prisma.user.updateMany({ where: { id: { in: parked } }, data: { status: 'SUSPENDED' } });
    try {
      const results = await Promise.allSettled([
        prisma.user.update({ where: { id: a.user.id }, data: { status: 'SUSPENDED' } }),
        prisma.user.update({ where: { id: b.user.id }, data: { status: 'SUSPENDED' } }),
      ]);
      const ok = results.filter((r) => r.status === 'fulfilled').length;
      const failed = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
      assert.equal(ok, 1, 'exactly one suspension succeeds');
      assert.equal(failed.length, 1);
      assert.match(errText(failed[0].reason), /USER_LAST_SUPER_ADMIN/);
      const active = await prisma.user.count({
        where: { id: { in: [a.user.id, b.user.id] }, status: 'ACTIVE' },
      });
      assert.equal(active, 1, 'one SUPER_ADMIN is still active');
    } finally {
      if (parked.length > 0)
        await prisma.user.updateMany({ where: { id: { in: parked } }, data: { status: 'ACTIVE' } });
    }
  });
}

// --------------------------------------------------------------------------------------------

async function guardTests(): Promise<void> {
  section('requireAdminPermission');

  const sa = await mkAdmin('SUPER_ADMIN');
  const admin = await mkAdmin('ADMIN');
  const customer = await mkUser('CUSTOMER');
  await PermissionService.setAdminPermissions({
    userId: admin.user.id,
    permissionCodes: ['admin:user:view', 'admin:driver:suspend'],
    actorUserId: sa.user.id,
    reason: 'support lead access',
  });

  const run = async (
    guard: ReturnType<typeof requireAdminPermission>,
    user: { id: string; role: string },
  ) => {
    let outcome: unknown = 'pending';
    const req = {
      user: { ...user, sessionId: 'sess' },
      method: 'POST',
      baseUrl: '/admin',
      route: { path: '/x' },
    } as never;
    await guard(req, {} as never, (err?: unknown) => {
      outcome = err ?? 'next';
    });
    return outcome;
  };

  await test('SUPER_ADMIN passes; ADMIN needs an active grant; other roles are refused', async () => {
    const guard = requireAdminPermission('admin:driver:suspend');
    assert.equal(await run(guard, { id: sa.user.id, role: 'SUPER_ADMIN' }), 'next');
    assert.equal(await run(guard, { id: admin.user.id, role: 'ADMIN' }), 'next');
    const other = await mkAdmin('ADMIN');
    assert.match(
      String((await run(guard, { id: other.user.id, role: 'ADMIN' }))),
      /do not have the permission/,
    );
    assert.match(
      String((await run(guard, { id: customer.id, role: 'CUSTOMER' }))),
      /do not have the permission/,
    );
    assert.match(
      String((await run(guard, { id: '', role: 'ADMIN' }))),
      /do not have the permission/,
    );
  });

  await test('an SA-only code is never satisfied by an ADMIN, even with a row in the database', async () => {
    const permission = await prisma.permission.findUniqueOrThrow({
      where: { code: 'admin:permission:manage' },
    });
    // The service refuses to grant this code; the row below is made directly to prove the guard holds anyway.
    await prisma.userPermission.create({
      data: {
        userId: admin.user.id,
        permissionId: permission.id,
        scopeType: 'PLATFORM',
        scopeKey: 'PLATFORM',
        grantedByUserId: sa.user.id,
      },
    });
    const guard = requireAdminPermission('admin:permission:manage');
    assert.match(
      String((await run(guard, { id: admin.user.id, role: 'ADMIN' }))),
      /do not have the permission/,
    );
    assert.equal(await run(guard, { id: sa.user.id, role: 'SUPER_ADMIN' }), 'next');
  });

  await test('modes ALL and ANY', async () => {
    const all = requireAdminPermission(['admin:user:view', 'admin:customer:view'], { mode: 'ALL' });
    const any = requireAdminPermission(['admin:user:view', 'admin:customer:view'], { mode: 'ANY' });
    assert.match(
      String((await run(all, { id: admin.user.id, role: 'ADMIN' }))),
      /do not have the permission/,
    );
    assert.equal(await run(any, { id: admin.user.id, role: 'ADMIN' }), 'next');
  });

  await test('a revocation holds on the very next request (no cache)', async () => {
    const guard = requireAdminPermission('admin:user:view');
    assert.equal(await run(guard, { id: admin.user.id, role: 'ADMIN' }), 'next');
    await PermissionService.setAdminPermissions({
      userId: admin.user.id,
      permissionCodes: ['admin:driver:suspend'],
      actorUserId: sa.user.id,
      reason: 'access removed after review',
    });
    assert.match(
      String((await run(guard, { id: admin.user.id, role: 'ADMIN' }))),
      /do not have the permission/,
    );
  });

  await test('a denied Tier 2 or 3 attempt is audited, best effort and without delaying the answer', async () => {
    AdminAuditService.resetDenialRateLimit();
    const stranger = await mkAdmin('ADMIN');
    const guard = requireAdminPermission('admin:refund:approve');
    await run(guard, { id: stranger.user.id, role: 'ADMIN' });
    let rows = await auditRows({ actorUserId: stranger.user.id, eventType: 'admin.access.denied' });
    for (let i = 0; i < 20 && rows.length === 0; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      rows = await auditRows({ actorUserId: stranger.user.id, eventType: 'admin.access.denied' });
    }
    assert.equal(rows.length, 1);
    assert.equal(rows[0].permissionCode, 'admin:refund:approve');
    assert.equal(rows[0].result, 'DENIED');
    assert.equal(rows[0].sessionId, 'sess');
  });
}

// --------------------------------------------------------------------------------------------

async function main(): Promise<void> {
  try {
    await catalogueTests();
    await permissionServiceTests();
    await auditTests();
    await profileTests();
    await lastSuperAdminTests();
    await guardTests();
  } finally {
    // The fixtures stay (audit rows reference them and cannot be deleted), but none may remain an
    // active SUPER_ADMIN. Anything that cannot be deactivated because it is the last one is left.
    for (const id of fixtureIds) {
      await prisma.user
        .updateMany({
          where: { id, role: 'SUPER_ADMIN', status: 'ACTIVE' },
          data: { status: 'DEACTIVATED' },
        })
        .catch(() => undefined);
    }
    await prisma.$disconnect();
    // The route guards share the Redis connection (step-up proofs), which would keep us running.
    redis.disconnect();
  }

  process.stdout.write(`\n${passed} passed, ${failures.length} failed\n`);
  if (failures.length > 0) {
    process.stdout.write(`Failed:\n - ${failures.join('\n - ')}\n`);
    process.exit(1);
  }
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
