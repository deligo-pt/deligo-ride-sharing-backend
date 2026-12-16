import type { Request, RequestHandler } from 'express';
import type { z } from 'zod';
import { createRateLimiter } from '../../middlewares/rateLimiter';
import { assertStepUp } from '../../middlewares/stepUp';
import { MakerCheckerService } from './maker-checker.service';
import type { ApprovalActorContext } from './approval.types';
import type { ApprovalBodies } from './approval.validation';

/** What every route that decides a request shares, here and behind the domain facades. */

export const approvalDecisionLimiter: RequestHandler = createRateLimiter({
  name: 'admin-approval-decide',
  windowSeconds: 60,
  max: 30,
  keys: (req) => [`user:${req.auth?.userId ?? 'anonymous'}`],
  message: 'Too many approval decisions. Please try again in a minute.',
});

export const approvalContext = (req: Request): ApprovalActorContext => {
  const auth = req.auth!;
  return {
    userId: auth.userId,
    sessionId: auth.sessionId,
    requestId: auth.requestId,
    correlationId: auth.correlationId,
    async verifyStepUp(scopes) {
      // The route guard may already have verified the same proof.
      if (!auth.stepUp || !scopes.includes(auth.stepUp.scope)) await assertStepUp(req, scopes);
      return auth.stepUp
        ? { scope: auth.stepUp.scope, verifiedAt: auth.stepUp.verifiedAt }
        : null;
    },
  };
};

export const decisions = {
  approve: (req: Request, approvalId: string) =>
    MakerCheckerService.approve(
      approvalContext(req),
      approvalId,
      req.body as z.infer<typeof ApprovalBodies.approve>,
    ),
  reject: (req: Request, approvalId: string) =>
    MakerCheckerService.reject(
      approvalContext(req),
      approvalId,
      req.body as z.infer<typeof ApprovalBodies.reject>,
    ),
  cancel: (req: Request, approvalId: string) =>
    MakerCheckerService.cancel(
      approvalContext(req),
      approvalId,
      req.body as z.infer<typeof ApprovalBodies.cancel>,
    ),
};
