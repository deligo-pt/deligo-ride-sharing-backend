import prisma from '../../config/db';
import { publishLocationEvent } from './location.events';
import { LocationMetrics, logLocation } from './location.observability';
import type { LocationRiskSignalInput } from './location.types';

/**
 * Persists a risk signal and emits `driver.location.suspicious` through the platform outbox. A
 * signal is evidence for investigation; it never by itself declares fraud.
 */
export const recordLocationRiskSignal = async (
  input: LocationRiskSignalInput,
): Promise<void> => {
  try {
    await prisma.locationRiskSignal.create({
      data: {
        driverProfileId: input.driverId,
        rideId: input.rideId ?? null,
        type: input.type,
        severity: input.severity ?? 'MEDIUM',
        details: input.details as never,
      },
    });
  } catch (err) {
    logLocation('warn', {
      operation: 'risk_signal:persist',
      driverId: input.driverId,
      rideId: input.rideId ?? null,
      code: 'LOCATION_RISK_SIGNAL_PERSIST_FAILED',
      metadata: { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' },
    });
  }
  LocationMetrics.increment('suspiciousSignals');
  await publishLocationEvent({
    eventName: 'driver.location.suspicious',
    aggregateType: 'DRIVER',
    aggregateId: input.driverId,
    payload: {
      driverId: input.driverId,
      rideId: input.rideId ?? null,
      signalType: input.type,
      severity: input.severity ?? 'MEDIUM',
    },
  });
};
