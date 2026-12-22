import type { FleetManagerPermission } from '@prisma/client';
import prisma from '../../config/db';
import { NotificationService, logNotificationFailure } from '../notification/notification.service';

/** Sent after commit and never awaited: a failed notification cannot affect money (§24). */

const send = async (
  userIds: string[],
  title: string,
  message: string,
  data: Record<string, unknown>,
): Promise<void> => {
  if (userIds.length > 0) {
    await NotificationService.sendToUsers(userIds, { title, message, type: 'PAYMENT', data });
  }
};

export const notifyDriver = (
  driverId: string,
  title: string,
  message: string,
  data: Record<string, unknown>,
): void => {
  void prisma.driverProfile
    .findUnique({ where: { id: driverId }, select: { userId: true } })
    .then((driver) => send(driver?.userId ? [driver.userId] : [], title, message, data))
    .catch(logNotificationFailure('driver finance'));
};

/** The Operator's owner and the active Fleet Managers holding `permission`. */
export const notifyOperator = (
  operatorId: string | null,
  permission: FleetManagerPermission,
  title: string,
  message: string,
  data: Record<string, unknown>,
): void => {
  if (!operatorId) return;
  void prisma.tvdeOperator
    .findUnique({
      where: { id: operatorId },
      select: {
        userId: true,
        members: {
          where: { status: 'ACTIVE', permissions: { has: permission } },
          select: { userId: true },
        },
      },
    })
    .then((operator) =>
      send(
        [operator?.userId, ...(operator?.members ?? []).map((member) => member.userId)].filter(
          (id): id is string => Boolean(id),
        ),
        title,
        message,
        data,
      ),
    )
    .catch(logNotificationFailure('operator finance'));
};
