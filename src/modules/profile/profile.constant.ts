import type { OtpMessage } from '../auth/auth.interface';

/** Returned when a customer tries to change an email or phone that is already verified. */
export const VERIFIED_CONTACT_MESSAGE = 'Verified contact cannot be replaced directly';

const contactEmail = { template: 'contact-verification' } as const;

/**
 * Wording for contact verification codes, by the customer's preferred language. The SMS texts use
 * only characters of the standard SMS alphabet (GSM-7), so the Portuguese one avoids accented
 * letters that would shorten each message segment or be altered in transit.
 */
export const CONTACT_OTP_MESSAGES: Record<'EN' | 'PT', OtpMessage> = {
  EN: {
    ...contactEmail,
    language: 'EN',
    subject: 'Verify your contact - Deligo',
    sms: (code, minutes) =>
      `Deligo: use ${code} to verify your contact. It expires in ${minutes} minutes. Never share this code.`,
  },
  PT: {
    ...contactEmail,
    language: 'PT',
    subject: 'Verifique o seu contacto - Deligo',
    sms: (code, minutes) =>
      `Deligo: ${code} serve para verificar o seu contacto. Expira em ${minutes} minutos. Nunca partilhe este PIN.`,
  },
};
