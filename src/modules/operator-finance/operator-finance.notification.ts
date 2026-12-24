import type { OperatorSettlement, OperatorSettlementStatus } from '@prisma/client';
import prisma from '../../config/db';
import { toFixedMoney } from '../../utils/money';
import { redis } from '../../utils/redis';
import { notifyOperator } from '../earning/earning.notification';
import { NotificationService, logNotificationFailure } from '../notification/notification.service';

/** Sent after commit and never awaited: a failed notification cannot affect money (§25). */

export const notifyOperatorFinance = (
  operatorId: string,
  title: string,
  message: string,
  data: Record<string, unknown> = {},
): void => notifyOperator(operatorId, 'OPERATOR_FINANCE_VIEW', title, message, data);

/** Every SUPER_ADMIN, and the administrators holding `permissionCode`. */
export const notifyFinanceAdmins = (
  permissionCode: string,
  title: string,
  message: string,
  data: Record<string, unknown> = {},
): void => {
  void prisma.user
    .findMany({
      where: {
        status: 'ACTIVE',
        isDeleted: false,
        OR: [
          { role: 'SUPER_ADMIN' },
          {
            role: 'ADMIN',
            permissions: {
              some: { revokedAt: null, permission: { code: permissionCode, isActive: true } },
            },
          },
        ],
      },
      select: { id: true },
    })
    .then((admins) =>
      admins.length === 0
        ? undefined
        : NotificationService.sendToUsers(
            admins.map((admin) => admin.id),
            { title, message, type: 'SYSTEM', data },
          ),
    )
    .catch(logNotificationFailure('operator finance administrators'));
};

const SETTLEMENT_MESSAGES: Partial<
  Record<OperatorSettlementStatus, { title: string; text: string }>
> = {
  PENDING_REVIEW: { title: 'Settlement request generated', text: 'is waiting for approval' },
  APPROVED: { title: 'Settlement approved', text: 'was approved' },
  REJECTED: { title: 'Settlement rejected', text: 'was rejected. The amount is available again' },
  CANCELLED: {
    title: 'Settlement cancelled',
    text: 'was cancelled. The amount is available again',
  },
  PROCESSING: { title: 'Settlement processing', text: 'is being transferred' },
  SUCCEEDED: { title: 'Settlement completed', text: 'was transferred' },
  FAILED: { title: 'Settlement failed', text: 'failed. The amount is available again' },
  REQUIRES_REVIEW: { title: 'Settlement under review', text: 'is being confirmed with the bank' },
};

/**
 * Tells the Operator about the current status once. The claim makes it safe to call after every
 * change and again from the maintenance job, which covers a process that stopped in between.
 */
export const announceSettlement = async (
  settlement: Pick<OperatorSettlement, 'id'>,
): Promise<boolean> => {
  const current = await prisma.operatorSettlement.findUnique({ where: { id: settlement.id } });
  const status = current?.settlementStatus;
  const message = status && SETTLEMENT_MESSAGES[status];
  if (!current || !status || !message) return false;
  const claimed = await prisma.operatorSettlement.updateMany({
    where: {
      id: current.id,
      settlementStatus: status,
      OR: [{ notifiedStatus: null }, { notifiedStatus: { not: status } }],
    },
    data: { notifiedStatus: status },
  });
  if (claimed.count === 0) return false;
  const reference = current.settlementReference;
  const data = { settlementId: current.id, settlementReference: reference, status };
  notifyOperator(
    current.operatorId,
    'OPERATOR_SETTLEMENT_VIEW',
    message.title,
    `Settlement ${reference} of €${toFixedMoney(current.settlementAmount)} ${message.text}.`,
    data,
  );
  if (status === 'FAILED' || status === 'REQUIRES_REVIEW') {
    notifyFinanceAdmins(
      'admin:settlement:view',
      status === 'FAILED' ? 'Operator settlement failed' : 'Operator settlement uncertain',
      `Settlement ${reference} needs attention.`,
      data,
    );
  }
  return true;
};

/** The fire-and-forget form used after a commit. */
export const announce = (settlement: Pick<OperatorSettlement, 'id'>): void => {
  void announceSettlement(settlement).catch(logNotificationFailure('operator settlement'));
};

const DENIED_NOTICE_SECONDS = 3600;

/** At most one notice per user and hour, so a refused caller cannot flood the administrators. */
export const notifyDeniedFinancialAction = (userId: string, action: string): void => {
  void redis
    .set(`operator-finance:denied:${userId}`, '1', 'EX', DENIED_NOTICE_SECONDS, 'NX')
    .then((first) => {
      if (first !== 'OK') return;
      notifyFinanceAdmins(
        'admin:operator-finance:view',
        'Unauthorized financial action refused',
        `A user was refused ${action}.`,
        { userId, action },
      );
    })
    .catch(logNotificationFailure('denied financial action'));
};
