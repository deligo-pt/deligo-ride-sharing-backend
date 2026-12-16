import type { ExtendedPrismaClient } from '../../src/config/db';

/**
 * Audit entries are append-only and keep the accounts they name, so a suite's cleanup deletes only
 * the others. Returns those of `userIds` that no audit entry mentions.
 */
export const withoutAuditedUsers = async (
  prisma: ExtendedPrismaClient,
  userIds: string[],
): Promise<string[]> => {
  const audited = await prisma.adminAuditLog.findMany({
    where: { OR: [{ actorUserId: { in: userIds } }, { targetUserId: { in: userIds } }] },
    select: { actorUserId: true, targetUserId: true },
  });
  const kept = new Set(audited.flatMap((entry) => [entry.actorUserId, entry.targetUserId]));
  return userIds.filter((id) => !kept.has(id));
};
