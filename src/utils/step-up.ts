import { createHash, randomBytes } from 'node:crypto';
import type { StepUpScope } from '../types/auth-context';
import redisClient from './redis-client';

/**
 * Short-lived proof that the caller re-verified their identity for one kind of action
 * (Authentication spec 8, `X-Step-Up-Token`). Only the token's hash is stored, bound to the user and
 * the session that obtained it.
 *
 * Nothing issues a token over HTTP yet: `issue` is what the MFA / step-up endpoints will call.
 */

export const STEP_UP_HEADER = 'x-step-up-token';
const DEFAULT_TTL_SECONDS = 5 * 60;

export interface StepUpProof {
  scope: StepUpScope;
  verifiedAt: Date;
  expiresAt: Date;
}

const key = (token: string): string => `stepup:${createHash('sha256').update(token).digest('hex')}`;

interface StoredProof {
  userId: string;
  sessionId: string;
  scope: StepUpScope;
  verifiedAt: number;
  expiresAt: number;
}

const issue = async (input: {
  userId: string;
  sessionId: string;
  scope: StepUpScope;
  ttlSeconds?: number;
}): Promise<string> => {
  const ttl = input.ttlSeconds ?? DEFAULT_TTL_SECONDS;
  const token = randomBytes(32).toString('base64url');
  const now = Date.now();
  const stored: StoredProof = {
    userId: input.userId,
    sessionId: input.sessionId,
    scope: input.scope,
    verifiedAt: now,
    expiresAt: now + ttl * 1000,
  };
  await redisClient.set(key(token), JSON.stringify(stored), 'EX', ttl);
  return token;
};

/**
 * The proof behind `token`, if it belongs to this user and session and covers one of `scopes`.
 * A Redis failure propagates: the caller must deny (fail closed).
 */
const verify = async (input: {
  token: string;
  userId: string;
  sessionId: string;
  scopes: readonly StepUpScope[];
}): Promise<StepUpProof | null> => {
  const raw = await redisClient.get(key(input.token));
  if (!raw) return null;
  const stored = JSON.parse(raw) as StoredProof;
  if (stored.userId !== input.userId || stored.sessionId !== input.sessionId) return null;
  if (!input.scopes.includes(stored.scope) || stored.expiresAt <= Date.now()) return null;
  return {
    scope: stored.scope,
    verifiedAt: new Date(stored.verifiedAt),
    expiresAt: new Date(stored.expiresAt),
  };
};

export const StepUpService = { issue, verify };
