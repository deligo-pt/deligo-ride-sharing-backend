import type { NextFunction, Request, Response } from 'express';
import { config } from '../config';
import { AccessDeniedError, UnauthorizedError } from '../utils/errors';
import { STEP_UP_HEADER, StepUpService } from '../utils/step-up';
import { isAdminRole } from '../utils/roles';
import type { StepUpScope } from '../types/auth-context';

/**
 * Verifies the `X-Step-Up-Token` of the request against one of `scopes` and records the proof on
 * `req.auth`. Throws when it is missing or wrong; a Redis failure throws too (fail closed).
 *
 * Applies to administrators, who obtain tokens from `POST /auth/step-up` with their second factor.
 * The Customer and Driver routes that declare a scope are not enforced yet: those roles have no
 * factor to prove. ADMIN_STEP_UP_ENFORCED=false switches the check off outside production.
 */
export async function assertStepUp(req: Request, scopes: readonly StepUpScope[]): Promise<void> {
  if (!config.security.adminStepUpEnforced || scopes.length === 0) return;
  if (!req.auth) throw new UnauthorizedError('Authentication required');
  if (!isAdminRole(req.auth.actingRole)) return;

  const raw = req.headers[STEP_UP_HEADER];
  const token = Array.isArray(raw) ? raw[0] : raw;
  if (!token) {
    throw new AccessDeniedError('AUTH_STEP_UP_REQUIRED', 'Please verify your identity again.');
  }
  const proof = await StepUpService.verify({
    token,
    userId: req.auth.userId,
    sessionId: req.auth.sessionId,
    scopes,
  });
  if (!proof) {
    throw new AccessDeniedError('AUTH_STEP_UP_INVALID', 'Your verification is no longer valid.');
  }
  req.auth.stepUp = proof;
}

/** Accepts a proof for any one of the listed scopes. */
export function requireStepUp(...scopes: StepUpScope[]) {
  if (scopes.length === 0) throw new Error('requireStepUp needs at least one scope');
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      await assertStepUp(req, scopes);
      next();
    } catch (err) {
      next(err);
    }
  };
}
