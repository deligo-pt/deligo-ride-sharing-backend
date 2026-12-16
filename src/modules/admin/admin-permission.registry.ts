import type { TransactionClient } from '../../config/db';
import {
  ADMIN_PERMISSION_CATALOGUE,
  type AdminPermissionDefinition,
  type AdminPermissionTier,
} from './admin-permission-catalogue';

/**
 * Registry and startup validation of `admin:*` permission codes (Admin & Super Admin spec 4.4,
 * Authentication spec 6.6).
 *
 *  - The catalogue (admin-permission-catalogue.ts) is the single declaration of every code and its
 *    risk metadata. `Permission` rows in the database mirror it and keep only `isSensitive`.
 *  - A route that names an `admin:*` code that is not in the catalogue fails when the route is built,
 *    which happens while the application loads, so it can never reach a running server.
 *  - A code that exists in the database but not in the catalogue is "unclassified": it is treated as
 *    Tier 3 and SUPER_ADMIN-only (fail safe), can be granted to nobody, and in production it also fails
 *    the startup check.
 */

/** `admin:<resource>:<action>`: lowercase, hyphenated words, exactly three segments, no wildcard. */
export const ADMIN_PERMISSION_CODE_PATTERN =
  /^admin:[a-z][a-z0-9]*(?:-[a-z0-9]+)*:[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

export class AdminPermissionRegistryError extends Error {
  public readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(`Admin permission registry is invalid:\n - ${problems.join('\n - ')}`);
    this.name = 'AdminPermissionRegistryError';
    this.problems = problems;
  }
}

/** What the system assumes about a code it has never classified. */
export interface EffectivePermissionRisk {
  readonly code: string;
  readonly tier: AdminPermissionTier;
  readonly superAdminOnly: boolean;
  readonly unclassified: boolean;
  readonly definition: AdminPermissionDefinition | null;
}

const byCode = new Map<string, AdminPermissionDefinition>(
  ADMIN_PERMISSION_CATALOGUE.map((definition) => [definition.code, definition]),
);

export const getAdminPermissionDefinition = (code: string): AdminPermissionDefinition | undefined =>
  byCode.get(code);

export const isRegisteredAdminPermission = (code: string): boolean => byCode.has(code);

export const listAdminPermissionDefinitions = (): readonly AdminPermissionDefinition[] =>
  ADMIN_PERMISSION_CATALOGUE;

/** Tier and SA flag for any code; an unknown one is Tier 3 and SUPER_ADMIN-only. */
export const getEffectivePermissionRisk = (code: string): EffectivePermissionRisk => {
  const definition = byCode.get(code);
  if (!definition) {
    return { code, tier: 'T3', superAdminOnly: true, unclassified: true, definition: null };
  }
  return {
    code,
    tier: definition.tier,
    superAdminOnly: definition.superAdminOnly,
    unclassified: false,
    definition,
  };
};

/** `Permission.isSensitive` is true for every Tier 2 and Tier 3 code. */
export const isSensitivePermission = (
  definition: Pick<AdminPermissionDefinition, 'tier'>,
): boolean => definition.tier !== 'T1';

export const splitPermissionCode = (
  code: string,
): { domain: string; resource: string; action: string } => {
  const [domain, resource, action] = code.split(':');
  return { domain, resource, action };
};

/** Problems with the catalogue itself. Empty means it is well formed. */
export const validateCatalogue = (
  definitions: readonly AdminPermissionDefinition[] = ADMIN_PERMISSION_CATALOGUE,
): string[] => {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const definition of definitions) {
    if (!ADMIN_PERMISSION_CODE_PATTERN.test(definition.code)) {
      problems.push(`${definition.code}: not of the form admin:<resource>:<action>`);
    }
    if (seen.has(definition.code)) {
      problems.push(`${definition.code}: declared twice`);
    }
    seen.add(definition.code);
    if (!definition.purpose.trim()) {
      problems.push(`${definition.code}: no purpose`);
    }
    // A SUPER_ADMIN-only code is held by implicit authority; naming a maker-checker type for a code
    // an ADMIN could never hold is fine, but an SA code at Tier 1 would be an unexplained exception.
    if (definition.superAdminOnly && definition.tier === 'T1' && definition.dataAccessLog) {
      problems.push(`${definition.code}: Tier 1 cannot carry a data-access mark`);
    }
    if (definition.tier === 'T1' && definition.stepUp.length > 0) {
      problems.push(`${definition.code}: Tier 1 cannot demand a step-up (spec 4.3)`);
    }
    // Tier 3 needs a step-up scope, with one specified exception: a checker code whose scope is that
    // of the change it decides (`admin:setting:approve`, "scope of the underlying change").
    if (
      definition.tier === 'T3' &&
      definition.stepUp.length === 0 &&
      !/underlying change/i.test(definition.gate)
    ) {
      problems.push(`${definition.code}: Tier 3 must name a step-up scope`);
    }
  }
  return problems;
};

/** Codes named by routes that are already built. Filled by `declareAdminPermissionUsage`. */
const declaredByRoutes = new Map<string, string>();

/**
 * Called when a route (or any guard) names an admin permission. An unregistered code throws at once:
 * a typo then fails the application's start instead of silently locking the route or, worse, being
 * satisfied by nothing.
 */
export const declareAdminPermissionUsage = (code: string, where = 'unknown route'): void => {
  if (!isRegisteredAdminPermission(code)) {
    throw new AdminPermissionRegistryError([
      `${where} requires "${code}", which is not in the admin permission catalogue`,
    ]);
  }
  if (!declaredByRoutes.has(code)) declaredByRoutes.set(code, where);
};

export const getDeclaredAdminPermissionUsage = (): ReadonlyMap<string, string> => declaredByRoutes;

/** Test hook: forget route declarations. */
export const resetDeclaredAdminPermissionUsage = (): void => declaredByRoutes.clear();

type Db = Pick<TransactionClient, 'permission'>;

export interface PermissionSyncResult {
  created: number;
  updated: number;
  /** Catalogue size. */
  total: number;
}

/**
 * Upserts the catalogue into `permissions` (spec: "A startup step upserts them"). Idempotent. A row
 * keeps its `isActive` (codes are deactivated by an operator decision, never by this step); the code
 * parts, scope, description and `isSensitive` follow the catalogue.
 */
export const syncAdminPermissions = async (
  db: Db,
  definitions: readonly AdminPermissionDefinition[] = ADMIN_PERMISSION_CATALOGUE,
): Promise<PermissionSyncResult> => {
  const existing = await db.permission.findMany({
    where: { code: { in: definitions.map((d) => d.code) } },
    select: { code: true, description: true, isSensitive: true, scopeType: true },
  });
  const known = new Map(existing.map((row) => [row.code, row]));

  let created = 0;
  let updated = 0;
  for (const definition of definitions) {
    const { domain, resource, action } = splitPermissionCode(definition.code);
    const data = {
      domain,
      resource,
      action,
      scopeType: 'PLATFORM' as const,
      isSensitive: isSensitivePermission(definition),
      description: definition.purpose,
    };
    const row = known.get(definition.code);
    if (!row) {
      await db.permission.create({ data: { code: definition.code, ...data } });
      created += 1;
    } else if (
      row.description !== data.description ||
      row.isSensitive !== data.isSensitive ||
      row.scopeType !== data.scopeType
    ) {
      await db.permission.update({ where: { code: definition.code }, data });
      updated += 1;
    }
  }
  return { created, updated, total: definitions.length };
};

export interface AdminPermissionStartupReport {
  sync: PermissionSyncResult;
  /** Active `admin:*` rows the catalogue does not know. */
  unclassified: string[];
  /** Codes named by routes, each with the first place that named it. */
  declaredByRoutes: number;
}

export interface AdminPermissionStartupOptions {
  /** Fail on unclassified database codes. Production behaviour; development only warns. */
  strict: boolean;
  warn?: (message: string) => void;
}

/**
 * Startup check. Throws `AdminPermissionRegistryError` when the catalogue is malformed, when a route
 * names an unregistered code, or (strict) when the database holds an active `admin:*` code the
 * catalogue has not classified.
 */
export const validateAdminPermissionRegistry = async (
  db: Db,
  options: AdminPermissionStartupOptions,
): Promise<AdminPermissionStartupReport> => {
  const problems = validateCatalogue();

  for (const [code, where] of declaredByRoutes) {
    if (!isRegisteredAdminPermission(code)) {
      problems.push(`${where} requires "${code}", which is not in the admin permission catalogue`);
    }
  }
  if (problems.length > 0) throw new AdminPermissionRegistryError(problems);

  const sync = await syncAdminPermissions(db);

  const rows = await db.permission.findMany({
    where: { domain: 'admin', isActive: true },
    select: { code: true },
  });
  const unclassified = rows.map((row) => row.code).filter((code) => !byCode.has(code));

  if (unclassified.length > 0) {
    const message = `Unclassified admin permission code(s) are treated as Tier 3 and SUPER_ADMIN-only: ${unclassified.join(', ')}`;
    if (options.strict) {
      throw new AdminPermissionRegistryError([message]);
    }
    options.warn?.(message);
  }

  return { sync, unclassified, declaredByRoutes: declaredByRoutes.size };
};
