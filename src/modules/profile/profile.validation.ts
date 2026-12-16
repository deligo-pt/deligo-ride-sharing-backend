import { addressPlace } from '../customer/customer.validation';
import { z } from 'zod';
import { isSupportedCountry, type CountryCode } from 'libphonenumber-js';
import { contactNumberSchema, emailSchema } from '../auth/auth.validation';
import { storedFileUrlSchema } from '../upload/upload.validation';

/**
 * The phone number is a sign-in identifier, so it may only be set after proving ownership with an
 * SMS code. Rejected loudly (rather than silently stripped) so clients notice.
 */
const phoneNotEditable = z
  .never({
    error:
      'Phone number cannot be changed through profile update. A missing one can be added with POST /profile/me/contact/request-otp',
  })
  .optional();

/** Clients send "en" or "pt" (any case); the database enum is upper case. */
const preferredLanguageSchema = z
  .string()
  .trim()
  .toUpperCase()
  .pipe(z.enum(['EN', 'PT'], { error: "preferredLanguage must be 'en' or 'pt'" }));

const countryCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .refine((code) => isSupportedCountry(code as CountryCode), {
    message: 'countryCode must be an ISO 3166-1 alpha-2 code, for example "PT"',
  });

const updateCustomerBodySchema = z.object({
  firstName: z.string().min(1).optional(),
  lastName: z.string().min(1).optional(),
  phone: phoneNotEditable,
  avatar: storedFileUrlSchema('avatars').optional(),
  countryCode: countryCodeSchema.optional(),
  preferredLanguage: preferredLanguageSchema.optional(),
  // A place with coordinates, or null / "" to remove it. A bare string is accepted only when it
  // is the address already saved.
  homeAddress: z.union([addressPlace, z.string(), z.null()]).optional(),
  workAddress: z.union([addressPlace, z.string(), z.null()]).optional(),
  emergencyContactNumber: z.string().optional(),
});

const updateDriverBodySchema = z.object({
  firstName: z.string().min(1).optional(),
  lastName: z.string().min(1).optional(),
  phone: phoneNotEditable,
  isAvailable: z.boolean().optional(),
  currentLatitude: z.number().optional(),
  currentLongitude: z.number().optional(),
});

/** `type` names the contact being verified; only the matching field may be sent. */
const requestContactOtpBodySchema = z.discriminatedUnion(
  'type',
  [
    z.object({
      type: z.literal('EMAIL'),
      email: emailSchema,
      phone: z.never({ error: 'Do not send phone when type is EMAIL' }).optional(),
    }),
    z.object({
      type: z.literal('PHONE'),
      phone: contactNumberSchema,
      email: z.never({ error: 'Do not send email when type is PHONE' }).optional(),
    }),
  ],
  { error: "type must be 'EMAIL' or 'PHONE'" },
);

const verifyContactOtpBodySchema = z.object({
  authSessionId: z.string().uuid('Invalid session ID'),
  otp: z
    .string()
    .trim()
    .regex(/^\d{6}$/, 'OTP must be 6 digits'),
});

export type UpdateCustomerProfileInput = z.infer<typeof updateCustomerBodySchema>;
export type UpdateDriverProfileInput = z.infer<typeof updateDriverBodySchema>;
export type RequestContactOtpInput = z.infer<typeof requestContactOtpBodySchema>;
export type VerifyContactOtpInput = z.infer<typeof verifyContactOtpBodySchema>;

export const ProfileValidation = {
  updateMyProfile: {
    customer: { body: updateCustomerBodySchema },
    driver: { body: updateDriverBodySchema },
  },
  requestContactOtp: { body: requestContactOtpBodySchema },
  verifyContactOtp: { body: verifyContactOtpBodySchema },
};
