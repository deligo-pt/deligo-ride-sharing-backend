import type { OperatorAuditAction, Prisma } from '@prisma/client';
import type { TransactionClient } from '../../config/db';

/**
 * Appends one Operator audit row. Always call it with the transaction that makes the change, so an
 * action and its audit entry are committed together or not at all.
 */
export const writeOperatorAudit = async (
  tx: TransactionClient,
  entry: {
    tvdeOperatorId: string;
    action: OperatorAuditAction;
    actorId: string;
    actorRole: string;
    metadata: Prisma.InputJsonValue;
  },
): Promise<void> => {
  await tx.operatorAuditLog.create({ data: entry });
};
