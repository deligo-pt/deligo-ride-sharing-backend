import { format } from 'node:util';
import { config } from '../../config';
import { redactContacts, redactForLog } from '../../utils/redact';
import { currentContext } from './execution-context';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
type ConsoleMethod = 'info' | 'warn' | 'error';

const RANK: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };

const isEnabled = (level: LogLevel): boolean => RANK[level] >= RANK[config.logging.level];
const methodFor = (level: LogLevel): ConsoleMethod => (level === 'debug' ? 'info' : level);

/** Set once `installStructuredConsole` has replaced the console, so a line is not wrapped twice. */
let native: Pick<Console, ConsoleMethod> | null = null;
let serviceName = 'app';

const toJsonLine = (level: LogLevel, fields: Record<string, unknown>): string =>
  JSON.stringify({
    timestamp: new Date().toISOString(),
    level,
    service: serviceName,
    environment: config.appEnv,
    ...currentContext(),
    ...fields,
  });

/** One structured entry. Personal data and secrets are removed by field name and by pattern. */
export const log = (level: LogLevel, event: string, fields: Record<string, unknown> = {}): void => {
  if (!isEnabled(level)) return;
  const safe = redactForLog(fields) as Record<string, unknown>;
  const line =
    config.logging.format === 'json'
      ? toJsonLine(level, { event, ...safe })
      : `[${event}] ${JSON.stringify(safe)}`;
  (native ?? console)[methodFor(level)](line);
};

const parseObject = (args: unknown[]): Record<string, unknown> | null => {
  const [first] = args;
  if (args.length !== 1 || typeof first !== 'string' || !first.startsWith('{')) return null;
  try {
    return redactForLog(JSON.parse(first)) as Record<string, unknown>;
  } catch {
    return null;
  }
};

/**
 * Turns every console line of the process into one JSON object with the correlation ids, so log
 * storage needs one format. Lines that are JSON already keep their fields.
 */
export const installStructuredConsole = (service: string): void => {
  serviceName = service;
  if (config.logging.format !== 'json' || native) return;
  const original = {
    info: console.info.bind(console),
    warn: console.warn.bind(console),
    error: console.error.bind(console),
  };
  native = original;
  const replace = (level: LogLevel) => {
    return (...args: unknown[]): void => {
      if (!isEnabled(level)) return;
      const fields = parseObject(args) ?? { message: redactContacts(format(...args)) };
      original[methodFor(level)](toJsonLine(level, fields));
    };
  };
  Object.assign(console, { debug: replace('debug'), log: replace('info') });
  console.info = replace('info');
  console.warn = replace('warn');
  console.error = replace('error');
};
