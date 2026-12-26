import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';

/** Identifiers that follow one request, job or event through every call it makes (Part 22 §22.3). */
export interface ExecutionContext {
  correlationId: string;
  requestId?: string;
  traceId: string;
  spanId: string;
}

const storage = new AsyncLocalStorage<ExecutionContext>();

export const currentContext = (): ExecutionContext | undefined => storage.getStore();

export const runInContext = <T>(context: ExecutionContext, work: () => T): T =>
  storage.run(context, work);

export const newTraceId = (): string => randomBytes(16).toString('hex');
export const newSpanId = (): string => randomBytes(8).toString('hex');

/** Reads the trace id of a W3C `traceparent` header. Anything malformed is ignored. */
export const traceIdFrom = (traceparent: string | undefined): string | undefined => {
  const match = /^[\da-f]{2}-([\da-f]{32})-[\da-f]{16}-[\da-f]{2}$/.exec(traceparent ?? '');
  return match && !/^0+$/.test(match[1]) ? match[1] : undefined;
};

/** The context of a job or an event: it keeps the correlation id of whatever caused it. */
export const backgroundContext = (correlationId: string): ExecutionContext => ({
  correlationId,
  traceId: newTraceId(),
  spanId: newSpanId(),
});
