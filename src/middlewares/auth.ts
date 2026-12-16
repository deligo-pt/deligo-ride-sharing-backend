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
  /** Roles with a non-revoked binding. */
  roles: UserRole[];
}

/**
 * The database is the authority on who the caller is, not the token: the account must still be
 * usable, still hold the role the token claims, and the token's session must still be live.
 */
async function assertAccountUsable({ sub, sessionId, role }: JwtPayload): Promise<AccountSnapshot> {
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

  // Administrators: a second factor, an idle timeout and an absolute lifetime.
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

  const account = await assertAccountUsable(payload);

  return { payload, account };
}

/** Layer 1's `UserStatus === ACTIVE` gate. */
function assertAccountActive(account: AccountSnapshot): void {
  if (account.status !== 'ACTIVE') {
    throw new AccessDeniedError(
      'AUTH_ACCOUNT_PENDING_VERIFICATION',
      ACCOUNT_BLOCK_MESSAGES.NOT_ACTIVE,
    );
  }
}

/** A valid token for an ACTIVE account. Used by the socket handshake. */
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
      // SUSPENDED, DEACTIVATED, deleted and pending non-onboarding accounts never get this far.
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

/** Layer 1: a live session of an ACTIVE account. The default for every protected route. */
export const authenticate = authenticateWith({ allowPendingVerification: false });

/**
 * Layer 1 for the verification endpoints only (sign-in session management, own profile, KYC,
 * driver registration and documents, Operator onboarding): also accepts a DRIVER or TVDE_OPERATOR
 * account that is still PENDING_VERIFICATION. Never use it for anything that acts on the platform.
 */
export const authenticateOnboarding = authenticateWith({ allowPendingVerification: true });

/** A suspended Customer whose session was live when the account was suspended, or null. */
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

/**
 * For the ride cancel endpoint and nothing else. ADR-005 §4: a suspended Customer may still cancel
 * a ride that has not started. Suspension revokes every session, so the access token they already
 * hold is accepted here until it expires. Everyone else goes through `authenticate`; the ride's
 * own rules decide whether it can still be cancelled.
 */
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

/**
 * Layer 2, role part: the caller's role must be one of `allowedRoles` (SUPER_ADMIN satisfies ADMIN)
 * and still be bound to the account in `UserRoleBinding`.
 */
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
    // Only used by logout, which a pending account must be able to call. A token that does not
    // verify is ignored: the request simply continues anonymously.
    return authenticateOnboarding(req, res, () => {
      next();
    });
  }
  next();
}
