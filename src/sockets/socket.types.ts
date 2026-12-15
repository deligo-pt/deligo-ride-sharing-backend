import { Socket } from 'socket.io';

export interface SocketUser {
  id: string;
  role: string;
  email?: string;
  sessionId: string;
  driverProfileId?: string;
}

export interface DriverOfferSocketPayload {
  offerId: string;
  rideId: string;
  status: string;
  deliveryStatus: string;
  offeredAt: string;
  sentAt: string | null;
  expiresAt: string | null;
  respondedAt: string | null;
  rejectionReason: string | null;
  ride: {
    rideReference: string;
    pickup: { address: string; lat: number; lng: number };
    dropoff: { address: string; lat: number; lng: number };
    vehicleType: string;
    vehicleClass: string;
    passengerCount: number;
    estimatedDistance: number | null;
    estimatedDuration: number | null;
    estimatedFare: number;
    currency: string;
    [key: string]: unknown;
  };
}

export interface SocketData {
  user: SocketUser;
}

export type AuthenticatedSocket = Socket<
  ClientToServerEvents,
  ServerToClientEvents,
  Record<string, never>,
  SocketData
>;

export interface ClientToServerEvents {
  join_ride: (payload: { rideId: string }) => void;

  notification_subscribe: () => void;

  driver_location_update: (payload: LocationPayload) => void;

  message: (payload: { message: string }) => void;
}

export interface ServerToClientEvents {
  driver_offer: (
    payload: DriverOfferSocketPayload,
    ack?: (response: { acknowledged: boolean; offerId?: string }) => void,
  ) => void;

  live_location: (payload: LiveLocationPayload) => void;

  new_chat_message: (payload: ChatMessagePayload) => void;

  room_joined: (payload: { room: string }) => void;

  notification: (payload: NotificationPayload) => void;

  sos_alert: (payload: SosAlertPayload) => void;

  ride_status_updated: (payload: RideStatusUpdatedPayload) => void;

  error: (payload: { message: string }) => void;
}

export interface LocationPayload {
  lat: number;
  lng: number;
  heading?: number;
  speed?: number;
}

export interface LiveLocationPayload extends LocationPayload {
  driverId: string;
  timestamp: string;
}

export interface ChatMessagePayload {
  senderId: string;
  senderRole: string;
  message: string;
  timestamp: string;
}

export interface NotificationPayload {
  id: string;
  title: string;
  message: string;
  type: string;
  data: Record<string, unknown> | null;
  timestamp: string;
}

export interface RideStatusUpdatedPayload {
  rideId: string;
  status: string;
  updatedBy: 'DRIVER' | 'CUSTOMER' | 'ADMIN' | 'SYSTEM';
  reason?: string | null;
  timestamp: string;
}

export interface SosAlertPayload {
  alertId: string;
  initiatorId: string;
  initiatorName: string;
  initiatorRole: 'CUSTOMER' | 'DRIVER';
  rideId: string | null;
  lat: number;
  lng: number;
  mapsLink: string;
  status: 'ACTIVE';
  createdAt: string;
}
