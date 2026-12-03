import { Request, Response } from 'express';
import { config } from '../../config';
import type { AuthTokens, ClientInfo } from './auth.interface';
import {
  MOBILE_PLATFORMS,
  NATIVE_APP_USER_AGENT,
  PORTAL_COOKIE_PREFIX,
  PORTAL_HEADER,
  REFRESH_COOKIE_NAME,
  REFRESH_COOKIE_PATH,
} from './auth.constant';
import { PORTALS, portalForRole, type Portal } from '../../utils/accountStatus';
import { BadRequestError } from '../../utils/errors';

export function getClientInfo(req: Request): ClientInfo {
  const forwardedFor = req.headers['x-forwarded-for'];
  const ipAddress = Array.isArray(forwardedFor)
    ? forwardedFor[0]
    : typeof forwardedFor === 'string'
      ? forwardedFor.split(',')[0]?.trim()
      : req.ip || req.socket.remoteAddress;

  return {
    userAgent: req.headers['user-agent'],
    ipAddress,
  };
}

const cookieAttributes = (): {
  httpOnly: true;
  secure: boolean;
  sameSite: 'lax' | 'strict' | 'none';
  path: string;
} => ({
  httpOnly: true,
  secure: config.sameSiteCookie === 'none' ? true : config.isProduction,
  sameSite: config.sameSiteCookie,
  path: REFRESH_COOKIE_PATH,
});

export const portalCookieName = (portal: Portal): string => `${PORTAL_COOKIE_PREFIX}${portal}`;

/**
 * Browsers share cookies between pages on one host (and, for the host, between ports), so a single
 * "refreshToken" cookie would let the customer, driver, operator and admin portals overwrite one
 * another's session. Each portal gets its own cookie, chosen by the role of the signed-in user.
 * The pre-portal cookie is cleared so it cannot linger and be mistaken for this one.
 */
export function setRefreshTokenCookie(
  res: Response,
  token: string,
  maxAgeDays: number,
  role: string,
): void {
  res.clearCookie(REFRESH_COOKIE_NAME, cookieAttributes());
  res.cookie(portalCookieName(portalForRole(role)), token, {
    ...cookieAttributes(),
    maxAge: maxAgeDays * 24 * 60 * 60 * 1000,
  });
}

/** Clears the cookie of one portal (when the role is known) and always the pre-portal cookie. */
export function clearRefreshTokenCookie(res: Response, role?: string): void {
  res.clearCookie(REFRESH_COOKIE_NAME, cookieAttributes());
  if (role) res.clearCookie(portalCookieName(portalForRole(role)), cookieAttributes());
}

export function clearPortalRefreshCookie(res: Response, portal: Portal): void {
  res.clearCookie(REFRESH_COOKIE_NAME, cookieAttributes());
  res.clearCookie(portalCookieName(portal), cookieAttributes());
}

export interface RefreshCookie {
  token?: string;
  /** Set when the token came from a portal cookie, so it can be held to that portal. */
  portal?: Portal;
}

/**
 * Finds the refresh cookie to use. A client that talks to several portals names the one it means
 * with `X-Auth-Portal`; without it, exactly one portal cookie must be present. Several with no
 * hint is ambiguous and is refused rather than guessed.
 */
export function readRefreshCookie(req: Request): RefreshCookie {
  const cookies = (req.cookies ?? {}) as Record<string, string | undefined>;
  const hinted = req.headers[PORTAL_HEADER];
  const hint = (Array.isArray(hinted) ? hinted[0] : hinted)?.trim().toLowerCase();

  if (hint) {
    const portal = PORTALS.find((p) => p === hint);
    if (!portal) throw new BadRequestError('Unknown portal');
    const token = cookies[portalCookieName(portal)];
    return token ? { token, portal } : { token: cookies[REFRESH_COOKIE_NAME] };
  }

  const present = PORTALS.filter((p) => cookies[portalCookieName(p)]);
  if (present.length > 1) {
    throw new BadRequestError(
      'More than one portal session is present. Send the X-Auth-Portal header to choose one.',
      undefined,
      'AMBIGUOUS_PORTAL',
    );
  }
  if (present.length === 1) {
    return { token: cookies[portalCookieName(present[0])], portal: present[0] };
  }
  return { token: cookies[REFRESH_COOKIE_NAME] };
}

/** The portal named by `X-Auth-Portal`; undefined when absent, refused when unknown. */
export function readPortalHint(req: Request): Portal | undefined {
  const hinted = req.headers[PORTAL_HEADER];
  const hint = (Array.isArray(hinted) ? hinted[0] : hinted)?.trim().toLowerCase();
  if (!hint) return undefined;
  const portal = PORTALS.find((p) => p === hint);
  if (!portal) throw new BadRequestError('Unknown portal');
  return portal;
}

/**
 * The portal a shared password route is used for. Required: without it a shared route could not
 * tell an admin sign-in from a driver one, and would accept any role on any app.
 */
export function requirePasswordPortal(req: Request): 'driver' | 'operator' | 'admin' {
  const portal = readPortalHint(req);
  if (!portal) {
    throw new BadRequestError(
      'The X-Auth-Portal header is required (driver, operator or admin).',
      undefined,
      'AUTH_PORTAL_REQUIRED',
    );
  }
  if (portal === 'customer') {
    throw new BadRequestError(
      'Customers do not have a password. Use /auth/customer/request-otp and /auth/verify-otp.',
      undefined,
      'AUTH_PORTAL_NO_PASSWORD',
    );
  }
  return portal;
}

export function isMobileClient(req: Request): boolean {
  const header = req.headers['x-client-platform'] ?? req.headers['x-platform'];
  const platform = (Array.isArray(header) ? header[0] : header)?.trim().toLowerCase();
  if (platform) return MOBILE_PLATFORMS.has(platform);

  const body = req.body as { includeRefreshToken?: unknown } | undefined;
  if (body?.includeRefreshToken === true) return true;

  return NATIVE_APP_USER_AGENT.test(req.headers['user-agent'] ?? '');
}

export function tokensWithoutRefresh(tokens: AuthTokens): {
  accessToken: string;
  expiresIn: number;
} {
  return { accessToken: tokens.accessToken, expiresIn: tokens.expiresIn };
}

export function tokensForClient(
  req: Request,
  tokens: AuthTokens,
): { accessToken: string; expiresIn: number; refreshToken?: string } {
  return isMobileClient(req)
    ? {
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        expiresIn: tokens.expiresIn,
      }
    : tokensWithoutRefresh(tokens);
}
