import type { ExtendedPrismaClient } from '../../config/db';
import {
  AdminPermissionRegistryError,
  validateAdminPermissionRegistry,
} from './admin-permission.registry';
import { AdminAuditService } from './admin-audit.service';

/**
 * Startup step for the admin access-control primitives (Admin spec 4.4, 6.8):
 *   1. validate the permission catalogue and every route's declared code, and upsert the catalogue into
 *      `permissions`. An unregistered code, or (strict) an unclassified one in the database, stops the
 *      process: the server must not run with a permission it cannot classify.
 *   2. make sure the audit partitions for the coming months exist. A failure here only logs: the
 *      default partition still accepts the rows.
 *
 * `strict` is true in production. (The environment has only development, test and production, so there
 * is no separate staging value to include.)
 */
export const initializeAdminAccessControl = async (
  db: ExtendedPrismaClient,
  options: { strict: boolean },
): Promise<void> => {
  try {
    const report = await validateAdminPermissionRegistry(db, {
      strict: options.strict,
      warn: (message) => console.warn(`[AdminAccess] ${message}`),
    });
    console.info(
      `✅ Admin permissions registered (${report.sync.total} codes, ${report.sync.created} new, ${report.sync.updated} updated)`,
    );
  } catch (err) {
    if (err instanceof AdminPermissionRegistryError) {
      console.error(`❌ ${err.message}`);
      process.exit(1);
    }
    throw err;
  }

  await AdminAuditService.ensurePartitions(db);
};
