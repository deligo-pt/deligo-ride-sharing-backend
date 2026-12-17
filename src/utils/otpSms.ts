/**
 * Lets phones fill a texted code in by themselves. Both parts are optional:
 *
 * - Android SMS Retriever: the message carries the app's 11-character hash and is at most 140 bytes.
 * - WebOTP (and iOS domain-bound codes): the last line starts with `@<domain> #<code>`.
 *
 * With both set they share the last line, `@<domain> #<code> <hash>`: the hash stays at the end, and
 * the origin-bound code format ignores text after the code.
 */
export interface OtpSmsAutofill {
  androidAppHash?: string;
  webOtpDomain?: string;
}

const SMS_RETRIEVER_MAX_BYTES = 140;

export const formatOtpSms = (
  body: string,
  code: string,
  { androidAppHash, webOtpDomain }: OtpSmsAutofill,
): string => {
  const lastLine = [webOtpDomain && `@${webOtpDomain} #${code}`, androidAppHash]
    .filter(Boolean)
    .join(' ');
  if (!lastLine) return body;

  const message = `${body}\n\n${lastLine}`;
  if (!androidAppHash || Buffer.byteLength(message) <= SMS_RETRIEVER_MAX_BYTES) return message;

  // Too long for SMS Retriever: keep the code and the hash, drop the sentence around them.
  return `Deligo: ${code}\n\n${lastLine}`;
};
