import type { TransactionClient } from '../../config/db';
import prisma from '../../config/db';
import { NotFoundError } from '../../utils/errors';
import {
  asCustomerId,
  asDriverId,
  asUserId,
  type CustomerId,
  type DriverId,
  type UserId,
} from '../../types/identity';

type Db = typeof prisma | TransactionClient;

export const DriverIdentity = {
  async driverIdForUser(userId: string, db: Db = prisma): Promise<DriverId | null> {
    const profile = await db.driverProfile.findUnique({
      where: { userId },
      select: { id: true },
    });
    return profile ? asDriverId(profile.id) : null;
  },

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
    return new Map(rows.map((row) => [asUserId(driverUserId(row)), asDriverId(row.id)]));
  },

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
      const { userId } = row;
      if (userId) result.set(asDriverId(row.id), asUserId(userId));
    }
    return result;
  },
};

export const CustomerIdentity = {
  async customerIdForUser(userId: string, db: Db = prisma): Promise<CustomerId | null> {
    const profile = await db.customerProfile.findUnique({
      where: { userId },
      select: { id: true },
    });
    return profile ? asCustomerId(profile.id) : null;
  },
};

/**
 * `Driver.userId` is null only while an invited Driver has no account (ADR-002). Such a Driver has no
 * association, assignment, ride, offer or document, so code that reaches a Driver through one of those
 * may require the account. Reads over all Drivers must filter or tolerate the null instead.
 */
export const driverUserId = (driver: { userId: string | null }): string => {
  if (!driver.userId) throw new NotFoundError('Driver account');
  return driver.userId;
};

export const driverUser = <T>(driver: { user: T | null }): T => {
  if (!driver.user) throw new NotFoundError('Driver account');
  return driver.user;
};
