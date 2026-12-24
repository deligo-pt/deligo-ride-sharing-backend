import { config } from '../../config';
import { currentContext, newSpanId, runInContext } from './execution-context';
import { log } from './logger';

export type SpanAttributes = Record<string, string | number | boolean | null | undefined>;

const elapsedMs = (startedAt: number): number =>
  Math.round((performance.now() - startedAt) * 100) / 100;

/** Reports a finished step whose duration is already known, such as one database query. */
export const recordSpan = (
  span: string,
  durationMs: number,
  attributes: SpanAttributes = {},
): void => {
  if (!config.tracing.enabled || !currentContext()) return;
  log('info', 'trace.span', { span, durationMs, ...attributes });
};

/**
 * Runs one step of a request, job or event as a span. Spans are log entries that share a `traceId`;
 * `parentSpanId` rebuilds the tree. Off unless TRACING_ENABLED=true.
 */
export const withSpan = async <T>(
  span: string,
  attributes: SpanAttributes,
  work: () => Promise<T>,
): Promise<T> => {
  const parent = currentContext();
  if (!config.tracing.enabled || !parent) return work();
  return runInContext({ ...parent, spanId: newSpanId() }, async () => {
    const startedAt = performance.now();
    const finish = (outcome: 'ok' | 'error'): void =>
      log('info', 'trace.span', {
        span,
        parentSpanId: parent.spanId,
        durationMs: elapsedMs(startedAt),
        outcome,
        ...attributes,
      });
    try {
      const result = await work();
      finish('ok');
      return result;
    } catch (err) {
      finish('error');
      throw err;
    }
  });
};
