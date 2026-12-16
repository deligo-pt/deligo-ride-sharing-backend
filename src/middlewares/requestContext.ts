import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

/** Ids supplied by a client or proxy are kept only when they are short and plain. */
const SAFE_ID = /^[A-Za-z0-9._:-]{8,128}$/;

const headerId = (req: Request, name: string): string | undefined => {
  const raw = req.headers[name];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === 'string' && SAFE_ID.test(value) ? value : undefined;
};

/**
 * Gives every request a `requestId` (this hop) and a `correlationId` (the whole chain), and returns
 * both to the caller. They are for tracing only and never take part in a decision.
 */
export function requestContext(req: Request, res: Response, next: NextFunction): void {
  req.requestId = headerId(req, 'x-request-id') ?? randomUUID();
  req.correlationId = headerId(req, 'x-correlation-id') ?? req.requestId;
  res.setHeader('X-Request-Id', req.requestId);
  res.setHeader('X-Correlation-Id', req.correlationId);
  next();
}
