import { NotificationType, Prisma } from '@prisma/client';
import { getMessaging } from 'firebase-admin/messaging';
import { firebaseApp } from '../../utils/firebase';
import prisma from '../../config/db';
import { sendBulkGateSms } from '../../utils/bulkgate';
import { isDevTestRecipient } from '../../utils/devTestRecipient';
import { Resend } from 'resend';
import type { RideStatusUpdatedPayload } from '../../sockets/socket.types';
import type { BroadcastNotificationInput, ListNotificationsQuery } from './notification.validation';
import type {
  BulkNotificationPayload,
  BulkResult,
  DispatchOptions,
  IoServer,
  NotificationChannel,
} from './notification.interface';
import {
  BROADCAST_ROLES,
  BULK_DB_CHUNK,
  DEFAULT_CHANNELS,
  FCM_BATCH_SIZE,
} from './notification.constant';
import { config } from '../../config';
import { callProvider } from '../../infrastructure/providers/provider.client';
import { NotFoundError } from '../../utils/errors';
import { redactContacts } from '../../utils/redact';
import { isInvalidTokenError } from './notification.fcm-error';

let _io: IoServer | null = null;

const getIo = (): IoServer | null => {
  return _io;
};

const userRoom = (userId: string): string => `user_${userId}`;

const rideRoom = (rideId: string): string => `ride_${rideId}`;

export const logNotificationFailure =
  (context: string) =>
  (err: unknown): void => {
    console.error(`[NOTIFICATION] ${context} failed:`, err);
  };

const serializePushData = (data?: Record<string, unknown>): Record<string, string> | undefined => {
  if (!data) return undefined;
  const entries = Object.entries(data)
    .filter(([, v]) => v !== undefined && v !== null)
    .map(
      ([k, v]) =>
        [k, typeof v === 'object' ? JSON.stringify(v) : String(v as string | number | boolean)] as [
          string,
          string,
        ],
    );
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
};

const escapeHtml = (value: string): string => {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
};

const persistInApp = async (
  opts: DispatchOptions,
): Promise<ReturnType<typeof prisma.notification.create>> => {
  return prisma.notification.create({
    data: {
      userId: opts.userId,
      title: opts.title,
      body: opts.message,
      type: opts.type,
      data: opts.data
        ? (JSON.parse(JSON.stringify(opts.data)) as Prisma.InputJsonValue)
        : undefined,
      isRead: false,
    },
  });
};

const emitNotification = (
  userId: string,
  id: string,
  payload: {
    title: string;
    message: string;
    type: NotificationType;
    data?: Record<string, unknown>;
  },
): void => {
  _io?.to(userRoom(userId)).emit('notification', {
    id,
    title: payload.title,
    message: payload.message,
    type: payload.type,
    data: payload.data ?? null,
    timestamp: new Date().toISOString(),
  });
};

const pushOverWebSocket = (opts: DispatchOptions, record: { id: string } | null): void => {
  if (!_io) {
    return;
  }

  emitNotification(opts.userId, record?.id ?? '', opts);
};

const PUSH_TIMEOUT_MS = 15_000;
const EMAIL_TIMEOUT_MS = 15_000;

/** Delivery options for a push that is worthless after `expiresAt`, such as a ride offer. */
const urgentDelivery = (expiresAt: Date) => ({
  android: { priority: 'high' as const, ttl: Math.max(0, expiresAt.getTime() - Date.now()) },
  apns: {
    headers: {
      'apns-priority': '10',
      'apns-expiration': String(Math.floor(expiresAt.getTime() / 1000)),
    },
  },
});

const sendPush = async (opts: DispatchOptions): Promise<void> => {
  const fid =
    opts.fid ??
    (
      await prisma.user.findUnique({
        where: { id: opts.userId },
        select: { fid: true },
      })
    )?.fid;

  if (!fid) {
    return;
  }

  try {
    await callProvider(
      { provider: 'FCM_PUSH', operation: 'send', timeoutMs: PUSH_TIMEOUT_MS },
      () =>
        getMessaging(firebaseApp).send({
          fid,
          notification: { title: opts.title, body: opts.message },
          data: serializePushData(opts.data),
          ...(opts.urgentUntil && urgentDelivery(opts.urgentUntil)),
        }),
    );
  } catch (err: unknown) {
    if (isInvalidTokenError(err)) {
      await prisma.user.updateMany({
        where: { id: opts.userId, fid },
        data: { fid: null },
      });
    } else {
      console.error(`[PUSH] Failed to send to userId=${opts.userId}:`, err);
    }
  }
};

const sendSMS = async (phone: string, message: string): Promise<void> => {
  await sendBulkGateSms(phone, message);
};

const sendEmail = async (to: string, subject: string, html: string): Promise<void> => {
  if (isDevTestRecipient(to)) {
    console.info(`[EMAIL SKIPPED – dev test address] → ${to} | ${subject}`);
    return;
  }

  const apiKey = config.resend.apiKey;
  const fromAddr = config.email.fromAddress;

  if (!apiKey) {
    console.warn(`[EMAIL] Resend is not configured — email not sent | subject=${subject}`);
    return;
  }

  try {
    const resend = new Resend(apiKey);
    await callProvider(
      { provider: 'RESEND_EMAIL', operation: 'send', timeoutMs: EMAIL_TIMEOUT_MS },
      async () => {
        const { error } = await resend.emails.send({ from: fromAddr, to, subject, html });
        if (error) throw Object.assign(new Error(error.message), { status: error.statusCode });
      },
    );
  } catch (err) {
    console.error('[EMAIL] ❌ Failed to send:', redactContacts((err as Error).message));
  }
};

const pushToUsers = async (
  userIds: string[],
  payload: BulkNotificationPayload,
  result: BulkResult,
): Promise<void> => {
  const users = await prisma.user.findMany({
    where: { id: { in: userIds }, fid: { not: null } },
    select: { fid: true },
  });
  const fids = users.map((u) => u.fid).filter((f): f is string => !!f);
  if (fids.length === 0) return;

  const deadFids: string[] = [];

  for (let i = 0; i < fids.length; i += FCM_BATCH_SIZE) {
    const batch = fids.slice(i, i + FCM_BATCH_SIZE);
    try {
      const response = await callProvider(
        { provider: 'FCM_PUSH', operation: 'multicast', timeoutMs: PUSH_TIMEOUT_MS },
        () =>
          getMessaging(firebaseApp).sendEachForMulticast({
            fids: batch,
            notification: { title: payload.title, body: payload.message },
            data: serializePushData(payload.data),
          }),
      );

      result.push.sent += response.successCount;
      result.push.failed += response.failureCount;
      response.responses.forEach((r, idx) => {
        if (!r.success && isInvalidTokenError(r.error)) deadFids.push(batch[idx]);
      });
    } catch (err) {
      result.push.failed += batch.length;
      console.error(`[PUSH] Multicast batch failed (${batch.length} devices):`, err);
    }
  }

  if (deadFids.length > 0) {
    const cleared = await prisma.user.updateMany({
      where: { fid: { in: deadFids } },
      data: { fid: null },
    });
    result.push.tokensCleared += cleared.count;
  }
};

const sendToUsers = async (
  userIds: string[],
  payload: BulkNotificationPayload,
  channels: NotificationChannel[] = DEFAULT_CHANNELS,
): Promise<BulkResult> => {
  const unique = [...new Set(userIds)];
  const result: BulkResult = {
    recipients: unique.length,
    inApp: 0,
    push: { sent: 0, failed: 0, tokensCleared: 0 },
  };

  const wantsSocket = channels.includes('WEBSOCKET');

  for (let i = 0; i < unique.length; i += BULK_DB_CHUNK) {
    const chunk = unique.slice(i, i + BULK_DB_CHUNK);
    const ids = new Map<string, string>();

    if (channels.includes('IN_APP')) {
      try {
        const rows = await prisma.notification.createManyAndReturn({
          data: chunk.map((userId) => ({
            userId,
            title: payload.title,
            body: payload.message,
            type: payload.type,
            data: payload.data
              ? (JSON.parse(JSON.stringify(payload.data)) as Prisma.InputJsonValue)
              : undefined,
            isRead: false,
          })),
          select: { id: true, userId: true },
        });
        rows.forEach((r) => ids.set(r.userId, r.id));
        result.inApp += rows.length;
      } catch (err) {
        console.error(`[NOTIFICATION] Bulk IN_APP insert failed (${chunk.length} users):`, err);
      }
    }

    if (wantsSocket && _io) {
      try {
        for (const userId of chunk) emitNotification(userId, ids.get(userId) ?? '', payload);
      } catch (err) {
        console.error('[NOTIFICATION] Bulk WebSocket emit failed:', err);
      }
    }

    if (channels.includes('PUSH')) {
      try {
        await pushToUsers(chunk, payload, result);
      } catch (err) {
        console.error('[NOTIFICATION] Bulk push failed:', err);
      }
    }
  }

  return result;
};

const setIo = (io: IoServer): void => {
  _io = io;
  console.info('✅ NotificationService: Socket.io server registered');
};

const dispatch = async (
  opts: DispatchOptions,
  channelsArg?: NotificationChannel[],
): Promise<void> => {
  const channels = channelsArg ?? opts.channels ?? DEFAULT_CHANNELS;
  const fail = (channel: string, err: unknown): void =>
    console.error(
      `[NOTIFICATION] ${channel} delivery failed | userId=${opts.userId} | ${opts.title}:`,
      err,
    );

  let record: { id: string } | null = null;

  if (channels.includes('IN_APP')) {
    try {
      record = await persistInApp(opts);
    } catch (err) {
      fail('IN_APP', err);
    }
  }

  if (channels.includes('WEBSOCKET')) {
    try {
      pushOverWebSocket(opts, record);
    } catch (err) {
      fail('WEBSOCKET', err);
    }
  }

  if (channels.includes('PUSH')) {
    try {
      await sendPush(opts);
    } catch (err) {
      fail('PUSH', err);
    }
  }

  if (channels.includes('SMS')) {
    try {
      const userForSms = await prisma.user.findUnique({
        where: { id: opts.userId },
        select: { phone: true },
      });
      if (userForSms?.phone) {
        await sendSMS(userForSms.phone, `${opts.title}: ${opts.message}`);
      }
    } catch (err) {
      fail('SMS', err);
    }
  }

  if (channels.includes('EMAIL')) {
    try {
      const userForEmail = await prisma.user.findUnique({
        where: { id: opts.userId },
        select: { email: true },
      });
      if (userForEmail?.email) {
        const html = opts.emailHtml ?? `<p>${escapeHtml(opts.message)}</p>`;
        await sendEmail(userForEmail.email, opts.title, html);
      }
    } catch (err) {
      fail('EMAIL', err);
    }
  }
};

const emitRideStatus = (payload: Omit<RideStatusUpdatedPayload, 'timestamp'>): void => {
  try {
    _io?.to(rideRoom(payload.rideId)).emit('ride_status_updated', {
      ...payload,
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    console.error(
      `[NOTIFICATION] ride_status_updated emit failed | rideId=${payload.rideId}:`,
      err,
    );
  }
};

const getInbox = async (userId: string, query: ListNotificationsQuery) => {
  const { page, limit, unread } = query;
  const skip = (page - 1) * limit;

  const where = {
    userId,

    ...(unread === 'true' && { isRead: false }),
  };

  const [notifications, total, unreadCount] = await prisma.$transaction([
    prisma.notification.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip,
      take: limit,
    }),
    prisma.notification.count({ where }),
    prisma.notification.count({ where: { userId, isRead: false } }),
  ]);

  return {
    notifications,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    },
    unreadCount,
  };
};

const markAsRead = async (userId: string, notificationId: string) => {
  const notification = await prisma.notification.findFirst({
    where: { id: notificationId, userId },
  });

  if (!notification) {
    throw new NotFoundError('Notification');
  }

  if (notification.isRead) {
    return notification;
  }

  return prisma.notification.update({
    where: { id: notification.id },
    data: { isRead: true, readAt: new Date() },
  });
};

const markAllAsRead = async (userId: string) => {
  const result = await prisma.notification.updateMany({
    where: { userId, isRead: false },
    data: { isRead: true, readAt: new Date() },
  });
  return { updatedCount: result.count };
};

const broadcastNotification = async (payload: BroadcastNotificationInput) => {
  const where: Prisma.UserWhereInput = {
    isDeleted: false,
    status: 'ACTIVE',
    role: payload.targetRole === 'ALL' ? { in: BROADCAST_ROLES } : payload.targetRole,
  };

  const recipientCount = await prisma.user.count({ where });

  void deliverBroadcast(where, payload).catch(logNotificationFailure('broadcast'));

  return { success: true, targetRole: payload.targetRole, recipientCount, status: 'PROCESSING' };
};

const deliverBroadcast = async (
  where: Prisma.UserWhereInput,
  payload: BroadcastNotificationInput,
): Promise<void> => {
  let cursor: string | undefined;
  let recipients = 0;
  let inApp = 0;
  let pushSent = 0;
  let pushFailed = 0;

  for (;;) {
    const page = await prisma.user.findMany({
      where,
      select: { id: true },
      orderBy: { id: 'asc' },
      take: BULK_DB_CHUNK,
      ...(cursor && { cursor: { id: cursor }, skip: 1 }),
    });
    if (page.length === 0) break;

    const result = await sendToUsers(
      page.map((u) => u.id),
      { type: 'SYSTEM', title: payload.title, message: payload.message },
    );
    recipients += result.recipients;
    inApp += result.inApp;
    pushSent += result.push.sent;
    pushFailed += result.push.failed;

    cursor = page[page.length - 1].id;
    if (page.length < BULK_DB_CHUNK) break;
  }

  console.info(
    `[NOTIFICATION] Broadcast done | role=${payload.targetRole} recipients=${recipients} inApp=${inApp} push=${pushSent} ok/${pushFailed} failed`,
  );
};

export const NotificationService = {
  setIo,
  dispatch,

  sendToUsers,
  emitRideStatus,

  sendSMS,
  sendEmail,

  getIo,
  getInbox,
  markAsRead,
  markAllAsRead,
  broadcastNotification,
};

export { NotificationType };
