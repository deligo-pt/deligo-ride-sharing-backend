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

  return `Deligo: ${code}\n\n${lastLine}`;
};
