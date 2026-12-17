import type {
  DriverLocationFreshness,
  DriverLocationState,
  Geofence,
  GeofenceStatus,
  GeofenceType,
  LocationSource,
  RideStatus,
  RideTrackingSessionStatus,
} from '@prisma/client';

export type LocationHistoryStrategy = 'ALL_VALID' | 'SAMPLED' | 'RIDE_ONLY' | 'OFF';

export interface LocationActor {
  id: string;
  role: string;
  sessionId?: string;
  operatorId?: string;
}

export interface DriverLocationInput {
  latitude: number;
  longitude: number;
  accuracy?: number;
  altitude?: number;
  heading?: number;
  speed?: number;
  timestamp?: string;
  sequence?: number;
  deviceId?: string;
  sessionId?: string;
}

export interface NormalizedLocationUpdate {
  latitude: number;
  longitude: number;
  accuracy: number;
  altitude: number | null;
  heading: number | null;
  speed: number | null;
  recordedAt: Date;
  sequence: number | null;
  source: LocationSource;
  deviceId: string | null;
  sessionId: string | null;
}

export interface CachedLocationPayload {
  driverId: string;
  latitude: number;
  longitude: number;
  /** Compatibility fields for existing Part 14 readers. */
  lat: number;
  lng: number;
  accuracy: number;
  altitude?: number | null;
  heading?: number | null;
  speed?: number | null;
  deviceTimestamp: string;
  receivedAt: string;
  updatedAt: string;
  deviceTimestampMs: number;
  receivedAtMs: number;
  sequence?: number | null;
  source?: LocationSource;
  rideId?: string | null;
  accuracyAccepted: boolean;
}

export interface LocationFreshnessMeta {
  status: DriverLocationFreshness;
  receivedAt: string;
  freshUntil: string;
  storedAt: string;
  sequence: number | null;
  accuracyAccepted: boolean;
  rideId: string | null;
}

export interface LocationIngestionResult {
  accepted: true;
  driverId: string;
  latitude: number;
  longitude: number;
  accuracy: number;
  altitude: number | null;
  heading: number | null;
  speed: number | null;
  recordedAt: string;
  receivedAt: string;
  sequence: number | null;
  source: LocationSource;
  rideId: string | null;
  stale: false;
  cacheUpdated: boolean;
  geoUpdated: boolean;
  suspiciousSignals: string[];
  historyStored: boolean;
  trackingActive: boolean;
  trackingSessionId: string | null;
}

export interface IngestionRejection {
  accepted: false;
  code: string;
  message: string;
  reason:
    | 'DUPLICATE_UPDATE'
    | 'OUT_OF_ORDER_UPDATE'
    | 'SEQUENCE_CONFLICT'
    | 'INVALID'
    | 'UNAUTHORIZED'
    | 'CACHE_UNAVAILABLE'
    | 'TRACKING_REVOKED';
  driverId?: string;
  latestReceivedAt?: string | null;
}

export interface DriverCurrentLocationView {
  driverId: string;
  available: boolean;
  location: {
    latitude: number;
    longitude: number;
    lat: number;
    lng: number;
    accuracy: number;
    altitude: number | null;
    heading: number | null;
    speed: number | null;
    recordedAt: string;
    receivedAt: string;
    sequence: number | null;
    source: LocationSource;
    rideId: string | null;
    stale: boolean;
    freshness: DriverLocationFreshness;
  } | null;
  freshness: DriverLocationFreshness | 'UNAVAILABLE';
  stale: boolean;
  lastUpdatedAt: string | null;
  activeRideId: string | null;
  trackingEnabled: boolean;
  trackingStatus: 'ACTIVE' | 'ONLINE' | 'OFFLINE' | 'DISABLED';
  updateIntervalSeconds: number | null;
}

export interface DriverTrackingStatus {
  driverId: string;
  trackingEnabled: boolean;
  trackingStatus: 'ACTIVE' | 'ONLINE' | 'OFFLINE' | 'DISABLED';
  online: boolean;
  activeRideId: string | null;
  activeTrackingSessionId: string | null;
  freshness: DriverLocationFreshness | 'UNAVAILABLE';
  stale: boolean;
  lastUpdatedAt: string | null;
  currentLocation: DriverCurrentLocationView['location'];
  updateIntervalSeconds: number | null;
  updateIntervalsSeconds: Record<string, number>;
  errors: string[];
}

export interface TrackingRideRecord {
  id: string;
  rideReference: string;
  status: RideStatus;
  customerProfileId: string;
  customerUserId: string;
  driverProfileId: string | null;
  driverUserId: string | null;
  operatorId: string | null;
  pickupLatitude: number;
  pickupLongitude: number;
  dropoffLatitude: number;
  dropoffLongitude: number;
  driver: {
    id: string;
    firstName: string | null;
    lastName: string | null;
    averageRating: number;
    vehicle: {
      vehicleType: string;
      brand: string;
      model: string;
      color: string | null;
      licensePlate: string;
    } | null;
  } | null;
}

export interface TrackingSnapshot {
  rideId: string;
  rideReference: string;
  status: RideStatus;
  rideStatus: RideStatus;
  available: boolean;
  bookingStatus: RideStatus;
  driver: {
    id: string;
    firstName: string | null;
    lastName: string | null;
    averageRating: number;
    vehicle: {
      vehicleType: string;
      brand: string;
      model: string;
      color: string | null;
      licensePlate: string;
    } | null;
  } | null;
  location: {
    lat: number;
    lng: number;
    latitude: number;
    longitude: number;
    accuracy: number;
    altitude: number | null;
    heading: number | null;
    speed: number | null;
    timestamp: string;
    recordedAt: string;
    receivedAt: string;
    sequence: number | null;
    stale: boolean;
    freshness: DriverLocationFreshness;
  } | null;
  tracking: {
    active: boolean;
    status: RideTrackingSessionStatus | 'NONE';
    sessionId: string | null;
    connectionStatus: 'LIVE' | 'DEGRADED' | 'ENDED';
  };
  freshness: DriverLocationFreshness | 'UNAVAILABLE';
  stale: boolean;
  lastUpdatedAt: string | null;
  lastKnownLocation: TrackingSnapshot['location'];
  trackingEnabled: boolean;
  canTrack: boolean;
}

export interface TrackingStatusView {
  rideId: string;
  rideReference: string;
  rideStatus: RideStatus;
  trackingActive: boolean;
  trackingEnabled: boolean;
  canTrack: boolean;
  status: RideTrackingSessionStatus | 'NONE';
  sessionId: string | null;
  connectionStatus: 'LIVE' | 'DEGRADED' | 'ENDED';
  freshness: DriverLocationFreshness | 'UNAVAILABLE';
  stale: boolean;
  lastUpdatedAt: string | null;
  driverId: string | null;
}

export interface LocationRiskSignalInput {
  driverId: string;
  rideId?: string | null;
  type:
    | 'LARGE_JUMP'
    | 'IMPOSSIBLE_SPEED'
    | 'REPEATED_COORDINATES'
    | 'INCONSISTENT_TIMESTAMP'
    | 'REPEATED_POOR_ACCURACY'
    | 'SEQUENCE_CONFLICT'
    | 'OTHER';
  severity?: 'LOW' | 'MEDIUM' | 'HIGH';
  details?: Record<string, unknown>;
}

export interface GeofenceInput {
  name: string;
  centerLatitude: number;
  centerLongitude: number;
  radiusMeters: number;
  type?: GeofenceType;
  status?: GeofenceStatus;
  serviceArea?: string | null;
  metadata?: Record<string, unknown> | null;
}

export type { DriverLocationState, Geofence, RideTrackingSessionStatus };
