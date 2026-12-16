import type { Server } from 'socket.io';
import { canAccessRideRoom } from '../modules/ride/ride.access';
import { driverDispatchRoom, sessionRoom, userRoom } from './socket.control';
import { isAdminRole } from '../utils/roles';
import { holdsAdminPermission } from '../middlewares/adminPermission';
import type {
  AuthenticatedSocket,
  ClientToServerEvents,
  LocationPayload,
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

    void socket.join(userRoom(userId));

    void socket.join(sessionRoom(sessionId));

    // Server-derived authenticated Driver dispatch room: a Driver can only ever join their own
    // room because the room id comes from the verified session's DriverProfile, never the client.
    if (role === 'DRIVER' && driverProfileId) {
      void socket.join(driverDispatchRoom(driverProfileId));
    }

    // The ADMIN role alone grants nothing: the SOS feed needs the same code as its HTTP route.
    if (isAdminRole(role)) {
      void holdsAdminPermission(userId, role, 'admin:security-incident:view')
        .then(async (held) => {
          if (held) await socket.join('admin_security_desk');
        })
        .catch((err) => console.error('[SOCKET] Failed to check admin permission:', err));
    }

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

    socket.on('driver_location_update', (payload: LocationPayload) => {
      // ADR-002: a Driver is named by DriverProfile.id, which the handshake resolved.
      if (role !== 'DRIVER' || !driverProfileId) {
        socket.emit('error', { message: 'Only drivers may emit driver_location_update.' });
        return;
      }

      if (typeof payload?.lat !== 'number' || typeof payload?.lng !== 'number') {
        socket.emit('error', { message: 'driver_location_update requires numeric lat and lng.' });
        return;
      }

      socket.rooms.forEach((room) => {
        if (room.startsWith('ride_')) {
          socket.to(room).emit('live_location', {
            driverId: driverProfileId,
            lat: payload.lat,
            lng: payload.lng,
            heading: payload.heading,
            speed: payload.speed,
            timestamp: new Date().toISOString(),
          });
        }
      });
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
