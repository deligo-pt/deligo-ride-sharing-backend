import { config } from '../config';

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
  if (!session.mfaVerifiedAt && config.security.adminMfaEnabled) return 'MFA_MISSING';
  if (adminSessionEndsAt(session.authenticatedAt).getTime() <= now) return 'EXPIRED';
  if (now - session.lastActiveAt.getTime() > config.security.adminSessionIdleTimeoutMs) {
    return 'IDLE';
  }
  return null;
};

export const adminActivityWriteIntervalMs = (): number =>
  Math.min(60_000, config.security.adminSessionIdleTimeoutMs / 4);
