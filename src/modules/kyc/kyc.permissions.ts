import type { Request } from 'express';
import prisma from '../../config/db';

/** The account actions of KYC review apply to Drivers and Operators, each with its own code. */
const byTargetRole = (codes: { driver: string; operator: string }) => ({
  declared: [codes.driver, codes.operator],
  /** Null for any other target; the handler then answers 400 / 404. */
  pick: async (req: Request): Promise<string | null> => {
    const userId = req.params.id;
    if (typeof userId !== 'string') return null;
    const target = await prisma.user.findUnique({ where: { id: userId }, select: { role: true } });
    if (target?.role === 'DRIVER') return codes.driver;
    if (target?.role === 'TVDE_OPERATOR') return codes.operator;
    return null;
  },
});

export const KycPermissions = {
  accept: byTargetRole({
    driver: 'admin:driver-document:verify',
    operator: 'admin:operator:approve',
  }),
  reject: byTargetRole({
    driver: 'admin:driver-document:verify',
    operator: 'admin:operator:reject',
  }),
  block: byTargetRole({ driver: 'admin:driver:suspend', operator: 'admin:operator:suspend' }),
  unblock: byTargetRole({
    driver: 'admin:driver:reactivate',
    operator: 'admin:operator:reactivate',
  }),
};
