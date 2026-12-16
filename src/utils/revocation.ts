import { config } from '../config';
import { redis } from './redis';
import type { JwtPayload } from '../types/auth.types';

const TTL_SLACK_SECONDS = 60;
const FALLBACK_TTL_SECONDS = 30 * 60;

const userKey = (userId: string): string => `revoked:user:${userId}`;
const sessionKey = (sessionId: string): string => `revoked:session:${sessionId}`;

export function durationToSeconds(value: string): number | null {
  const match = /^(\d+)\s*(s|m|h|d|w)?$/i.exec(value.trim());
  if (!match) return null;
  const unit = (match[2] ?? 's').toLowerCase();
  const multiplier = { s: 1, m: 60, h: 3600, d: 86_400, w: 604_800 }[unit] ?? 1;
  return parseInt(match[1], 10) * multiplier;
}

export function maxAccessTokenTtlSeconds(): number {
  const lifetime = durationToSeconds(config.jwt.accessExpiresIn);
  return (lifetime || FALLBACK_TTL_SECONDS) + TTL_SLACK_SECONDS;
}

export async function revokeUserAccessTokens(userId: string): Promise<void> {
  await redis.set(userKey(userId), String(Date.now()), 'EX', maxAccessTokenTtlSeconds());
}

export async function revokeSessionAccessTokens(sessionId: string): Promise<void> {
  await redis.set(sessionKey(sessionId), String(Date.now()), 'EX', maxAccessTokenTtlSeconds());
}

const rideCancelKey = (userId: string): string => `suspension:ride-cancel:${userId}`;

/**
 * ADR-005 §4. Replaces the list of sessions whose access tokens may still cancel a ride after the
 * account was suspended; an empty list withdraws it. It lives no longer than those tokens can.
 */
export async function setSuspendedRideCancelSessions(
  userId: string,
  sessionIds: readonly string[],
): Promise<void> {
  const key = rideCancelKey(userId);
  const write = redis.multi().del(key);
  if (sessionIds.length > 0) {
    write.sadd(key, ...sessionIds).expire(key, maxAccessTokenTtlSeconds());
  }
  await write.exec();
}

export async function isSuspendedRideCancelSession(
  userId: string,
  sessionId: string,
): Promise<boolean> {
  return (await redis.sismember(rideCancelKey(userId), sessionId)) === 1;
}

export async function isAccessTokenRevoked(
  payload: Pick<JwtPayload, 'sub' | 'sessionId' | 'iat' | 'iatMs'>,
): Promise<boolean> {
  const keys = [userKey(payload.sub)];
  if (payload.sessionId) keys.push(sessionKey(payload.sessionId));

  const [userRevokedAt, sessionRevokedAt] = await redis.mget(keys);

  if (sessionRevokedAt) return true;

  if (userRevokedAt) {
    // `iat` is in whole seconds, which would also reject a token issued just after the revocation.
    const issuedAtMs =
      payload.iatMs ?? (payload.iat === undefined ? undefined : payload.iat * 1000);
    if (issuedAtMs === undefined) return true;
    return Number(userRevokedAt) >= issuedAtMs;
  }

  return false;
}
