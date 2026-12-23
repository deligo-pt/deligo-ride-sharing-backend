import type { NotificationType } from '@prisma/client';
import type { Server as SocketIoServer } from 'socket.io';
import type {
  ClientToServerEvents,
  ServerToClientEvents,
  SocketData,
} from '../../sockets/socket.types';
import type { NOTIFICATION_CHANNELS } from './notification.constant';

export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number];

export interface BulkNotificationPayload {
  title: string;
  message: string;
  type: NotificationType;
  data?: Record<string, unknown>;
}

export interface DispatchOptions {
  userId: string;
  title: string;
  message: string;
  type: NotificationType;
  channels?: NotificationChannel[];
  data?: Record<string, unknown>;
  emailHtml?: string;
  /** Push to this FID instead of the stored one, for a notice about access being removed. */
  fid?: string | null;
  /** Sends the push at high priority and drops it if it cannot be delivered by this time. */
  urgentUntil?: Date;
}

export type IoServer = SocketIoServer<
  ClientToServerEvents,
  ServerToClientEvents,
  Record<string, never>,
  SocketData
>;

export interface BulkResult {
  recipients: number;
  inApp: number;
  push: { sent: number; failed: number; tokensCleared: number };
}
