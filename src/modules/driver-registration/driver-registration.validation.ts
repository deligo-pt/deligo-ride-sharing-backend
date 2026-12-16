import { z } from 'zod';
import { isSupportedCountry, type CountryCode } from 'libphonenumber-js';
import { storedFileUrlSchema } from '../upload/upload.validation';
import {
  MINIMUM_DRIVER_AGE,
  PORTUGUESE_POSTAL_CODE,
  dateOfBirthProblem,
  isValidNif,
} from './driver-registration.policy';

const text = (field: string, max: number) =>
  z
    .string({ error: `${field} must be a string` })
    .trim()
    .min(1, `${field} must not be empty`)
    .max(max, `${field} must be at most ${max} characters`);

/** Left out, null or blank all mean "no value". */
const optionalText = (field: string, max: number) =>
  z
    .string({ error: `${field} must be a string` })
    .trim()
    .max(max, `${field} must be at most ${max} characters`)
    .nullish()
    .transform((value) => value || null);

/** Replaces the stored address as a whole. */
const addressSchema = z.strictObject({
  streetName: text('streetName', 255),
  buildingNumber: text('buildingNumber', 32),
  addressLine2: optionalText('addressLine2', 255),
  postalCode: z
    .string({ error: 'postalCode is required' })
    .trim()
    .regex(PORTUGUESE_POSTAL_CODE, 'postalCode must be a Portuguese postal code, e.g. "1000-001"'),
  city: text('city', 120),
  municipality: optionalText('municipality', 120),
  district: optionalText('district', 120),
  countryCode: z
    .string({ error: 'countryCode is required' })
    .trim()
    .toUpperCase()
    .pipe(z.literal('PT', { error: 'Only addresses in Portugal (PT) are supported' })),
});

const save = z.strictObject({
  firstName: text('firstName', 100).optional(),
  lastName: text('lastName', 100).optional(),
  profilePicture: storedFileUrlSchema('avatars').optional(),
  dateOfBirth: z
    .string({ error: 'dateOfBirth must be a date (YYYY-MM-DD)' })
    .superRefine((value, ctx) => {
      const problem = dateOfBirthProblem(value, new Date());
      if (!problem) return;
      ctx.addIssue({
        code: 'custom',
        message:
          problem === 'UNDERAGE'
            ? `Drivers must be at least ${MINIMUM_DRIVER_AGE} years old`
            : 'dateOfBirth must be a real past date (YYYY-MM-DD)',
      });
    })
    .optional(),
  nationality: z
    .string()
    .trim()
    .toUpperCase()
    .refine((code) => isSupportedCountry(code as CountryCode), {
      message: 'nationality must be an ISO 3166-1 alpha-2 code, for example "PT"',
    })
    .optional(),
  nif: z
    .string()
    .trim()
    .refine(isValidNif, 'nif must be a valid Portuguese NIF (9 digits with a valid check digit)')
    .optional(),
  imtDriverRegistrationNumber: text('imtDriverRegistrationNumber', 50).optional(),
  address: addressSchema.optional(),
});

const list = z.object({
  status: z.enum(['DRAFT', 'SUBMITTED', 'COMPLETED', 'CANCELLED']).optional(),
  method: z.enum(['SELF', 'OPERATOR_INVITED']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

const byId = z.object({ id: z.string().uuid('Invalid registration ID') });

/** The reviewer's reason for the audit log. No personal data. */
const complete = z.object({ reason: z.string().trim().min(3).max(500).optional() }).optional();

export type CompleteRegistrationInput = z.infer<typeof complete>;
export type SaveRegistrationInput = z.infer<typeof save>;
export type ListRegistrationsQuery = z.infer<typeof list>;

export const DriverRegistrationValidation = {
  save: { body: save },
  list: { query: list },
  byId: { params: byId },
  complete: { params: byId, body: complete },
};
