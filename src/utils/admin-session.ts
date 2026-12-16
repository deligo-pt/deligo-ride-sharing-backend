import { config } from '../config';

/**
 * The limits on an administrator's session (Admin spec 11.3): it needs a proven second factor, it
 * ends after a short time without use, and it ends for good a few hours after the sign-in however
 * often it is refreshed.
 */

export interface AdminSessionFacts {
  mfaVerifiedAt: Date | null;
  authenticatedAt: Date;
  lastActiveAt: Date;
}

export type AdminSessionProblem = 'MFA_MISSING' | 'IDLE' | 'EXPIRED';

export const adminSessionEndsAt = (authenticatedAt: Date): Date =>
  new Date(authenticatedAt.getTime() + config.security.adminSessionAbsoluteMs);

export const adminSessionProblem = (
  session: AdminSessionFacts,
  now: number = Date.now(),
): AdminSessionProblem | null => {
  if (!session.mfaVerifiedAt) return 'MFA_MISSING';
  if (adminSessionEndsAt(session.authenticatedAt).getTime() <= now) return 'EXPIRED';
  if (now - session.lastActiveAt.getTime() > config.security.adminSessionIdleTimeoutMs) {
    return 'IDLE';
  }
  return null;
};

/** How stale `lastActiveAt` may get before a request writes it again. */
export const adminActivityWriteIntervalMs = (): number =>
  Math.min(60_000, config.security.adminSessionIdleTimeoutMs / 4);
