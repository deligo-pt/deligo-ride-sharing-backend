import type { CancellationSource } from '@prisma/client';
import { ConfigProvider } from '../settings/config.provider';
import {
  INTERNAL_ONLY_REASONS,
  OTHER_REASON,
  REASON_SETTING,
} from './cancellation-refund.constant';
import { CancellationRefundErrors } from './cancellation-refund.errors';

/** §5.5. A reason is a code from the list of the person cancelling, plus an optional explanation. */

export interface ClassifiedReason {
  code: string;
  description: string | null;
}

const looksLikeCode = (text: string): boolean => /^[A-Z][A-Z0-9]*(_[A-Z0-9]+)+$/.test(text);

type Person = Exclude<CancellationSource, 'SYSTEM'>;

const reasonsFor = (source: Person): Promise<string[]> =>
  ConfigProvider.getJson<string[]>(REASON_SETTING[source]);

/**
 * Older clients send only free text: it is kept as the explanation of OTHER, unless it is itself a
 * code.
 */
const classify = async (
  source: Person,
  input: { reasonCode?: string; reason?: string },
): Promise<ClassifiedReason> => {
  const text = input.reason?.trim() || null;
  const allowed = await reasonsFor(source);
  const named =
    input.reasonCode ?? (text && (allowed.includes(text) || looksLikeCode(text)) ? text : null);
  if (named && !allowed.includes(named)) throw CancellationRefundErrors.reasonInvalid();
  const code = named ?? OTHER_REASON;
  const description = text === code ? null : text;
  if (
    code === OTHER_REASON &&
    !description &&
    (await ConfigProvider.getBoolean('cancellation.reasons.other_requires_explanation'))
  ) {
    throw CancellationRefundErrors.reasonExplanationRequired();
  }
  return { code, description };
};

const assertAllowed = async (source: Person, code: string): Promise<void> => {
  if (!(await reasonsFor(source)).includes(code)) throw CancellationRefundErrors.reasonInvalid();
};

/** What people outside support may read. */
const publicReason = (code: string): string | null =>
  INTERNAL_ONLY_REASONS.includes(code) ? null : code;

export const CancellationReasonService = { classify, assertAllowed, publicReason };
