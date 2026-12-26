import axios from 'axios';
import { config } from '../../config';
import { log } from '../monitoring/logger';
import { providerAvailable, providerDuration, providerRequests } from '../monitoring/metrics';
import { withSpan } from '../monitoring/tracing';
import { CircuitBreaker, type CircuitState } from './circuit-breaker';

export type ProviderName =
  | 'APPLE'
  | 'BULKGATE_SMS'
  | 'FACEBOOK'
  | 'FCM_PUSH'
  | 'GOOGLE'
  | 'MAPBOX'
  | 'OBJECT_STORAGE'
  | 'OSRM'
  | 'RESEND_EMAIL'
  | 'SMTP_EMAIL'
  | 'STRIPE';

export interface ProviderCall {
  provider: ProviderName;
  operation: string;
  /** Rejects after this time. The provider may still have done the work: never treat it as undone. */
  timeoutMs?: number;
  /**
   * false measures the call but never blocks it. Payments use it: a capture or refund that is
   * refused here would be recorded as failed, while reconciliation needs the provider reached.
   */
  protect?: boolean;
  isOutage?: (err: unknown) => boolean;
}

export interface ProviderStatus {
  provider: ProviderName;
  circuit: CircuitState;
  available: boolean;
  lastCallAt: string;
}

/** Thrown without calling the provider, so nothing was sent. */
export class ProviderUnavailableError extends Error {
  constructor(provider: ProviderName) {
    super(`${provider} is temporarily unavailable`);
    this.name = 'ProviderUnavailableError';
  }
}

export class ProviderTimeoutError extends Error {
  constructor(provider: ProviderName, timeoutMs: number) {
    super(`${provider} did not answer within ${timeoutMs} ms`);
    this.name = 'ProviderTimeoutError';
  }
}

const NETWORK_CODES = new Set([
  'EAI_AGAIN',
  'ECONNABORTED',
  'ECONNECTION',
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENOTFOUND',
  'EPIPE',
  'ERR_JWKS_TIMEOUT',
  'ESOCKET',
  'ETIMEDOUT',
  'app/network-error',
  'app/network-timeout',
  'messaging/internal-error',
  'messaging/server-unavailable',
]);

const isOutageStatus = (status: unknown): boolean =>
  typeof status === 'number' && (status >= 500 || status === 429);

/** Whether the provider failed, as opposed to answering that the request was wrong. */
export const isOutageError = (err: unknown): boolean => {
  if (err instanceof ProviderTimeoutError) return true;
  if (axios.isAxiosError(err)) return !err.response || isOutageStatus(err.response.status);
  if (!(err instanceof Error)) return false;
  if (['AbortError', 'TimeoutError'].includes(err.name) || err.message === 'fetch failed') {
    return true;
  }
  const { code, status, statusCode, $metadata, cause } = err as {
    code?: unknown;
    status?: unknown;
    statusCode?: unknown;
    $metadata?: { httpStatusCode?: number };
    cause?: { code?: unknown };
  };
  return (
    [code, cause?.code].some((value) => typeof value === 'string' && NETWORK_CODES.has(value)) ||
    [status, statusCode, $metadata?.httpStatusCode].some(isOutageStatus)
  );
};

const breakers = new Map<ProviderName, CircuitBreaker>();
const lastCalls = new Map<ProviderName, { available: boolean; at: Date }>();

const breakerFor = (provider: ProviderName): CircuitBreaker => {
  const existing = breakers.get(provider);
  if (existing) return existing;
  const created = new CircuitBreaker(config.circuitBreaker);
  breakers.set(provider, created);
  return created;
};

const report = (
  { provider, operation }: ProviderCall,
  outcome: 'success' | 'rejected' | 'outage',
): void => {
  const available = outcome !== 'outage';
  const breaker = breakerFor(provider);
  const before = breaker.state;
  if (available) breaker.onSuccess();
  else breaker.onOutage();
  lastCalls.set(provider, { available, at: new Date() });
  providerRequests.inc({ provider, operation, outcome });
  providerAvailable.set({ provider }, available ? 1 : 0);
  if (before !== breaker.state) {
    log('warn', 'provider.circuit', { provider, from: before, to: breaker.state });
  }
};

const withTimeout = async <T>(
  { provider, timeoutMs }: ProviderCall,
  work: Promise<T>,
): Promise<T> => {
  if (!timeoutMs) return work;
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new ProviderTimeoutError(provider, timeoutMs)), timeoutMs);
  });
  try {
    return await Promise.race([work, expired]);
  } finally {
    clearTimeout(timer);
  }
};

/**
 * The one way to call an external provider: it measures the call, traces it, limits its duration
 * and stops calling a provider that is down. Errors reach the caller unchanged, and nothing is
 * retried here, because only the caller knows whether a repeat is safe.
 */
export const callProvider = async <T>(call: ProviderCall, work: () => Promise<T>): Promise<T> => {
  const { provider, operation } = call;
  if (call.protect !== false && !breakerFor(provider).tryAcquire()) {
    providerRequests.inc({ provider, operation, outcome: 'circuit_open' });
    throw new ProviderUnavailableError(provider);
  }
  const stopTimer = providerDuration.startTimer({ provider });
  try {
    const result = await withSpan('provider.call', { provider, operation }, () =>
      withTimeout(call, work()),
    );
    report(call, 'success');
    return result;
  } catch (err) {
    const outage = (call.isOutage ?? isOutageError)(err);
    report(call, outage ? 'outage' : 'rejected');
    if (outage) {
      log('warn', 'provider.outage', {
        provider,
        operation,
        error: err instanceof Error ? err.name : 'unknown',
      });
    }
    throw err;
  } finally {
    stopTimer();
  }
};

/** What recent traffic says about each provider that was called. It makes no call itself. */
export const providerStatuses = (): ProviderStatus[] =>
  [...lastCalls].map(([provider, { available, at }]) => ({
    provider,
    circuit: breakerFor(provider).state,
    available,
    lastCallAt: at.toISOString(),
  }));

/** Forgets every outage. For tests. */
export const resetProviders = (): void => {
  breakers.clear();
  lastCalls.clear();
};
