import type { AdminAuditAction } from '@prisma/client';
import type { TransactionClient } from '../../config/db';
import { AdminAuditService, validateAuditReason } from '../admin/admin-audit.service';
import { adminAuditContext, type AdminActionContext } from '../admin/admin-actor';

/** The `AdminAuditLog` entry of a KYC decision, written in the transaction that makes the change. */
export interface KycAuditEntry {
  eventType: string;
  action: AdminAuditAction;
  resourceType: 'USER_ACCOUNT' | 'DRIVER_KYC' | 'OPERATOR_LICENCE';
  resourceId: string;
  targetUserId: string;
  permissionCode: string;
  reason?: string | null;
  before?: unknown;
  after?: unknown;
}

export const recordKycAudit = async (
  tx: TransactionClient,
  actor: AdminActionContext,
  entry: KycAuditEntry,
): Promise<void> => {
  await AdminAuditService.record(tx, { ...adminAuditContext(actor), module: 'kyc', ...entry });
};

/**
 * For Tier 1 decisions, whose reason is already kept on the reviewed record: the audit log takes a
 * copy only when it holds no obvious personal data, rather than refusing the decision.
 */
export const auditableReason = (reason: string | null | undefined): string | null =>
  reason && validateAuditReason(reason) === null ? reason : null;
