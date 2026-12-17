import type { Server } from 'socket.io';
import { canAccessRideRoom } from '../modules/ride/ride.access';
import { attachLocationSocketFeatures } from '../modules/location/location.socket';
import { driverDispatchRoom, sessionRoom, userRoom } from './socket.control';
import { isAdminRole } from '../utils/roles';
import { holdsAdminPermission } from '../middlewares/adminPermission';
import type {
  AuthenticatedSocket,
  ClientToServerEvents,
  ServerToClientEvents,
  SocketData,
} from './socket.types';

type IoServer = Server<
  ClientToServerEvents,
  ServerToClientEvents,
  Record<string, never>,
  SocketData
>;

const rideRoom = (rideId: string) => `ride_${rideId}`;

export function registerSocketHandlers(io: IoServer): void {
  io.on('connection', (socket: AuthenticatedSocket) => {
    const { id: userId, role, sessionId, driverProfileId } = socket.data.user;

    void Promise.resolve(socket.join(userRoom(userId))).catch(() => undefined);

    void Promise.resolve(socket.join(sessionRoom(sessionId))).catch(() => undefined);

    // Server-derived authenticated Driver dispatch room: a Driver can only ever join their own
    // room because the room id comes from the verified session's DriverProfile, never the client.
    if (role === 'DRIVER' && driverProfileId) {
      void Promise.resolve(socket.join(driverDispatchRoom(driverProfileId))).catch(() => undefined);
    }

    // The ADMIN role alone grants nothing: the SOS feed needs the same code as its HTTP route.
    if (isAdminRole(role)) {
      void holdsAdminPermission(userId, role, 'admin:security-incident:view')
        .then(async (held) => {
          if (held) await socket.join('admin_security_desk');
        })
        .catch((err) => console.error('[SOCKET] Failed to check admin permission:', err));
    }

    // Part 15: Driver/Customer tracking rooms, status and the authenticated location handlers.
    attachLocationSocketFeatures(io, socket);

    socket.on('notification_subscribe', async () => {
      const room = `user_${userId}`;
      await socket.join(room);
      socket.emit('room_joined', { room });
    });

    socket.on('join_ride', async (payload: unknown) => {
      const rideId =
        typeof payload === 'string'
          ? payload
          : ((payload as Record<string, unknown>)?.rideId as string | undefined);

      if (!rideId || typeof rideId !== 'string') {
        socket.emit('error', { message: 'join_ride requires { "rideId": "your-ride-id" }.' });
        return;
      }

      try {
        const allowed =
          (!isAdminRole(role) || (await holdsAdminPermission(userId, role, 'admin:ride:view'))) &&
          (await canAccessRideRoom({ id: userId, role }, rideId));
        if (!allowed) {
          socket.emit('error', { message: 'Ride not found or you are not allowed to join it.' });
          return;
        }
      } catch (err) {
        console.error('[SOCKET] Failed to verify ride membership:', err);
        socket.emit('error', { message: 'Server error joining ride room.' });
        return;
      }

      const room = rideRoom(rideId);

      try {
        await socket.join(room);
        socket.emit('room_joined', { room });
      } catch (err) {
        console.error('[SOCKET] Failed to join room:', err);
        socket.emit('error', { message: 'Server error joining ride room.' });
      }
    });

    socket.on('message', (rawPayload: unknown) => {
      const text =
        typeof rawPayload === 'string'
          ? rawPayload
          : ((rawPayload as Record<string, unknown>)?.message as string | undefined);

      if (!text || typeof text !== 'string' || text.trim() === '') {
        socket.emit('error', { message: 'message payload must contain a non-empty string.' });
        return;
      }

      const chatPayload = {
        senderId: userId,
        senderRole: role,
        message: text.trim(),
        timestamp: new Date().toISOString(),
      };

      let broadcastCount = 0;
      socket.rooms.forEach((room) => {
        if (room.startsWith('ride_')) {
          io.to(room).emit('new_chat_message', chatPayload);
          broadcastCount++;
        }
      });

      if (broadcastCount === 0) {
        socket.emit('error', {
          message: 'You are not in a ride room. Send join_ride first.',
        });
      }
    });
  });
}
