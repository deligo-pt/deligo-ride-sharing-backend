import { NextFunction, Request, Response } from 'express';
import { AppError } from '../utils/errors';

const BODY_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

const hasBody = (req: Request): boolean =>
  req.headers['transfer-encoding'] !== undefined || Number(req.headers['content-length'] ?? 0) > 0;

export const requireJsonBody = (req: Request, _res: Response, next: NextFunction): void => {
  if (BODY_METHODS.has(req.method) && hasBody(req) && !req.is('application/json')) {
    next(new AppError('Content-Type must be application/json.', 415, 'UNSUPPORTED_MEDIA_TYPE'));
    return;
  }
  next();
};
