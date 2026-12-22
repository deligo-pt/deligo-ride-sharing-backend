import './helpers/isolated-redis-db';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import prisma from '../src/config/db';
import redis from '../src/utils/redis-client';
import { createApp } from '../src/app';
import {
  ConfigProvider,
  PUBLIC_SNAPSHOT_REDIS_KEY,
  settingRedisKey,
  validateCriticalSettings,
} from '../src/modules/settings/config.provider';
import { syncSystemSettings } from '../src/modules/settings/setting.seed';
import {
  SETTING_DEFINITIONS,
  SETTING_KEYS,
  SETTING_KEY_PATTERN,
  settingDefinition,
  settingValueProblem,
} from '../src/modules/settings/setting.definitions';
import { loadDispatchConfig } from '../src/modules/dispatch/dispatch.config';
import { loadEligibilityPolicyDefaults } from '../src/modules/eligibility/eligibility.policy-config';

/**
 * M3 - read-only ConfigProvider. Needs a throwaway local database with every migration applied and a
 * local Redis. Rows it changes are restored at the end.
 */

let passed = 0;
const test = async (name: string, body: () => Promise<void> | void): Promise<void> => {
  ConfigProvider.clearOverrides();
  ConfigProvider.clearLocalCache();
  await redis.flushdb();
  await body();
  passed += 1;
  console.log(`✓ ${name}`);
};

const rejectsCode = async (operation: Promise<unknown>, code: string): Promise<void> => {
  await assert.rejects(operation, (error: { code?: string }) => {
    assert.equal(error.code, code);
    return true;
  });
};

const RADIUS = 'dispatch.search.initial_radius_meters';
const TIMEOUT = 'dispatch.offer.timeout_seconds';

const setStored = async (key: string, data: { value?: unknown; isConfigured?: boolean }) => {
  await prisma.systemSetting.update({
    where: { key },
    data: {
      ...(data.value !== undefined ? { value: data.value as never } : {}),
      ...(data.isConfigured !== undefined ? { isConfigured: data.isConfigured } : {}),
      version: { increment: 1 },
    },
  });
};

async function main(): Promise<void> {
  // Reads of an empty database must seed it.
  const before = await prisma.systemSetting.count();

  await test('a missing row is seeded from the code definition on first use', async () => {
    const value = await ConfigProvider.getNumber(RADIUS);
    assert.equal(value, SETTING_DEFINITIONS[RADIUS].defaultValue);
    assert.equal(await prisma.systemSetting.count(), SETTING_KEYS.length);
    assert.ok(before <= SETTING_KEYS.length);
    assert.equal(
      await prisma.settingChangeHistory.count({ where: { settingKey: RADIUS, changeKind: 'SEED' } }),
      1,
    );
  });

  await test('definitions: keys are well formed and every default is valid', () => {
    for (const key of SETTING_KEYS) {
      assert.match(key, SETTING_KEY_PATTERN);
      const def = settingDefinition(key);
      assert.equal(settingValueProblem(def, def.defaultValue), null, key);
    }
    // ADR-015: the customer/driver switch is gone; only the governed admin path has a flag.
    assert.deepEqual(
      SETTING_KEYS.filter((key) => key.includes('in_progress')),
      ['rides.in_progress_cancellation.enabled'],
    );
    const termination = settingDefinition('rides.in_progress_cancellation.enabled');
    assert.deepEqual([termination.defaultValue, termination.requiresApproval], [false, true]);
  });

  await test('the seed is idempotent, concurrent-safe and never overwrites a stored value', async () => {
    const original = await ConfigProvider.getNumber(TIMEOUT);
    await setStored(TIMEOUT, { value: original + 7 });
    const [a, b, c] = await Promise.all([
      syncSystemSettings(),
      syncSystemSettings(),
      syncSystemSettings(),
    ]);
    assert.equal(a.created + b.created + c.created, 0);
    ConfigProvider.clearLocalCache();
    await redis.flushdb();
    assert.equal(await ConfigProvider.getNumber(TIMEOUT), original + 7);
    await setStored(TIMEOUT, { value: original });
  });

  await test('mirrored metadata is restored by the seed', async () => {
    await prisma.systemSetting.update({ where: { key: TIMEOUT }, data: { isPublic: true } });
    const result = await syncSystemSettings();
    assert.equal(result.updated, 1);
    const row = await prisma.systemSetting.findUniqueOrThrow({ where: { key: TIMEOUT } });
    assert.equal(row.isPublic, false);
    assert.equal(row.namespace, 'dispatch');
  });

  await test('read path: Redis is filled, then L1 and Redis are served before the database', async () => {
    const original = await ConfigProvider.getNumber(TIMEOUT);
    const cached = JSON.parse((await redis.get(settingRedisKey(TIMEOUT))) as string);
    assert.equal(cached.value, original);
    assert.equal(cached.valueType, 'INTEGER');

    await setStored(TIMEOUT, { value: original + 1 });
    assert.equal(await ConfigProvider.getNumber(TIMEOUT), original, 'L1');
    ConfigProvider.clearLocalCache();
    assert.equal(await ConfigProvider.getNumber(TIMEOUT), original, 'Redis');
    assert.equal(
      await ConfigProvider.getNumber(TIMEOUT, { consistency: 'STRONG' }),
      original + 1,
      'STRONG bypasses both',
    );
    await setStored(TIMEOUT, { value: original });
    await ConfigProvider.invalidate(TIMEOUT);
    assert.equal(await ConfigProvider.getNumber(TIMEOUT), original);
  });

  await test('an older version never overwrites a newer one in Redis', async () => {
    const original = await ConfigProvider.getNumber(TIMEOUT);
    await redis.set(settingRedisKey(TIMEOUT), JSON.stringify({ value: 99, version: 1_000_000 }));
    await ConfigProvider.getNumber(TIMEOUT, { consistency: 'STRONG' });
    const cached = JSON.parse((await redis.get(settingRedisKey(TIMEOUT))) as string);
    assert.equal(cached.version, 1_000_000);
    assert.ok(original > 0);
  });

  await test('an unset or invalid critical setting fails closed', async () => {
    const original = await ConfigProvider.getNumber(TIMEOUT);
    ConfigProvider.clearLocalCache();
    await redis.flushdb();

    await setStored(TIMEOUT, { isConfigured: false });
    await rejectsCode(ConfigProvider.getNumber(TIMEOUT), 'CONFIG_UNSET_CRITICAL');
    await rejectsCode(loadDispatchConfig(), 'CONFIG_UNSET_CRITICAL');
    assert.deepEqual(await validateCriticalSettings(), [TIMEOUT]);

    await setStored(TIMEOUT, { isConfigured: true, value: 1 });
    await rejectsCode(ConfigProvider.getNumber(TIMEOUT), 'CONFIG_UNSET_CRITICAL');
    assert.deepEqual(await validateCriticalSettings(), [TIMEOUT]);

    await setStored(TIMEOUT, { value: original });
    assert.equal(await ConfigProvider.getNumber(TIMEOUT), original);
    assert.deepEqual(await validateCriticalSettings(), []);
  });

  await test('a corrupt Redis entry is ignored', async () => {
    await redis.set(settingRedisKey(TIMEOUT), 'not json');
    assert.equal(typeof (await ConfigProvider.getNumber(TIMEOUT)), 'number');
    ConfigProvider.clearLocalCache();
    await redis.set(settingRedisKey(TIMEOUT), JSON.stringify({ value: 'abc', version: 5 }));
    assert.equal(typeof (await ConfigProvider.getNumber(TIMEOUT)), 'number');
  });

  await test('bounded staleness: a tunable outlives an outage briefly, then fails closed', async () => {
    const original = await ConfigProvider.getNumber(TIMEOUT);
    const strict = await ConfigProvider.getBoolean('rides.payment_method.required');
    const delegate = prisma.systemSetting as unknown as { findUnique: unknown };
    const realFind = delegate.findUnique;
    const realNow = Date.now;
    try {
      delegate.findUnique = async () => {
        throw new Error('database down');
      };
      await redis.flushdb();
      Date.now = () => realNow() + 60_000; // L1 expired, within maxStaleSeconds
      assert.equal(await ConfigProvider.getNumber(TIMEOUT), original);
      await rejectsCode(
        ConfigProvider.getBoolean('rides.payment_method.required'),
        'CONFIG_UNSET_CRITICAL',
      );
      await rejectsCode(
        ConfigProvider.getNumber(TIMEOUT, { consistency: 'STRONG' }),
        'CONFIG_UNSET_CRITICAL',
      );
      Date.now = () => realNow() + 600_000; // past maxStaleSeconds
      await rejectsCode(ConfigProvider.getNumber(TIMEOUT), 'CONFIG_UNSET_CRITICAL');
      assert.equal(typeof strict, 'boolean');
    } finally {
      delegate.findUnique = realFind;
      Date.now = realNow;
    }
  });

  await test('typed getters and the loaded rule objects convert units', async () => {
    assert.equal(typeof (await ConfigProvider.getString('dispatch.ranking.mode')), 'string');
    assert.ok(Array.isArray(await ConfigProvider.getJson('rides.service_area.supported_list')));
    ConfigProvider.setOverride(RADIUS, 2_500);
    assert.equal((await loadDispatchConfig()).initialRadiusKm, 2.5);
  });

  await test('overrides are validated', () => {
    assert.throws(() => ConfigProvider.setOverride(TIMEOUT, 1), /at least 5/);
    assert.throws(() => ConfigProvider.setOverride('dispatch.ranking.mode', 'RANDOM'), /one of/);
  });

  await test('eligibility switches follow the settings outside production', async () => {
    ConfigProvider.setOverride('eligibility.vehicle_documents.required', true);
    assert.equal((await loadEligibilityPolicyDefaults()).requireVehicleDocuments, true);
    ConfigProvider.setOverride('eligibility.vehicle_documents.required', false);
    assert.equal((await loadEligibilityPolicyDefaults()).requireVehicleDocuments, false);
  });

  await test('the database enforces key format and an append-only history', async () => {
    await assert.rejects(
      prisma.systemSetting.create({
        data: {
          key: 'Bad Key',
          namespace: 'x',
          valueType: 'BOOLEAN',
          ownerModule: 'x',
          description: 'x',
        },
      }),
    );
    const row = await prisma.settingChangeHistory.findFirstOrThrow();
    await assert.rejects(
      prisma.settingChangeHistory.update({ where: { id: row.id }, data: { reason: 'changed' } }),
      /append-only/,
    );
    await assert.rejects(
      prisma.settingChangeHistory.delete({ where: { id: row.id } }),
      /append-only/,
    );
    await assert.rejects(
      prisma.$executeRawUnsafe('TRUNCATE "setting_change_history"'),
      /append-only/,
    );

    const key = `dispatch.test.${crypto.randomBytes(3).toString('hex')}_count`;
    const pending = {
      settingKey: key,
      changeKind: 'SETTING_VALUE_UPDATED' as const,
      status: 'PENDING_APPROVAL' as const,
      previousVersion: 0,
      reason: 'pending change',
      requestedByUserId: 'maker',
    };
    const first = await prisma.settingChangeHistory.create({ data: pending });
    await assert.rejects(prisma.settingChangeHistory.create({ data: pending }));
    await assert.rejects(
      prisma.settingChangeHistory.update({
        where: { id: first.id },
        data: { status: 'APPLIED', approvedByUserId: 'maker' },
      }),
    );
    await prisma.settingChangeHistory.update({
      where: { id: first.id },
      data: { status: 'REJECTED', approvedByUserId: 'checker', decidedAt: new Date() },
    });
  });

  await test('GET /config/public serves only public settings, with ETag and 304', async () => {
    const server = http.createServer(createApp());
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const url = `http://127.0.0.1:${address.port}/api/v1/config/public`;
    try {
      const response = await fetch(url);
      assert.equal(response.status, 200);
      const body = (await response.json()) as {
        data: { etag: string; settings: Record<string, unknown>; featureFlags: object };
      };
      const expected = SETTING_KEYS.filter((key) => settingDefinition(key).isPublic).sort();
      assert.deepEqual(Object.keys(body.data.settings).sort(), expected);
      assert.ok(!(TIMEOUT in body.data.settings));
      assert.deepEqual(body.data.featureFlags, {});
      assert.equal(response.headers.get('etag'), `"${body.data.etag}"`);
      assert.match(response.headers.get('cache-control') ?? '', /max-age=60/);
      assert.ok(await redis.get(PUBLIC_SNAPSHOT_REDIS_KEY));

      const unchanged = await fetch(url, {
        headers: { 'if-none-match': `"${body.data.etag}"` },
      });
      assert.equal(unchanged.status, 304);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  console.log(`\n${passed} passed`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await redis.flushdb();
    await prisma.$disconnect();
    redis.disconnect();
    // Closing sockets need a moment: on Windows, exiting while they close aborts the process.
    await new Promise<void>((resolve) => setTimeout(resolve, 1000));
    process.exit(process.exitCode ?? 0);
  });
