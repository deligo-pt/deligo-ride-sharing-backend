/**
 * Part 11, pre-enable hardening: a read-only summary of the reminder ledger for operators.
 *
 * Counts only, grouped by status, channel and the fixed machine codes the ledger stores. It selects
 * no user, owner, document, address or token, and writes nothing.
 */
import type {
  ExpiryReminderChannel,
  ExpiryReminderDeliveryStatus,
  PrismaClient,
} from '@prisma/client';
import { isInsideDeliveryWindow } from './expiry-reminder.date';
import { HOLD_CODES } from './expiry-reminder.retry';

export type ExpiryStatusDb = Pick<PrismaClient, 'expiryReminderDelivery'>;

export interface ExpiryReminderStatusGroup {
  status: ExpiryReminderDeliveryStatus;
  channel: ExpiryReminderChannel;
  outcomeCode: string | null;
  lastErrorCode: string | null;
  count: number;
}

export interface ExpiryReminderStatus {
  generatedAt: string;
  insideDeliveryWindow: boolean;
  total: number;
  byStatus: Partial<Record<ExpiryReminderDeliveryStatus, number>>;
  /** Deliverable now: waiting and due, or left behind by a dead worker. */
  dueNow: Partial<Record<ExpiryReminderChannel, number>>;
  /** FAILED or waiting to retry because of our provider configuration or quota. */
  providerConfigErrors: number;
  /** Waiting for that configuration to be fixed (given up after 72 hours). */
  onHold: number;
  /** A message that may or may not have been delivered. */
  unconfirmed: number;
  /** The part of `unconfirmed` given up because a resend was no longer safe. */
  idempotencyWindowExpired: number;
  groups: ExpiryReminderStatusGroup[];
}

export const summarizeExpiryReminderLedger = async (
  db: ExpiryStatusDb,
  now: Date,
): Promise<ExpiryReminderStatus> => {
  const grouped = await db.expiryReminderDelivery.groupBy({
    by: ['status', 'channel', 'outcomeCode', 'lastErrorCode'],
    _count: { _all: true },
    orderBy: [{ status: 'asc' }, { channel: 'asc' }],
  });
  const due = await db.expiryReminderDelivery.groupBy({
    by: ['channel'],
    where: {
      OR: [
        {
          status: { in: ['PENDING', 'RETRY_WAIT'] },
          OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }],
        },
        { status: 'SENDING', leaseUntil: { lte: now } },
      ],
    },
    _count: { _all: true },
    orderBy: [{ channel: 'asc' }],
  });

  const onHold = await db.expiryReminderDelivery.count({
    where: { status: 'RETRY_WAIT', holdStartedAt: { not: null } },
  });

  const summary: ExpiryReminderStatus = {
    generatedAt: now.toISOString(),
    insideDeliveryWindow: isInsideDeliveryWindow(now),
    total: 0,
    byStatus: {},
    dueNow: Object.fromEntries(due.map((row) => [row.channel, row._count._all])),
    providerConfigErrors: 0,
    onHold,
    unconfirmed: 0,
    idempotencyWindowExpired: 0,
    groups: [],
  };
  for (const { status, channel, outcomeCode, lastErrorCode, _count } of grouped) {
    const count = _count._all;
    summary.total += count;
    summary.byStatus[status] = (summary.byStatus[status] ?? 0) + count;
    if ((status === 'FAILED' || status === 'RETRY_WAIT') && HOLD_CODES.has(lastErrorCode ?? '')) {
      summary.providerConfigErrors += count;
    }
    if (outcomeCode === 'DELIVERY_UNCONFIRMED') {
      summary.unconfirmed += count;
      if (lastErrorCode === 'IDEMPOTENCY_WINDOW_EXPIRED') summary.idempotencyWindowExpired += count;
    }
    summary.groups.push({ status, channel, outcomeCode, lastErrorCode, count });
  }
  return summary;
};
