import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { UserRole } from '@prisma/client';
import prisma from '../config/db';
import { config } from '../config';
import { redis } from '../utils/redis';
import { isAccessTokenRevoked, isSuspendedRideCancelSession } from '../utils/revocation';
import { JwtPayload } from '../types/auth.types';
import { UnauthorizedError, AccessDeniedError } from '../utils/errors';
import { isAdminRole, roleSatisfies } from '../utils/roles';
import { adminActivityWriteIntervalMs, adminSessionProblem } from '../utils/admin-session';
import { getAccountBlock, ACCOUNT_BLOCK_MESSAGES } from '../utils/accountStatus';
import type { UserStatus } from '@prisma/client';

export interface AccountSnapshot {
  status: UserStatus;
  roles: UserRole[];
}

async function assertAccountUsable({ sub, sessionId, role }: JwtPayload): Promise<AccountSnapshot> {
  if (!sessionId) {
    throw new UnauthorizedError('Invalid or expired token');
  }

  const account = await prisma.user.findUnique({
    where: { id: sub },
    select: {
      role: true,
      status: true,
      isDeleted: true,
      roleBindings: { where: { revokedAt: null }, select: { role: true } },
      sessions: {
        where: { id: sessionId },
        select: {
          isRevoked: true,
          revokedReason: true,
          expiresAt: true,
          mfaVerifiedAt: true,
          authenticatedAt: true,
          lastActiveAt: true,
        },
      },
    },
  });

  if (getAccountBlock(account)) {
    throw new UnauthorizedError('This account is not active. Please contact customer support.');
  }

  const user = account!;

  if (user.role !== role) {
    throw new UnauthorizedError('Your access has changed. Please sign in again.');
  }

  const session = user.sessions[0];
  if (
    !session ||
    session.expiresAt.getTime() <= Date.now() ||
    (session.isRevoked && session.revokedReason !== 'ROTATED')
  ) {
    throw new UnauthorizedError('Session has been revoked. Please sign in again.');
  }

  if (isAdminRole(user.role)) {
    if (adminSessionProblem(session)) {
      throw new UnauthorizedError('Your session has expired. Please sign in again.');
    }
    if (Date.now() - session.lastActiveAt.getTime() >= adminActivityWriteIntervalMs()) {
      await prisma.session.updateMany({
        where: { id: sessionId },
        data: { lastActiveAt: new Date() },
      });
    }
  }

  return { status: user.status, roles: user.roleBindings.map((binding) => binding.role) };
}

async function inspectAccessToken(
  token: string,
): Promise<{ payload: JwtPayload; account: AccountSnapshot }> {
  let payload: JwtPayload;

  try {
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

  const account = await assertAccountUsable(payload);

  return { payload, account };
}

function assertAccountActive(account: AccountSnapshot): void {
  if (account.status !== 'ACTIVE') {
    throw new AccessDeniedError(
      'AUTH_ACCOUNT_PENDING_VERIFICATION',
      ACCOUNT_BLOCK_MESSAGES.NOT_ACTIVE,
    );
  }
}

export async function verifyAccessToken(token: string): Promise<JwtPayload> {
  const { payload, account } = await inspectAccessToken(token);
  assertAccountActive(account);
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

function authenticateWith(options: { allowPendingVerification: boolean }) {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      const authHeader = req.headers.authorization;

      if (!authHeader || !authHeader.startsWith('Bearer ')) {
        throw new UnauthorizedError('No bearer token provided');
      }

      const { payload, account } = await inspectAccessToken(authHeader.slice(7));

      if (!options.allowPendingVerification) assertAccountActive(account);

      req.user = {
        id: payload.sub,
        email: payload.email ?? undefined,
        role: payload.role,
        sessionId: payload.sessionId,
        jti: payload.jti,
      };
      req.auth = {
        userId: payload.sub,
        sessionId: payload.sessionId!,
        accountStatus: account.status,
        roles: new Set(account.roles),
        actingRole: payload.role,
        requestId: req.requestId ?? '',
        correlationId: req.correlationId ?? '',
        ipAddress: req.ip ?? '',
        userAgent: req.headers['user-agent'] ?? '',
      };
      next();
    } catch (err) {
      next(err);
    }
  };
}

export const authenticate = authenticateWith({ allowPendingVerification: false });

export const authenticateOnboarding = authenticateWith({ allowPendingVerification: true });

async function suspendedCustomer(req: Request) {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) return null;
  let payload: JwtPayload;
  try {
    payload = jwt.verify(header.slice(7), config.jwt.accessSecret, {
      algorithms: ['HS256'],
    }) as JwtPayload;
  } catch {
    return null;
  }
  if (payload.role !== 'CUSTOMER' || !payload.sessionId) return null;
  if (payload.jti && (await redis.get(`blacklist:token:${payload.jti}`))) return null;
  if (!(await isSuspendedRideCancelSession(payload.sub, payload.sessionId))) return null;

  const account = await prisma.user.findUnique({
    where: { id: payload.sub },
    select: {
      status: true,
      isDeleted: true,
      roleBindings: { where: { revokedAt: null }, select: { role: true } },
    },
  });
  if (!account || account.isDeleted || account.status !== 'SUSPENDED') return null;
  return { payload, roles: account.roleBindings.map((binding) => binding.role) };
}

export async function authenticateRideCancel(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const suspended = await suspendedCustomer(req);
    if (!suspended) {
      await authenticate(req, res, next);
      return;
    }
    const { payload, roles } = suspended;
    req.user = {
      id: payload.sub,
      email: payload.email ?? undefined,
      role: payload.role,
      sessionId: payload.sessionId,
      jti: payload.jti,
    };
    req.auth = {
      userId: payload.sub,
      sessionId: payload.sessionId!,
      accountStatus: 'SUSPENDED',
      roles: new Set(roles),
      actingRole: payload.role,
      requestId: req.requestId ?? '',
      correlationId: req.correlationId ?? '',
      ipAddress: req.ip ?? '',
      userAgent: req.headers['user-agent'] ?? '',
    };
    next();
  } catch (err) {
    next(err);
  }
}

export function authorize(...allowedRoles: UserRole[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user || !req.auth) {
      throw new UnauthorizedError('Authentication required');
    }

    if (!roleSatisfies(req.user.role, allowedRoles) || !req.auth.roles.has(req.auth.actingRole)) {
      throw new AccessDeniedError(
        'RBAC_ROLE_FORBIDDEN',
        `Access denied. Required roles: ${allowedRoles.join(', ')}`,
      );
    }

    next();
  };
}

export function requireRole(...allowedRoles: UserRole[]): ReturnType<typeof authorize> {
  return authorize(...allowedRoles);
}

export async function optionalAuthenticate(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  if (req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
    return authenticateOnboarding(req, res, () => {
      next();
    });
  }
  next();
}
