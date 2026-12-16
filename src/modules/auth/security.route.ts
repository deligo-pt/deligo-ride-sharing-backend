import { Router, type NextFunction, type Request, type Response } from 'express';
import { authenticate, authorize } from '../../middlewares/auth';
import { authRateLimiter } from '../../middlewares/rateLimiter';
import { requireJsonBody } from '../../middlewares/requireJsonBody';
import { validateRequest } from '../../middlewares/validateRequest';
import { AuthValidation } from './auth.validation';
import { MfaController } from './mfa.controller';

/**
 * Authenticator enrolment, mounted at /security. Only administrators use a second factor today. A
 * caller is either half-way through signing in (`mfaEnrollmentToken`, which only these two routes
 * accept) or a signed-in administrator replacing their authenticator.
 */
const router: Router = Router();

const administratorUnlessEnrolling = [authenticate, authorize('ADMIN')].map(
  (middleware) => (req: Request, res: Response, next: NextFunction) => {
    if ((req.body as { mfaEnrollmentToken?: unknown } | undefined)?.mfaEnrollmentToken) {
      next();
      return;
    }
    void middleware(req, res, next);
  },
);

router.use(requireJsonBody);

router.post(
  '/mfa/setup',
  authRateLimiter,
  ...administratorUnlessEnrolling,
  validateRequest(AuthValidation.mfaSetup),
  MfaController.setup,
);
router.post(
  '/mfa/verify',
  authRateLimiter,
  ...administratorUnlessEnrolling,
  validateRequest(AuthValidation.mfaVerify),
  MfaController.verify,
);

export const securityRouter = router;
