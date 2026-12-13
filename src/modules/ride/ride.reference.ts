import { randomBytes } from 'crypto';

const pad = (value: number): string => String(value).padStart(2, '0');

/**
 * Human-readable Ride reference: RIDE-YYYYMMDD-XXXXXXXX.
 *
 * The random part is 32 bits plus the creation day, which is ample for this platform's volume.
 * Uniqueness is still guaranteed by the database's unique index; RideService retries on collision.
 */
export const generateRideReference = (now: Date = new Date()): string => {
  const date = `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}`;
  return `RIDE-${date}-${randomBytes(4).toString('hex').toUpperCase()}`;
};
