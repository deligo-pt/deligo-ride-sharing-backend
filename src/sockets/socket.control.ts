import { NotificationService } from '../modules/notification/notification.service';

export const userRoom = (userId: string): string => `user_${userId}`;
export const sessionRoom = (sessionId: string): string => `session_${sessionId}`;
export const driverDispatchRoom = (driverProfileId: string): string =>
  `driver_dispatch_${driverProfileId}`;

export function disconnectSessionSockets(sessionId: string): void {
  NotificationService.getIo()?.in(sessionRoom(sessionId)).disconnectSockets(true);
}

export function disconnectUserSockets(userId: string): void {
  NotificationService.getIo()?.in(userRoom(userId)).disconnectSockets(true);
}
