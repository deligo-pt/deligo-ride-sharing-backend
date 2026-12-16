import type { TransactionClient } from '../../config/db';
import prisma from '../../config/db';
import {
  asCustomerId,
  asDriverId,
  asUserId,
  type CustomerId,
  type DriverId,
  type UserId,
} from '../../types/identity';

type Db = typeof prisma | TransactionClient;

/**
 * Translates between the account (`User.id`) and the role profiles (`DriverProfile.id`,
 * `CustomerProfile.id`). It is the one place that does so, so a consumer never guesses which
 * identifier it was handed (ADR-001, ADR-002).
 *
 * Every function is read-only and tolerates unknown ids: an id that does not resolve is simply
 * absent from the result.
 */
export const DriverIdentity = {
  /** `DriverProfile.id` for an account, or null when the account has no Driver profile. */
  async driverIdForUser(userId: string, db: Db = prisma): Promise<DriverId | null> {
    const profile = await db.driverProfile.findUnique({
      where: { userId },
      select: { id: true },
    });
    return profile ? asDriverId(profile.id) : null;
  },

  /** `userId -> driverId` for every account that has a Driver profile. */
  async driverIdsForUsers(
    userIds: readonly string[],
    db: Db = prisma,
  ): Promise<Map<UserId, DriverId>> {
    const ids = [...new Set(userIds)];
    if (ids.length === 0) return new Map();
    const rows = await db.driverProfile.findMany({
      where: { userId: { in: ids } },
      select: { id: true, userId: true },
    });
    return new Map(rows.map((row) => [asUserId(row.userId), asDriverId(row.id)]));
  },

  /**
   * `driverId -> userId`. A Driver without a login has no account to dispatch to (ADR-002: it is
   * never a dispatch candidate), so it never appears in the result.
   */
  async userIdsForDrivers(
    driverIds: readonly string[],
    db: Db = prisma,
  ): Promise<Map<DriverId, UserId>> {
    const ids = [...new Set(driverIds)];
    if (ids.length === 0) return new Map();
    const rows = await db.driverProfile.findMany({
      where: { id: { in: ids } },
      select: { id: true, userId: true },
    });
    const result = new Map<DriverId, UserId>();
    for (const row of rows) {
      // `userId` is non-nullable today; M6 makes it nullable (ADR-002), hence the guard.
      const userId = row.userId as string | null;
      if (userId) result.set(asDriverId(row.id), asUserId(userId));
    }
    return result;
  },
};

export const CustomerIdentity = {
  /** `CustomerProfile.id` for an account, or null when the account has no Customer profile. */
  async customerIdForUser(userId: string, db: Db = prisma): Promise<CustomerId | null> {
    const profile = await db.customerProfile.findUnique({
      where: { userId },
      select: { id: true },
    });
    return profile ? asCustomerId(profile.id) : null;
  },
};
