import crypto from 'crypto';
import { Request, Response, NextFunction, RequestHandler } from 'express';
import { redis } from '../utils/redis';
import { RateLimitError } from '../utils/errors';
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

type RateLimitKeys = Array<string | undefined | null>;

export interface RateLimitOptions {
  name: string;
  windowSeconds: number;
  max: number;
  /** What the request is counted against. Entries that are missing or empty are skipped. */
  keys?: (req: Request) => RateLimitKeys | Promise<RateLimitKeys>;
  maxFor?: (index: number) => number;
  skip?: (req: Request) => boolean;
  message?: string;
}

export const hashKey = (value: string): string =>
  crypto.createHash('sha256').update(value.trim().toLowerCase()).digest('hex').slice(0, 32);

const clientIp = (req: Request): string => req.ip ?? req.socket.remoteAddress ?? 'unknown';

export function createRateLimiter(options: RateLimitOptions): RequestHandler {
  const { name, windowSeconds, max, keys, maxFor, skip, message } = options;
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
        const identities = (keys ? await keys(req) : [`ip:${clientIp(req)}`]).filter(
          (k): k is string => Boolean(k),
        );
        const results = await Promise.all(
          identities.map(async (id, index) => {
            const [count, ttl] = (await redis.eval(
              INCR_WITH_TTL_LUA,
              1,
              `rl:${name}:${id}`,
              String(windowMs),
            )) as [number, number];
            const limit = maxFor ? maxFor(index) : max;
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
        console.error(`[RATE-LIMIT:${name}] Redis error — failing open:`, (err as Error).message);
        next();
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

// The limiter runs before validation, so it must normalize contacts exactly as validation does.
// Otherwise spellings such as "+351912345678 ext. 7" would each get a fresh per-contact allowance.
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

export const authRateLimiter: RequestHandler = createRateLimiter({
  name: 'auth',
  windowSeconds: 15 * 60,
  max: 10,
  keys: (req) => [
    `ip:${clientIp(req)}:${req.baseUrl}${req.path}`,
    ...['email', 'contactNumber', 'authSessionId', 'token'].map((field) => {
      const value = bodyString(req, field);
      return value ? `id:${field}:${hashKey(value)}` : undefined;
    }),
  ],
  maxFor: (index) => (index === 0 ? 20 : 10),
  message: 'Too many attempts. Please try again in a few minutes.',
});

/** For signed-in contact verification. Also bounds how fast numbers and emails can be probed. */
export const contactRateLimiter: RequestHandler = createRateLimiter({
  name: 'contact',
  windowSeconds: 15 * 60,
  max: 10,
  keys: (req) => [`ip:${clientIp(req)}:${req.path}`, req.user && `user:${req.user.id}:${req.path}`],
  maxFor: (index) => (index === 0 ? 20 : 10),
  message: 'Too many attempts. Please try again in a few minutes.',
});

/**
 * Only the server knows which account a reset session belongs to. A contact sent by the client could
 * be left out or varied, so it is read from the session.
 */
const passwordResetContact = async (resetSessionId: string): Promise<string | undefined> => {
  const raw = await redis.get(passwordResetSessionKey(resetSessionId));
  return raw ? (JSON.parse(raw) as ResetOtpSession).target : undefined;
};

/**
 * For checking password reset codes: per IP address, per reset session, and per account across all
 * of its reset sessions. The five-guess limit per session is enforced separately, in the service.
 */
export const passwordResetVerifyRateLimiter: RequestHandler = createRateLimiter({
  name: 'pwd-reset-verify',
  windowSeconds: 15 * 60,
  max: 10,
  keys: async (req) => {
    const resetSessionId = bodyString(req, 'resetSessionId');
    const contact = resetSessionId ? await passwordResetContact(resetSessionId) : undefined;
    return [
      `ip:${clientIp(req)}`,
      resetSessionId && `session:${hashKey(resetSessionId)}`,
      contact && `contact:${hashKey(contact)}`,
    ];
  },
  maxFor: (index) => (index === 0 ? 20 : 10),
  message: 'Too many attempts. Please try again in a few minutes.',
});

export const rideRateLimiter: RequestHandler = createRateLimiter({
  name: 'rides',
  windowSeconds: 60,
  max: 10,
  keys: (req) => [req.user ? `user:${req.user.id}` : `ip:${clientIp(req)}`],
  message: 'Too many ride requests. Please slow down.',
});

export const generalRateLimiter: RequestHandler = createRateLimiter({
  name: 'general',
  windowSeconds: 60,
  max: 120,
  keys: (req) => [`ip:${clientIp(req)}`],
  skip: (req) => req.path === '/' || req.method === 'OPTIONS',
});

export const uploadRateLimiter: RequestHandler = createRateLimiter({
  name: 'upload',
  windowSeconds: 60,
  max: 30,
  keys: (req) => [req.user ? `user:${req.user.id}` : `ip:${clientIp(req)}`],
  message: 'Too many uploads. Please slow down.',
});
