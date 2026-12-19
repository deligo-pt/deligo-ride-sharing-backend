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
      auth?: AuthContext;
      requestId?: string;
      correlationId?: string;
      operatorId?: string;
      customerId?: string;
      rawBody?: Buffer;
    }
  }
}
