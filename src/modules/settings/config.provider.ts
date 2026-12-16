import { createHash } from 'node:crypto';
import prisma from '../../config/db';
import { config } from '../../config';
import redis from '../../utils/redis-client';
import { AppError } from '../../utils/errors';
import { ConfigErrors } from './setting.errors';
import { syncSystemSettings } from './setting.seed';
import {
  SETTING_KEYS,
  settingDefinition,
  settingValueProblem,
  type KeyOfType,
  type SettingKey,
} from './setting.definitions';

/**
 * The only way application code reads a platform setting (Global Settings spec §5, ADR-012).
 *
 * Read path: in-process cache (L1) → Redis `config:setting:{key}` (L2) → PostgreSQL (authority).
 * Worst-case staleness on a healthy system is the L1 TTL. When neither Redis nor PostgreSQL can
 * answer, a tunable is served from L1 for at most its `maxStaleSeconds`; everything else fails closed.
 */

const L1_TTL_MS = 30_000;
const L2_TTL_SECONDS = 3_600;
const SNAPSHOT_TTL_SECONDS = 60;
const REDIS_TIMEOUT_MS = 500;

export const settingRedisKey = (key: SettingKey): string => `config:setting:${key}`;
export const PUBLIC_SNAPSHOT_REDIS_KEY = 'config:public:snapshot';

export interface VersionedSetting<T = unknown> {
  value: T;
  version: number;
}

export interface PublicConfigSnapshot {
  etag: string;
  generatedAt: string;
  settings: Record<string, unknown>;
  featureFlags: Record<string, boolean>;
}

export interface ReadOptions {
  /** STRONG skips both caches; use it where a stale value could cause harm. */
  consistency?: 'CACHED' | 'STRONG';
}

interface CacheEntry extends VersionedSetting {
  loadedAt: number;
}

const local = new Map<SettingKey, CacheEntry>();
const overrides = new Map<SettingKey, unknown>();
let seeding: Promise<unknown> | null = null;

// An older version must never overwrite a newer one (spec §10.4).
const SET_IF_NOT_OLDER = `
local current = redis.call('GET', KEYS[1])
if current then
  local ok, data = pcall(cjson.decode, current)
  if ok and data.version and tonumber(data.version) > tonumber(ARGV[2]) then return 0 end
end
redis.call('SET', KEYS[1], ARGV[1], 'EX', tonumber(ARGV[3]))
return 1
`;

/** A slow or unreachable Redis must not stall a read that PostgreSQL can answer. */
const tryRedis = async <T>(operation: () => Promise<T>): Promise<T | null> => {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      operation(),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), REDIS_TIMEOUT_MS);
      }),
    ]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
};

const readShared = async (key: SettingKey): Promise<VersionedSetting | null> => {
  const raw = await tryRedis(() => redis.get(settingRedisKey(key)));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { value?: unknown; version?: number };
    if (typeof parsed.version !== 'number') return null;
    if (settingValueProblem(settingDefinition(key), parsed.value) !== null) return null;
    return { value: parsed.value, version: parsed.version };
  } catch {
    return null;
  }
};

const writeShared = async (key: SettingKey, entry: VersionedSetting): Promise<void> => {
  const payload = JSON.stringify({
    value: entry.value,
    version: entry.version,
    valueType: settingDefinition(key).valueType,
    updatedAt: new Date().toISOString(),
  });
  await tryRedis(() =>
    redis.eval(SET_IF_NOT_OLDER, 1, settingRedisKey(key), payload, entry.version, L2_TTL_SECONDS),
  );
};

const unset = (key: SettingKey): AppError =>
  settingDefinition(key).isCritical ? ConfigErrors.unsetCritical(key) : ConfigErrors.notSet(key);

const findRow = (key: SettingKey) =>
  prisma.systemSetting.findUnique({
    where: { key },
    select: { value: true, version: true, isConfigured: true },
  });

/** A database that was migrated but never started (tests, first deploy) is seeded on first use. */
const ensureSeeded = async (): Promise<void> => {
  seeding ??= syncSystemSettings().finally(() => {
    seeding = null;
  });
  await seeding;
};

const readDatabase = async (key: SettingKey): Promise<VersionedSetting> => {
  let row = await findRow(key);
  if (!row) {
    await ensureSeeded();
    row = await findRow(key);
  }
  if (!row || !row.isConfigured) throw unset(key);
  const problem = settingValueProblem(settingDefinition(key), row.value);
  if (problem !== null) {
    console.error(`[config] Stored value of ${key} is invalid: ${problem}`);
    throw unset(key);
  }
  return { value: row.value, version: row.version };
};

const getVersioned = async (
  key: SettingKey,
  options: ReadOptions = {},
): Promise<VersionedSetting> => {
  const def = settingDefinition(key);
  if (!def) throw ConfigErrors.unknownKey(key);
  if (overrides.has(key)) return { value: overrides.get(key), version: -1 };

  const cached = local.get(key);
  const strong = options.consistency === 'STRONG';
  if (!strong) {
    if (cached && Date.now() - cached.loadedAt <= L1_TTL_MS) return cached;
    const shared = await readShared(key);
    if (shared) {
      local.set(key, { ...shared, loadedAt: Date.now() });
      return shared;
    }
  }

  try {
    const fresh = await readDatabase(key);
    local.set(key, { ...fresh, loadedAt: Date.now() });
    await writeShared(key, fresh);
    return fresh;
  } catch (error) {
    if (error instanceof AppError) {
      local.delete(key);
      throw error;
    }
    const age = cached ? Date.now() - cached.loadedAt : Number.POSITIVE_INFINITY;
    if (!strong && cached && def.maxStaleSeconds && age <= def.maxStaleSeconds * 1_000) {
      console.warn(`[config] Serving a stale value of ${key}; the database is unavailable`);
      return cached;
    }
    console.error(`[config] ${key} cannot be read:`, error instanceof Error ? error.message : error);
    throw def.isCritical ? ConfigErrors.unsetCritical(key) : ConfigErrors.unavailable(key);
  }
};

const getValue = async <T>(key: SettingKey, options?: ReadOptions): Promise<T> =>
  (await getVersioned(key, options)).value as T;

const buildPublicSnapshot = async (): Promise<PublicConfigSnapshot> => {
  const publicKeys = SETTING_KEYS.filter((key) => settingDefinition(key).isPublic === true);
  const read = () =>
    prisma.systemSetting.findMany({
      where: { key: { in: publicKeys }, isPublic: true, isActive: true },
      select: { key: true, value: true, isConfigured: true },
      orderBy: { key: 'asc' },
    });
  let rows = await read();
  if (rows.length < publicKeys.length) {
    await ensureSeeded();
    rows = await read();
  }

  const settings: Record<string, unknown> = {};
  for (const row of rows) {
    const def = settingDefinition(row.key as SettingKey);
    if (row.isConfigured && settingValueProblem(def, row.value) === null) {
      settings[row.key] = row.value;
    }
  }
  const etag = createHash('sha256').update(JSON.stringify(settings)).digest('hex').slice(0, 32);
  return { etag, generatedAt: new Date().toISOString(), settings, featureFlags: {} };
};

export const ConfigProvider = {
  getNumber: (key: KeyOfType<'INTEGER'>, options?: ReadOptions) => getValue<number>(key, options),
  getBoolean: (key: KeyOfType<'BOOLEAN'>, options?: ReadOptions) => getValue<boolean>(key, options),
  getString: (key: KeyOfType<'STRING' | 'ENUM'>, options?: ReadOptions) =>
    getValue<string>(key, options),
  getJson: <T>(key: KeyOfType<'JSON' | 'STRING_LIST'>, options?: ReadOptions) =>
    getValue<T>(key, options),
  getVersioned,

  async getPublicSnapshot(): Promise<PublicConfigSnapshot> {
    const raw = await tryRedis(() => redis.get(PUBLIC_SNAPSHOT_REDIS_KEY));
    if (raw) {
      try {
        return JSON.parse(raw) as PublicConfigSnapshot;
      } catch {
        // A corrupt entry is rebuilt below.
      }
    }
    const snapshot = await buildPublicSnapshot();
    await tryRedis(() =>
      redis.set(PUBLIC_SNAPSHOT_REDIS_KEY, JSON.stringify(snapshot), 'EX', SNAPSHOT_TTL_SECONDS),
    );
    return snapshot;
  },

  /** Call after a committed change: drops this instance's copy and the shared entries. */
  async invalidate(key: SettingKey): Promise<void> {
    local.delete(key);
    await tryRedis(() => redis.del(settingRedisKey(key), PUBLIC_SNAPSHOT_REDIS_KEY));
  },

  /** Drops this process's cached values. */
  clearLocalCache(): void {
    local.clear();
  },

  /** Test seam: pins a value in this process only. Refused in production. */
  setOverride(key: SettingKey, value: unknown): void {
    if (config.isProduction) throw new Error('Setting overrides are not available in production');
    const problem = settingValueProblem(settingDefinition(key), value);
    if (problem !== null) throw ConfigErrors.invalidValue(key, problem);
    overrides.set(key, value);
  },

  clearOverrides(): void {
    overrides.clear();
  },
};

/** Fails when a critical setting has no usable value (spec §5.6). Seeds missing rows first. */
export const validateCriticalSettings = async (): Promise<string[]> => {
  await syncSystemSettings();
  const rows = await prisma.systemSetting.findMany({
    where: { key: { in: SETTING_KEYS } },
    select: { key: true, value: true, isConfigured: true },
  });
  const byKey = new Map(rows.map((row) => [row.key, row]));
  return SETTING_KEYS.filter((key) => {
    const def = settingDefinition(key);
    const row = byKey.get(key);
    return def.isCritical && (!row?.isConfigured || settingValueProblem(def, row.value) !== null);
  });
};
