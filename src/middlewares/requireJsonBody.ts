import { NextFunction, Request, Response } from 'express';
import { AppError } from '../utils/errors';

const BODY_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Refuses a request that carries a body in anything but JSON. The authentication routes only ever
 * take JSON, and a browser can send `application/x-www-form-urlencoded`, `multipart/form-data` or
 * `text/plain` to any URL from any page without a CORS preflight. Accepting those would let another
 * site submit a login (or any other auth request) in the visitor's browser. JSON needs a preflight,
 * which this API only grants to its own origins.
 *
 * A request with no body at all (logout, logout-all, refresh with a cookie) is not affected.
 * Mount this before anything that reads credentials, including the rate limiters.
 */
const hasBody = (req: Request): boolean =>
  req.headers['transfer-encoding'] !== undefined || Number(req.headers['content-length'] ?? 0) > 0;

export const requireJsonBody = (req: Request, _res: Response, next: NextFunction): void => {
  if (BODY_METHODS.has(req.method) && hasBody(req) && !req.is('application/json')) {
    next(new AppError('Content-Type must be application/json.', 415, 'UNSUPPORTED_MEDIA_TYPE'));
    return;
  }
  next();
};
