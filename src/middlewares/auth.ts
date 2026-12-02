import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { UserRole } from '@prisma/client';
import prisma from '../config/db';
import { config } from '../config';
import { redis } from '../utils/redis';
import { isAccessTokenRevoked } from '../utils/revocation';
import { JwtPayload } from '../types/auth.types';
import { UnauthorizedError, ForbiddenError } from '../utils/errors';
import { roleSatisfies } from '../utils/roles';
import { getAccountBlock } from '../utils/accountStatus';

/**
 * The database is the authority on who the caller is, not the token: the account must still be
 * usable, still hold the role the token claims, and the token's session must still be live.
 */
async function assertAccountUsable({ sub, sessionId, role }: JwtPayload): Promise<void> {
  if (!sessionId) {
    // Every token this server issues carries the session it belongs to.
    throw new UnauthorizedError('Invalid or expired token');
  }

  const account = await prisma.user.findUnique({
    where: { id: sub },
    select: {
      role: true,
      status: true,
      isDeleted: true,
      sessions: {
        where: { id: sessionId },
        select: { isRevoked: true, revokedReason: true, expiresAt: true },
      },
    },
  });

  if (getAccountBlock(account)) {
    throw new UnauthorizedError('This account is not active. Please contact customer support.');
  }
  // `account` is non-null here: getAccountBlock(null) is 'DELETED'.
  const user = account!;

  if (user.role !== role) {
    throw new UnauthorizedError('Your access has changed. Please sign in again.');
  }

  const session = user.sessions[0];
  if (
    !session ||
    session.expiresAt.getTime() <= Date.now() ||
    // A ROTATED session is replaced by its successor, but its access tokens stay valid until they
    // expire so that two in-flight requests do not fail each other. Anything else is a revocation.
    (session.isRevoked && session.revokedReason !== 'ROTATED')
  ) {
    throw new UnauthorizedError('Session has been revoked. Please sign in again.');
  }
}

export async function verifyAccessToken(token: string): Promise<JwtPayload> {
  let payload: JwtPayload;

  try {
    // One secret, one algorithm. There is no fallback to any older secret.
    payload = jwt.verify(token, config.jwt.accessSecret, { algorithms: ['HS256'] }) as JwtPayload;
  } catch {
    throw new UnauthorizedError('Invalid or expired token');
  }

  if (payload.jti) {
    const isBlacklisted = await redis.get(`blacklist:token:${payload.jti}`);
    if (isBlacklisted) {
      throw new UnauthorizedError('Token has been revoked');
    }
  }

  if (await isAccessTokenRevoked(payload)) {
    throw new UnauthorizedError('Session has been revoked. Please sign in again.');
  }

  await assertAccountUsable(payload);

  return payload;
}

export async function assertSessionActive(sessionId: string, userId: string): Promise<void> {
  const session = await prisma.session.findFirst({
    where: { id: sessionId, userId, isRevoked: false, expiresAt: { gt: new Date() } },
    select: { id: true },
  });

  if (!session) {
    throw new UnauthorizedError('Session is no longer active');
  }
}

export async function authenticate(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new UnauthorizedError('No bearer token provided');
    }

    const payload = await verifyAccessToken(authHeader.slice(7));

    req.user = {
      id: payload.sub,
      email: payload.email ?? undefined,
      role: payload.role,
      sessionId: payload.sessionId,
      jti: payload.jti,
    };
    next();
  } catch (err) {
    next(err);
  }
}

export function authorize(...allowedRoles: UserRole[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      throw new UnauthorizedError('Authentication required');
    }

    if (!roleSatisfies(req.user.role, allowedRoles)) {
      throw new ForbiddenError(`Access denied. Required roles: ${allowedRoles.join(', ')}`);
    }

    next();
  };
}

/** Like `authorize`, for routes that name roles as plain strings (SUPER_ADMIN is a real role). */
export function requireRole(...allowedRoles: UserRole[]): ReturnType<typeof authorize> {
  return authorize(...allowedRoles);
}

export async function optionalAuthenticate(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  if (req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
    return authenticate(req, res, () => {
      next();
    });
  }
  next();
}
