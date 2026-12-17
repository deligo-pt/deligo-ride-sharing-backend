import { Socket } from 'socket.io';

export interface SocketUser {
  id: string;
  role: string;
  email?: string;
  sessionId: string;
  driverProfileId?: string;
  customerProfileId?: string;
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

  /** Part 15 GPS update (strict §5.1 payload). */
  'driver:location:update': (
    payload: unknown,
    ack?: (response: unknown) => void,
  ) => void;

  /** Part 15 Customer live-tracking subscription. */
  'ride:tracking:join': (
    payload: unknown,
    ack?: (response: unknown) => void,
  ) => void;

  'ride:tracking:leave': (
    payload: unknown,
    ack?: (response: unknown) => void,
  ) => void;
}

export interface DriverLocationUpdatedEventPayload {
  acknowledged: true;
  driverId: string;
  latitude: number;
  longitude: number;
  accuracy: number;
  altitude: number | null;
  heading: number | null;
  speed: number | null;
  timestamp: string;
  receivedAt: string;
  sequence: number | null;
  source: string;
  rideId: string | null;
  stale: false;
  cacheUpdated: boolean;
  geoUpdated: boolean;
  suspiciousSignals: string[];
  trackingActive: boolean;
  trackingSessionId: string | null;
}

export interface DriverLocationErrorEventPayload {
  acknowledged: false;
  code: string;
  message: string;
  reason?: string;
}

export interface DriverTrackingStatusPayload {
  driverId: string;
  trackingEnabled: boolean;
  trackingStatus: 'ACTIVE' | 'ONLINE' | 'OFFLINE' | 'DISABLED';
  online: boolean;
  activeRideId: string | null;
  activeTrackingSessionId: string | null;
  freshness: 'FRESH' | 'STALE' | 'UNAVAILABLE';
  stale: boolean;
  lastUpdatedAt: string | null;
  updateIntervalSeconds: number | null;
  rideId?: string | null;
}

export interface RideTrackingLocationPayload {
  rideId: string;
  driverId: string;
  latitude: number;
  longitude: number;
  lat: number;
  lng: number;
  accuracy: number;
  altitude: number | null;
  heading: number | null;
  speed: number | null;
  timestamp: string;
  lastUpdatedAt: string;
  receivedAt: string;
  sequence: number | null;
  stale: boolean;
  freshness: 'FRESH' | 'STALE';
  initial?: boolean;
}

export interface RideTrackingStatusPayload {
  rideId: string;
  rideStatus?: string;
  trackingActive: boolean;
  trackingEnabled: boolean;
  canTrack: boolean;
  status: string;
  sessionId?: string | null;
  connectionStatus?: 'LIVE' | 'DEGRADED' | 'ENDED';
  freshness?: 'FRESH' | 'STALE' | 'UNAVAILABLE';
  stale?: boolean;
  lastUpdatedAt?: string | null;
  driverId?: string | null;
  allowed?: boolean;
  reason?: string | null;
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

  /** Part 15 Driver tracking events. */
  'driver:location:updated': (payload: DriverLocationUpdatedEventPayload) => void;
  'driver:location:error': (payload: DriverLocationErrorEventPayload) => void;
  'driver:location:status': (payload: DriverTrackingStatusPayload) => void;
  'driver:tracking:started': (payload: Record<string, unknown>) => void;
  'driver:tracking:stopped': (payload: Record<string, unknown>) => void;

  /** Part 15 Customer live-tracking events. */
  'ride:tracking:location': (payload: RideTrackingLocationPayload) => void;
  'ride:tracking:status': (payload: RideTrackingStatusPayload) => void;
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
