import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import {
  newSpanId,
  newTraceId,
  runInContext,
  traceIdFrom,
} from '../infrastructure/monitoring/execution-context';

const SAFE_ID = /^[A-Za-z0-9._:-]{8,128}$/;

const headerId = (req: Request, name: string): string | undefined => {
  const raw = req.headers[name];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === 'string' && SAFE_ID.test(value) ? value : undefined;
};

export function requestContext(req: Request, res: Response, next: NextFunction): void {
  const requestId = headerId(req, 'x-request-id') ?? randomUUID();
  const correlationId = headerId(req, 'x-correlation-id') ?? requestId;
  req.requestId = requestId;
  req.correlationId = correlationId;
  res.setHeader('X-Request-Id', requestId);
  res.setHeader('X-Correlation-Id', correlationId);
  const traceId = traceIdFrom(req.get('traceparent')) ?? newTraceId();
  runInContext({ requestId, correlationId, traceId, spanId: newSpanId() }, next);
}
