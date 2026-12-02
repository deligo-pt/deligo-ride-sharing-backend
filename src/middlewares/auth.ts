import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { UserRole } from '@prisma/client';
import prisma from '../config/db';
import { config } from '../config';
import { redis } from '../utils/redis';
import { isAccessTokenRevoked } from '../utils/revocation';
import { JwtPayload } from '../types/auth.types';
import { UnauthorizedError, ForbiddenError } from '../utils/errors';

/** These roles stay PENDING_VERIFICATION while they complete onboarding. */
const ONBOARDING_ROLES: ReadonlySet<UserRole> = new Set([
  'DRIVER',
  'FLEET_MANAGER',
  'TVDE_OPERATOR',
]);

/**
 * Reads the account from the database on every request, so that suspending or soft-deleting a user
 * (even directly in the database) takes effect at once, whether or not Redis heard about it.
 */
async function assertAccountUsable({ sub, sessionId }: JwtPayload): Promise<void> {
  const account = await prisma.user.findUnique({
    where: { id: sub },
    select: {
      role: true,
      status: true,
      isDeleted: true,
      sessions: { where: { id: sessionId ?? '' }, select: { revokedReason: true } },
    },
  });

  const isUsable =
    account !== null &&
    !account.isDeleted &&
    (account.status === 'ACTIVE' ||
      (account.status === 'PENDING_VERIFICATION' && ONBOARDING_ROLES.has(account.role)));

  if (!isUsable) {
    throw new UnauthorizedError('This account is not active. Please contact customer support.');
  }

  // Rotated sessions are left to the Redis markers: requests already in flight may still use them.
  const reason = account.sessions[0]?.revokedReason;
  if (reason && reason !== 'ROTATED') {
    throw new UnauthorizedError('Session has been revoked. Please sign in again.');
  }
}

export async function verifyAccessToken(token: string): Promise<JwtPayload> {
  const secret = config.jwt.accessSecret;
  let payload: JwtPayload;

  try {
    payload = jwt.verify(token, secret) as JwtPayload;
  } catch {
    if (config.jwt.secret !== secret) {
      try {
        payload = jwt.verify(token, config.jwt.secret) as JwtPayload;
      } catch {
        throw new UnauthorizedError('Invalid or expired token');
      }
    } else {
      throw new UnauthorizedError('Invalid or expired token');
    }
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

//

export function authorize(...allowedRoles: UserRole[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      throw new UnauthorizedError('Authentication required');
    }

    if (!allowedRoles.includes(req.user.role as UserRole)) {
      throw new ForbiddenError(`Access denied. Required roles: ${allowedRoles.join(', ')}`);
    }

    next();
  };
}

export function requireRole(...allowedRoles: string[]) {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user) {
        throw new UnauthorizedError('Authentication required');
      }

      let effectiveRole = req.user.role;
      if (effectiveRole === 'ADMIN' && allowedRoles.includes('SUPER_ADMIN')) {
        const adminProfile = await prisma.adminProfile.findUnique({
          where: { userId: req.user.id },
        });
        if (adminProfile?.accessLabel === 'SUPER_ADMIN') {
          effectiveRole = 'SUPER_ADMIN';
        }
      }

      if (!allowedRoles.includes(effectiveRole) && !allowedRoles.includes(req.user.role)) {
        throw new ForbiddenError(`Access denied. Required roles: ${allowedRoles.join(', ')}`);
      }

      req.user.role = effectiveRole;
      next();
    } catch (err) {
      next(err);
    }
  };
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
