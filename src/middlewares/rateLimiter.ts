import crypto from 'crypto';
import { Request, Response, NextFunction, RequestHandler } from 'express';
import { redis } from '../utils/redis';
import { AppError, RateLimitError } from '../utils/errors';
import { normalizePortuguesePhone } from '../utils/phone';
import { passwordResetSessionKey } from '../modules/auth/auth.constant';
import type { ResetOtpSession } from '../modules/auth/auth.interface';

const INCR_WITH_TTL_LUA = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return { count, ttl }
`;

/** A counter key, optionally with its own limit (otherwise `maxFor` / `max` apply). */
export type RateLimitKey = string | { key: string; max: number };
type RateLimitKeys = Array<RateLimitKey | undefined | null>;

/** How long a Redis call may take before the limiter treats Redis as unavailable. */
const REDIS_TIMEOUT_MS = 2_000;

export interface RateLimitOptions {
  name: string;
  windowSeconds: number;
  max: number;
  keys?: (req: Request) => RateLimitKeys | Promise<RateLimitKeys>;
  maxFor?: (index: number) => number;
  skip?: (req: Request) => boolean;
  message?: string;
  /**
   * What to do when Redis cannot be reached. `closed` (the default) refuses the request, so an
   * attacker cannot switch the protection off by degrading Redis. `open` lets traffic through and
   * is only appropriate for limiters that protect capacity, not security.
   */
  onRedisFailure?: 'closed' | 'open';
}

const withTimeout = <T>(work: Promise<T>): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Redis timed out')), REDIS_TIMEOUT_MS);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      },
    );
  });

/**
 * One canonical form of the request path for use in a limiter key. Express routes are
 * case-insensitive and ignore a trailing slash, so `/Login` and `/login/` reach the same handler;
 * if the key kept those differences, each spelling would get a fresh counter.
 */
export const canonicalPath = (req: Request): string => {
  const path = `${req.baseUrl}${req.path}`.toLowerCase().replace(/\/{2,}/g, '/');
  return path.length > 1 ? path.replace(/\/+$/, '') : path;
};

export const hashKey = (value: string): string =>
  crypto.createHash('sha256').update(value.trim().toLowerCase()).digest('hex').slice(0, 32);

const clientIp = (req: Request): string => req.ip ?? req.socket.remoteAddress ?? 'unknown';

export function createRateLimiter(options: RateLimitOptions): RequestHandler {
  const { name, windowSeconds, max, keys, maxFor, skip, message } = options;
  const failClosed = (options.onRedisFailure ?? 'closed') === 'closed';
  const windowMs = windowSeconds * 1000;

  return (req: Request, res: Response, next: NextFunction): void => {
    if (skip?.(req)) {
      next();
      return;
    }

    void (async (): Promise<void> => {
      let worst: { remaining: number; resetMs: number; blocked: boolean } = {
        remaining: Infinity,
        resetMs: 0,
        blocked: false,
      };

      try {
        const identities = (
          keys ? await withTimeout(Promise.resolve(keys(req))) : [`ip:${clientIp(req)}`]
        ).filter((k): k is RateLimitKey => Boolean(k));
        const results = await Promise.all(
          identities.map(async (identity, index) => {
            const id = typeof identity === 'string' ? identity : identity.key;
            const [count, ttl] = await withTimeout<[number, number]>(
              redis.eval(INCR_WITH_TTL_LUA, 1, `rl:${name}:${id}`, String(windowMs)) as Promise<
                [number, number]
              >,
            );
            const limit =
              typeof identity === 'string' ? (maxFor ? maxFor(index) : max) : identity.max;
            return { limit, count, ttl };
          }),
        );

        if (results.length === 0) {
          next();
          return;
        }

        for (const { limit, count, ttl } of results) {
          const remaining = Math.max(0, limit - count);
          if (count > limit) {
            worst = { remaining: 0, resetMs: Math.max(worst.resetMs, ttl), blocked: true };
          } else if (!worst.blocked && remaining < worst.remaining) {
            worst = { remaining, resetMs: ttl, blocked: false };
          }
        }
      } catch (err) {
        console.error(
          `[RATE-LIMIT:${name}] Redis error — failing ${failClosed ? 'closed' : 'open'}:`,
          (err as Error).message,
        );
        if (failClosed) {
          next(
            new AppError(
              'This service is temporarily unavailable. Please try again shortly.',
              503,
              'RATE_LIMIT_UNAVAILABLE',
            ),
          );
        } else {
          next();
        }
        return;
      }

      const resetSeconds = Math.max(1, Math.ceil(worst.resetMs / 1000));
      res.setHeader('RateLimit-Limit', String(max));
      res.setHeader(
        'RateLimit-Remaining',
        String(worst.remaining === Infinity ? max : worst.remaining),
      );
      res.setHeader('RateLimit-Reset', String(resetSeconds));

      if (worst.blocked) {
        res.setHeader('Retry-After', String(resetSeconds));
        next(new RateLimitError(message ?? 'Too many requests, please try again later'));
        return;
      }

      next();
    })();
  };
}

const bodyString = (req: Request, field: string): string | undefined => {
  const body = req.body as Record<string, unknown> | undefined;
  const value = body?.[field];
  if (typeof value !== 'string' || !value.trim()) return undefined;
  if (field === 'contactNumber') {
    return normalizePortuguesePhone(value) ?? value.replace(/\D/g, '');
  }
  if (field === 'email') return value.trim().toLowerCase();
  return value;
};

/**
 * Sign-in, signup, OTP and recovery routes. Three counters apply to every request:
 *
 *  1. the client IP on this route, or on every alias of it (a flood from one address);
 *  2. the client IP together with the account identifier on this route (guessing one account from
 *     one address). This is the tight limit, and it is per IP, so an attacker cannot use it to
 *     lock a victim out from somewhere else;
 *  3. the account identifier on this route from anywhere (a distributed guessing campaign). This
 *     one is deliberately loose, because anyone who knows an email address can spend it.
 *
 * Identifier counters are also per flow, so spending the login limit does not block sign-up or
 * password recovery for the same address.
 */
const IDENTIFIER_FIELDS = ['email', 'contactNumber', 'authSessionId', 'token'] as const;
const PER_IP_ROUTE_LIMIT = 20;
const PER_IP_IDENTIFIER_LIMIT = 10;
const GLOBAL_IDENTIFIER_LIMIT = 100;

/**
 * The shared route and each per-role route run the same flow, so they spend ONE budget for each of
 * the three counters (per IP and route, per IP and account, per account): otherwise an account
 * could be guessed through /auth/login and again through every /auth/<role>/login, and one address
 * could try as many different accounts as there are aliases.
 */
const SAME_FLOW_ROUTES: ReadonlyArray<readonly [RegExp, string]> = [
  [/^\/api\/v1\/auth\/(?:driver|operator|fleet-manager|admin)\/login$/, '/api/v1/auth/login'],
  [
    /^\/api\/v1\/auth\/(?:driver|operator|fleet-manager|admin)\/forget-password$/,
    '/api/v1/auth/forgot-password',
  ],
  [
    /^\/api\/v1\/auth\/(?:customer|driver|operator|fleet-manager)\/verify-otp$/,
    '/api/v1/auth/verify-otp',
  ],
];

const flowPath = (path: string): string =>
  SAME_FLOW_ROUTES.find(([pattern]) => pattern.test(path))?.[1] ?? path;

const identifierKeys = (req: Request): RateLimitKeys => {
  const ip = clientIp(req);
  const path = canonicalPath(req);
  const flow = flowPath(path);
  return [
    { key: `ip:${ip}:${flow}`, max: PER_IP_ROUTE_LIMIT },
    ...IDENTIFIER_FIELDS.flatMap((field) => {
      const value = bodyString(req, field);
      if (!value) return [];
      const hashed = hashKey(value);
      return [
        { key: `ip:${ip}:id:${field}:${hashed}:${flow}`, max: PER_IP_IDENTIFIER_LIMIT },
        { key: `id:${field}:${hashed}:${flow}`, max: GLOBAL_IDENTIFIER_LIMIT },
      ];
    }),
  ];
};

export const authRateLimiter: RequestHandler = createRateLimiter({
  name: 'auth',
  windowSeconds: 15 * 60,
  max: PER_IP_IDENTIFIER_LIMIT,
  keys: identifierKeys,
  message: 'Too many attempts. Please try again in a few minutes.',
});

/** Refreshing a session: generous (clients refresh in the background) but not unbounded. */
export const refreshRateLimiter: RequestHandler = createRateLimiter({
  name: 'refresh',
  windowSeconds: 5 * 60,
  max: 60,
  keys: (req) => [`ip:${clientIp(req)}`],
  message: 'Too many refresh attempts. Please try again in a few minutes.',
});

/** Credential and session changes by a signed-in user (change password, log out everywhere). */
export const accountSecurityRateLimiter: RequestHandler = createRateLimiter({
  name: 'account-security',
  windowSeconds: 15 * 60,
  max: 10,
  keys: (req) => [
    { key: `ip:${clientIp(req)}:${canonicalPath(req)}`, max: 30 },
    req.user && { key: `user:${req.user.id}:${canonicalPath(req)}`, max: 10 },
  ],
  message: 'Too many attempts. Please try again in a few minutes.',
});

export const contactRateLimiter: RequestHandler = createRateLimiter({
  name: 'contact',
  windowSeconds: 15 * 60,
  max: 10,
  keys: (req) => [
    { key: `ip:${clientIp(req)}:${canonicalPath(req)}`, max: 20 },
    req.user && { key: `user:${req.user.id}:${canonicalPath(req)}`, max: 10 },
  ],
  message: 'Too many attempts. Please try again in a few minutes.',
});

const passwordResetContact = async (resetSessionId: string): Promise<string | undefined> => {
  const raw = await redis.get(passwordResetSessionKey(resetSessionId));
  return raw ? (JSON.parse(raw) as ResetOtpSession).target : undefined;
};

export const passwordResetVerifyRateLimiter: RequestHandler = createRateLimiter({
  name: 'pwd-reset-verify',
  windowSeconds: 15 * 60,
  max: 10,
  keys: async (req) => {
    const resetSessionId = bodyString(req, 'resetSessionId');
    const contact = resetSessionId ? await passwordResetContact(resetSessionId) : undefined;
    const ip = clientIp(req);
    return [
      { key: `ip:${ip}`, max: 20 },
      resetSessionId && { key: `session:${hashKey(resetSessionId)}`, max: 10 },
      // Per IP, so one address cannot burn a victim's reset budget from the outside.
      contact && { key: `ip:${ip}:contact:${hashKey(contact)}`, max: 10 },
      contact && { key: `contact:${hashKey(contact)}`, max: GLOBAL_IDENTIFIER_LIMIT },
    ];
  },
  message: 'Too many attempts. Please try again in a few minutes.',
});

export const rideRateLimiter: RequestHandler = createRateLimiter({
  name: 'rides',
  windowSeconds: 60,
  max: 10,
  keys: (req) => [req.user ? `user:${req.user.id}` : `ip:${clientIp(req)}`],
  message: 'Too many ride requests. Please slow down.',
  onRedisFailure: 'open',
});

export const generalRateLimiter: RequestHandler = createRateLimiter({
  name: 'general',
  windowSeconds: 60,
  max: 120,
  keys: (req) => [`ip:${clientIp(req)}`],
  skip: (req) => req.path === '/' || req.method === 'OPTIONS',
  onRedisFailure: 'open',
});

export const uploadRateLimiter: RequestHandler = createRateLimiter({
  name: 'upload',
  windowSeconds: 60,
  max: 30,
  keys: (req) => [req.user ? `user:${req.user.id}` : `ip:${clientIp(req)}`],
  message: 'Too many uploads. Please slow down.',
  onRedisFailure: 'open',
});

export const driverDocumentDownloadRateLimiter: RequestHandler = createRateLimiter({
  name: 'driver-document-download',
  windowSeconds: 60,
  max: 60,
  keys: (req) => [req.user ? `user:${req.user.id}` : `ip:${clientIp(req)}`],
  message: 'Too many download requests. Please slow down.',
  onRedisFailure: 'open',
});

/** Counted apart from `/upload`, so KYC uploads never use up the shared upload allowance. */
export const driverDocumentUploadRateLimiter: RequestHandler = createRateLimiter({
  name: 'driver-document-upload',
  windowSeconds: 60,
  max: 30,
  keys: (req) => [req.user ? `user:${req.user.id}` : `ip:${clientIp(req)}`],
  message: 'Too many uploads. Please slow down.',
  onRedisFailure: 'open',
});

/** Part 15 location ingestion: high-frequency but still bounded and abuse-protected. */
export const locationUpdateRateLimiter: RequestHandler = createRateLimiter({
  name: 'location-update',
  windowSeconds: 60,
  max: 180,
  keys: (req) => [
    { key: req.user ? `user:${req.user.id}` : `ip:${clientIp(req)}`, max: 180 },
    { key: `ip:${clientIp(req)}`, max: 300 },
  ],
  message: 'Too many location updates. Please slow down.',
  onRedisFailure: 'closed',
});

export const locationReadRateLimiter: RequestHandler = createRateLimiter({
  name: 'location-read',
  windowSeconds: 60,
  max: 180,
  keys: (req) => [
    { key: req.user ? `user:${req.user.id}` : `ip:${clientIp(req)}`, max: 180 },
    { key: `ip:${clientIp(req)}`, max: 300 },
  ],
  message: 'Too many location requests. Please slow down.',
  onRedisFailure: 'closed',
});
