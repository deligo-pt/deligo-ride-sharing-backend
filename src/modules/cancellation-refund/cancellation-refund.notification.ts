import type { Refund } from '@prisma/client';
import prisma from '../../config/db';
import { toFixedMoney } from '../../utils/money';
import { NotificationService, logNotificationFailure } from '../notification/notification.service';
import { notifyFinanceAdmins } from '../operator-finance/operator-finance.notification';
import { PERMISSION } from './cancellation-refund.constant';

/**
 * §24. Sent after commit and never awaited: a failed notification changes no cancellation or refund.
 * Messages carry no internal note, provider answer or administrator name.
 */

export const notifyUsers = (
  userIds: Array<string | null | undefined>,
  title: string,
  message: string,
  data: Record<string, unknown>,
): void => {
  const recipients = userIds.filter((id): id is string => Boolean(id));
  if (recipients.length === 0) return;
  void NotificationService.sendToUsers(recipients, {
    title,
    message,
    type: 'RIDE_UPDATE',
    data,
  }).catch(logNotificationFailure('cancellation and refund'));
};

export const notifyAdmins = (
  permissionCode: string,
  title: string,
  message: string,
  data: Record<string, unknown> = {},
): void => notifyFinanceAdmins(permissionCode, title, message, data);

/** The two people of a Ride, by user id. */
export const ridePeople = async (
  rideId: string,
): Promise<{ customer: string | null; driver: string | null }> => {
  const ride = await prisma.ride.findUnique({
    where: { id: rideId },
    select: {
      customerProfile: { select: { userId: true } },
      driverProfile: { select: { userId: true } },
    },
  });
  return {
    customer: ride?.customerProfile.userId ?? null,
    driver: ride?.driverProfile?.userId ?? null,
  };
};

const REFUND_MESSAGES: Record<string, { title: string; text: string }> = {
  AWAITING_APPROVAL: { title: 'Refund request received', text: 'is being reviewed' },
  APPROVED: { title: 'Refund approved', text: 'was approved' },
  REJECTED: { title: 'Refund not approved', text: 'was not approved' },
  PROCESSING: { title: 'Refund processing', text: 'is on its way' },
  SUCCEEDED: { title: 'Refund completed', text: 'was completed' },
  FAILED: { title: 'Refund failed', text: 'could not be completed. Our team will look into it' },
  REQUIRES_REVIEW: { title: 'Refund under review', text: 'is being checked with the provider' },
  CANCELLED: { title: 'Refund cancelled', text: 'was cancelled' },
};

/** What the Customer is told now. An unapproved refund is described by its approval. */
export const refundNoticeState = (
  refund: Pick<Refund, 'refundStatus' | 'approvalStatus'>,
): string => {
  if (refund.approvalStatus === 'REJECTED') return 'REJECTED';
  if (refund.refundStatus !== 'PENDING') return refund.refundStatus;
  return refund.approvalStatus === 'NOT_REQUIRED' ? 'PENDING' : refund.approvalStatus;
};

/**
 * Tells the Customer about the current state once. The claim makes it safe to call after every change
 * and again from the maintenance job, which covers a process that stopped in between.
 */
export const announceRefundNow = async (refundId: string): Promise<boolean> => {
  const refund = await prisma.refund.findUnique({
    where: { id: refundId },
    include: { customer: { select: { userId: true } } },
  });
  if (!refund) return false;
  const state = refundNoticeState(refund);
  const message = REFUND_MESSAGES[state];
  if (!message) return false;
  const { count } = await prisma.refund.updateMany({
    where: {
      id: refundId,
      version: refund.version,
      OR: [{ notifiedStatus: null }, { notifiedStatus: { not: state } }],
    },
    data: { notifiedStatus: state },
  });
  if (count === 0) return false;
  const data = { refundId, refundReference: refund.refundReference, rideId: refund.rideId, state };
  notifyUsers(
    [refund.customer.userId],
    message.title,
    `Your refund ${refund.refundReference} of €${toFixedMoney(refund.refundAmount)} ${message.text}.`,
    data,
  );
  if (state === 'FAILED' || state === 'REQUIRES_REVIEW') {
    notifyAdmins(
      PERMISSION.REFUND_VIEW,
      state === 'FAILED' ? 'Refund failed' : 'Refund result uncertain',
      `Refund ${refund.refundReference} needs attention.`,
      data,
    );
  }
  return true;
};

/** The fire-and-forget form used after a commit. */
export const announceRefund = (refundId: string): void => {
  void announceRefundNow(refundId).catch(logNotificationFailure('refund'));
};
