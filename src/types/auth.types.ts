import { UserRole } from '@prisma/client';
import type { AuthContext } from './auth-context';

export interface JwtPayload {
  sub: string;
  email?: string | null;
  role: UserRole;
  sessionId?: string;
  jti?: string;
  iat?: number;
  iatMs?: number;
  exp?: number;
}

export interface AuthenticatedUser {
  id: string;
  email?: string;
  role: string;
  sessionId?: string;
  jti?: string;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
      /** Set by `authenticate`: the pipeline's view of the caller. */
      auth?: AuthContext;
      /** Set by the request-context middleware for every request. */
      requestId?: string;
      correlationId?: string;
      /** Set by layer 3 (operator scope): the Operator the signed-in caller acts for. */
      operatorId?: string;
      /** Set by `requireCustomer`: the signed-in Customer. */
      customerId?: string;
    }
  }
}
