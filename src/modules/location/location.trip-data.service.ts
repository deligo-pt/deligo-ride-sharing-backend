import prisma, { type TransactionClient } from '../../config/db';
import { haversineDistanceMeters } from '../../utils/geo.utils';
import { roundQuantity } from '../../utils/money';
import { ConfigProvider } from '../settings/config.provider';

/**
 * Part 15 §20.2 — verified trip information provider for Part 16.
 *
 * This service is the only approved source of tracking-derived final distance. It reads the
 * append-only validated GPS history for a Ride, applies accuracy/gap/jump filters and returns the
 * calculation method, quality, completeness and location-history reference alongside the result.
 * It never calculates fares and never trusts client-submitted distance.
 */

export type TripTrackingQuality = 'GOOD' | 'PARTIAL' | 'POOR' | 'UNUSABLE';
export type TripDataCompleteness = 'COMPLETE' | 'PARTIAL' | 'INSUFFICIENT' | 'NO_DATA';

export interface VerifiedTripData {
  rideId: string;
  driverId: string | null;
  verified: boolean;
  distanceKm: number | null;
  durationMinutes: number | null;
  durationSource: 'RIDE_TIMESTAMPS' | 'UNAVAILABLE';
  trackingQuality: TripTrackingQuality;
  completenessStatus: TripDataCompleteness;
  distanceCalculationMethod: 'VALIDATED_GPS_HISTORY' | 'INSUFFICIENT_TRACKING';
  locationHistoryReference: {
    count: number;
    validPoints: number;
    discardedPoints: number;
    firstRecordedAt: string | null;
    lastRecordedAt: string | null;
    firstPointId: string | null;
    lastPointId: string | null;
  };
  dataCompleteness: {
    coveragePercent: number;
    gapCount: number;
    maxGapSeconds: number;
    riskSignalTypes: string[];
    riskFlags: string[];
  };
}

type Db = TransactionClient | typeof prisma;

const loadTripDataConfig = async () => {
  const [minAccuracyMeters, maxGapSeconds, minCoveragePercent, maxJumpMeters, maxSpeedKmh] =
    await Promise.all([
      ConfigProvider.getNumber('location.trip_data.min_accuracy_meters'),
      ConfigProvider.getNumber('location.trip_data.max_gap_seconds'),
      ConfigProvider.getNumber('location.trip_data.min_coverage_percent'),
      ConfigProvider.getNumber('location.suspicion.max_jump_meters'),
      ConfigProvider.getNumber('location.suspicion.max_speed_kmh'),
    ]);
  return { minAccuracyMeters, maxGapSeconds, minCoveragePercent, maxJumpMeters, maxSpeedKmh };
};

const emptyResult = (
  rideId: string,
  driverId: string | null,
  startedAt: Date | null,
  completedAt: Date | null,
): VerifiedTripData => {
  const durationMinutes =
    startedAt && completedAt && completedAt >= startedAt
      ? Math.max(0, Math.round((completedAt.getTime() - startedAt.getTime()) / 60_000))
      : null;
  return {
    rideId,
    driverId,
    verified: false,
    distanceKm: null,
    durationMinutes,
    durationSource: durationMinutes === null ? 'UNAVAILABLE' : 'RIDE_TIMESTAMPS',
    trackingQuality: 'UNUSABLE',
    completenessStatus: 'NO_DATA',
    distanceCalculationMethod: 'INSUFFICIENT_TRACKING',
    locationHistoryReference: {
      count: 0,
      validPoints: 0,
      discardedPoints: 0,
      firstRecordedAt: null,
      lastRecordedAt: null,
      firstPointId: null,
      lastPointId: null,
    },
    dataCompleteness: {
      coveragePercent: 0,
      gapCount: 0,
      maxGapSeconds: 0,
      riskSignalTypes: [],
      riskFlags: [],
    },
  };
};

/**
 * `assumedCompletedAt` is only for a look-ahead made before the Ride is completed (it is ignored
 * once the Ride has a `completedAt`).
 */
const getVerifiedTripData = async (
  rideId: string,
  db: Db = prisma,
  options: { assumedCompletedAt?: Date } = {},
): Promise<VerifiedTripData> => {
  const ride = await db.ride.findUnique({
    where: { id: rideId },
    select: { id: true, driverProfileId: true, startedAt: true, completedAt: true },
  });
  if (!ride) return emptyResult(rideId, null, null, null);
  ride.completedAt = ride.completedAt ?? options.assumedCompletedAt ?? null;

  const durationMinutes =
    ride.startedAt && ride.completedAt && ride.completedAt >= ride.startedAt
      ? Math.max(0, Math.round((ride.completedAt.getTime() - ride.startedAt.getTime()) / 60_000))
      : null;

  const history = await db.driverLocationHistory.findMany({
    where: { rideId },
    orderBy: [{ recordedAt: 'asc' }, { sequence: 'asc' }, { id: 'asc' }],
    take: 10_000,
    select: {
      id: true,
      latitude: true,
      longitude: true,
      accuracy: true,
      recordedAt: true,
      sequence: true,
    },
  });
  const riskSignals = await db.locationRiskSignal.findMany({
    where: { rideId },
    select: { type: true },
  });

  const base = emptyResult(rideId, ride.driverProfileId, ride.startedAt, ride.completedAt);
  if (history.length === 0) {
    return {
      ...base,
      durationMinutes,
      durationSource: durationMinutes === null ? 'UNAVAILABLE' : 'RIDE_TIMESTAMPS',
      dataCompleteness: {
        ...base.dataCompleteness,
        riskSignalTypes: [...new Set(riskSignals.map((signal) => signal.type))],
      },
    };
  }

  const config = await loadTripDataConfig();
  const startedAt = ride.startedAt ? ride.startedAt.getTime() : null;
  const completedAt = ride.completedAt ? ride.completedAt.getTime() : null;

  const validPoints = history.filter((point) => {
    if (!Number.isFinite(point.latitude) || !Number.isFinite(point.longitude)) return false;
    if (point.accuracy > config.minAccuracyMeters) return false;
    const recordedAt = point.recordedAt.getTime();
    if (startedAt !== null && recordedAt < startedAt) return false;
    if (completedAt !== null && recordedAt > completedAt) return false;
    return true;
  });

  const riskFlags: string[] = riskSignals.map((signal) => signal.type);
  let totalMeters = 0;
  let gapCount = 0;
  let maxGapSeconds = 0;
  let suspiciousSegments = 0;

  for (let i = 1; i < validPoints.length; i += 1) {
    const previous = validPoints[i - 1];
    const current = validPoints[i];
    const deltaSeconds = (current.recordedAt.getTime() - previous.recordedAt.getTime()) / 1_000;
    if (deltaSeconds <= 0) continue;
    if (deltaSeconds > config.maxGapSeconds) {
      gapCount += 1;
      maxGapSeconds = Math.max(maxGapSeconds, deltaSeconds);
      continue;
    }
    maxGapSeconds = Math.max(maxGapSeconds, deltaSeconds);
    const meters = haversineDistanceMeters(
      previous.latitude,
      previous.longitude,
      current.latitude,
      current.longitude,
    );
    if (meters === 0) continue;
    if (meters > config.maxJumpMeters) {
      suspiciousSegments += 1;
      if (!riskFlags.includes('SUSPICIOUS_LOCATION_JUMP'))
        riskFlags.push('SUSPICIOUS_LOCATION_JUMP');
      continue;
    }
    const impliedKmh = meters / 1_000 / (deltaSeconds / 3_600);
    if (impliedKmh > config.maxSpeedKmh) {
      suspiciousSegments += 1;
      if (!riskFlags.includes('IMPLAUSIBLE_SPEED')) riskFlags.push('IMPLAUSIBLE_SPEED');
      continue;
    }
    totalMeters += meters;
  }

  const riskSignalTypes = [...new Set(riskSignals.map((signal) => signal.type))];
  const rideDurationSeconds =
    startedAt !== null && completedAt !== null && completedAt > startedAt
      ? (completedAt - startedAt) / 1_000
      : 0;
  const firstPoint = validPoints[0] ?? null;
  const lastPoint = validPoints[validPoints.length - 1] ?? null;
  const trackedSeconds =
    firstPoint && lastPoint
      ? Math.max(0, (lastPoint.recordedAt.getTime() - firstPoint.recordedAt.getTime()) / 1_000)
      : 0;
  const coveragePercent =
    rideDurationSeconds > 0
      ? Math.min(100, Math.round((trackedSeconds / rideDurationSeconds) * 100))
      : validPoints.length >= 2
        ? 100
        : 0;

  const distanceKm = roundQuantity(totalMeters / 1_000, 2).toNumber();
  const hasRisk = riskFlags.length > 0 || suspiciousSegments > 0;
  const sufficient =
    validPoints.length >= 2 &&
    distanceKm > 0 &&
    coveragePercent >= config.minCoveragePercent &&
    !hasRisk;

  let trackingQuality: TripTrackingQuality = 'UNUSABLE';
  let completenessStatus: TripDataCompleteness = 'NO_DATA';
  if (validPoints.length === 0) {
    // Defaults already describe NO_DATA / UNUSABLE.
  } else if (sufficient) {
    trackingQuality = coveragePercent >= 90 ? 'GOOD' : 'PARTIAL';
    completenessStatus = coveragePercent >= 90 ? 'COMPLETE' : 'PARTIAL';
  } else if (validPoints.length >= 2 || distanceKm > 0) {
    trackingQuality = hasRisk ? 'POOR' : 'PARTIAL';
    completenessStatus = coveragePercent > 0 ? 'PARTIAL' : 'INSUFFICIENT';
  } else {
    trackingQuality = 'POOR';
    completenessStatus = 'INSUFFICIENT';
  }

  return {
    rideId,
    driverId: ride.driverProfileId,
    verified: sufficient,
    distanceKm: totalMeters > 0 ? distanceKm : null,
    durationMinutes,
    durationSource: durationMinutes === null ? 'UNAVAILABLE' : 'RIDE_TIMESTAMPS',
    trackingQuality,
    completenessStatus,
    distanceCalculationMethod: sufficient ? 'VALIDATED_GPS_HISTORY' : 'INSUFFICIENT_TRACKING',
    locationHistoryReference: {
      count: history.length,
      validPoints: validPoints.length,
      discardedPoints: history.length - validPoints.length,
      firstRecordedAt: firstPoint ? firstPoint.recordedAt.toISOString() : null,
      lastRecordedAt: lastPoint ? lastPoint.recordedAt.toISOString() : null,
      firstPointId: firstPoint ? firstPoint.id : null,
      lastPointId: lastPoint ? lastPoint.id : null,
    },
    dataCompleteness: {
      coveragePercent,
      gapCount,
      maxGapSeconds: Math.round(maxGapSeconds),
      riskSignalTypes,
      riskFlags,
    },
  };
};

export const LocationTripDataService = { getVerifiedTripData };
