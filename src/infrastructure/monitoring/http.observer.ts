import type { NextFunction, Request, Response } from 'express';
import { config } from '../../config';
import { currentContext } from './execution-context';
import { log } from './logger';
import { httpDuration, httpRequests } from './metrics';
import { recordSpan } from './tracing';

const IDENTIFIER = /^(?:\d+|[\da-f]{8}-[\da-f-]{27}|(?=.*\d)[\w-]{8,})$/i;

/**
 * The route a request matched, with the identifiers replaced. Express restores `baseUrl` when an
 * error leaves a router, so the mount path is taken from the address instead.
 */
const routeOf = (req: Request): { route: string; matched: boolean } => {
  const { path } = (req.route ?? {}) as { path?: unknown };
  const segments = (req.originalUrl.split('?')[0] ?? '').split('/').filter(Boolean);
  const pattern = typeof path === 'string' ? path.split('/').filter(Boolean) : [];
  const mount = segments
    .slice(0, Math.max(0, segments.length - pattern.length))
    .map((segment) => (IDENTIFIER.test(segment) ? ':id' : segment.toLowerCase()));
  return { route: `/${[...mount, ...pattern].join('/')}`, matched: typeof path === 'string' };
};

/** Refusals are what an attack looks like first, so they can be found by one field. */
const SECURITY_EVENTS: Record<number, string> = {
  401: 'UNAUTHENTICATED',
  403: 'ACCESS_DENIED',
  429: 'RATE_LIMITED',
};

const isProbe = (req: Request): boolean => req.originalUrl.startsWith('/health');

/** Counts every request and writes one line for it. Never logs the query, the body or a header. */
export const httpObserver = (req: Request, res: Response, next: NextFunction): void => {
  const startedAt = performance.now();
  res.once('close', () => {
    const { route, matched } = routeOf(req);
    // An address nobody serves is no label: anyone could create any number of them.
    const label = matched ? route : 'unmatched';
    const durationMs = Math.round(performance.now() - startedAt);
    const status = res.writableFinished ? res.statusCode : 499;
    httpRequests.inc({ method: req.method, route: label, status: String(status) });
    httpDuration.observe({ method: req.method, route: label }, durationMs / 1_000);
    if (isProbe(req)) return;
    recordSpan('http.server', durationMs, { method: req.method, route, status });
    if (config.logging.format !== 'json') return;
    const securityEvent = SECURITY_EVENTS[status];
    log(status >= 500 ? 'error' : securityEvent ? 'warn' : 'info', 'http.request', {
      method: req.method,
      route,
      status,
      durationMs,
      userId: req.user?.id,
      role: req.user?.role,
      securityEvent,
      ...(currentContext() ? {} : { requestId: req.requestId, correlationId: req.correlationId }),
    });
  });
  next();
};
