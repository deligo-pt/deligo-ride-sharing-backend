import { randomUUID } from 'node:crypto';
import prisma from '../../src/config/db';
import { syncAdminPermissions } from '../../src/modules/admin/admin-permission.registry';
import { ADMIN_PERMISSION_CATALOGUE } from '../../src/modules/admin/admin-permission-catalogue';

/**
 * The ADMIN role alone grants nothing, so a test whose ADMIN acts on admin routes must grant it
 * the codes. Rows are written directly: the grant service refuses Tier 3 codes until approval
 * requests exist. Without `codes`, grants everything an ADMIN may hold.
 */
export async function grantAdminPermissions(userId: string, codes?: string[]): Promise<void> {
  await syncAdminPermissions(prisma, ADMIN_PERMISSION_CATALOGUE);
  const wanted =
    codes ?? ADMIN_PERMISSION_CATALOGUE.filter((d) => !d.superAdminOnly).map((d) => d.code);
  const permissions = await prisma.permission.findMany({
    where: { code: { in: wanted } },
    select: { id: true },
  });

  // The grantor cannot be the holder: deleting the holder must still cascade cleanly.
  const grantor = await prisma.user.create({
    data: {
      email: `permission-grantor-${randomUUID()}@deligo.test`,
      role: 'CUSTOMER',
      status: 'ACTIVE',
      referralCode: `PG${randomUUID().replace(/-/g, '').slice(0, 10)}`.toUpperCase(),
    },
  });

  await prisma.userPermission.createMany({
    data: permissions.map((permission) => ({
      userId,
      permissionId: permission.id,
      scopeType: 'PLATFORM' as const,
      scopeKey: 'PLATFORM',
      grantedByUserId: grantor.id,
    })),
    skipDuplicates: true,
  });
}
