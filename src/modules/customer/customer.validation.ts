import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { customerError, type CustomerErrorCode } from './customer.errors';

/**
 * Request shapes of the customer routes. Bodies are strict, and a rejected value is never echoed:
 * the response names the fields and a code.
 */

const NO_CONTROL = /^[^\p{Cc}]*$/u;

const text = (min: number, max: number) =>
  z
    .string()
    .transform((value) => value.normalize('NFC').trim())
    .pipe(z.string().min(min).max(max).regex(NO_CONTROL));

const personName = z
  .string()
  .transform((value) => value.normalize('NFC').trim())
  .pipe(
    z
      .string()
      .min(1)
      .max(80)
      .regex(/^[\p{L}\p{M} '’-]+$/u),
  );

const version = z.number().int().min(0);

const profileUpdate = z
  .object({ firstName: personName.optional(), lastName: personName.optional(), version })
  .strict()
  .refine((body) => body.firstName !== undefined || body.lastName !== undefined, {
    message: 'firstName or lastName is required',
  });

const labelType = z.enum(['HOME', 'WORK', 'FAVORITE']);
const addressFields = {
  labelType,
  label: text(1, 40).optional(),
  formattedAddress: text(1, 300),
  locality: text(1, 100).nullable().optional(),
  postalCode: z
    .string()
    .regex(/^\d{4}-\d{3}$/)
    .nullable()
    .optional(),
  countryCode: z.literal('PT').optional(),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  placeReference: text(1, 255).nullable().optional(),
  additionalInfo: text(0, 200).nullable().optional(),
};

const addressCreate = z.object({ ...addressFields, makeDefault: z.boolean().optional() }).strict();
const addressUpdate = z.object(addressFields).partial().strict();

const relationship = z.enum([
  'SPOUSE_OR_PARTNER',
  'PARENT',
  'CHILD',
  'SIBLING',
  'FRIEND',
  'COLLEAGUE',
  'OTHER',
]);
const phoneInput = z.string().min(3).max(32);

const contactCreate = z
  .object({
    fullName: text(1, 100),
    phoneNumber: phoneInput,
    relationship,
    isPrimary: z.boolean().optional(),
    attestation: z.literal(true),
  })
  .strict();

const contactUpdate = z
  .object({
    fullName: text(1, 100).optional(),
    phoneNumber: phoneInput.optional(),
    relationship: relationship.optional(),
    isPrimary: z.boolean().optional(),
    attestation: z.literal(true).optional(),
  })
  .strict()
  // A new number is a new person to have asked.
  .refine((body) => body.phoneNumber === undefined || body.attestation === true, {
    path: ['attestation'],
    message: 'attestation is required with a new number',
  });

const preferencesUpdate = z
  .object({
    language: z.enum(['pt-PT', 'en']).optional(),
    accessibilityNeeds: z
      .array(
        z.enum([
          'WHEELCHAIR_USER',
          'MOBILITY_ASSISTANCE',
          'ASSISTANCE_ANIMAL',
          'VISUAL_IMPAIRMENT',
          'HEARING_IMPAIRMENT',
          'OTHER_SUPPORT_NEEDED',
        ]),
      )
      .max(6)
      .optional(),
    preferredVehicleCategory: text(1, 50).nullable().optional(),
    receiptDelivery: z.enum(['EMAIL', 'IN_APP_ONLY']).optional(),
    defaultRideInstructions: text(0, 200).nullable().optional(),
    version: version.optional(),
  })
  .strict();

const deactivate = z
  .object({
    reasonCode: z.enum(['NO_LONGER_NEEDED', 'PRIVACY_CONCERN', 'OTHER']).optional(),
    deactivateAccount: z.boolean().optional(),
    version,
  })
  .strict();

const reactivate = z.object({ version }).strict();

const adminStatusChange = z
  .object({
    reasonCode: z.string().regex(/^[A-Z][A-Z0-9_]{2,63}$/),
    note: z.string().max(500).optional(),
    version,
  })
  .strict();

const adminList = z
  .object({
    status: z
      .enum(['PENDING_VERIFICATION', 'ACTIVE', 'SUSPENDED', 'DEACTIVATED', 'DELETED_ANONYMIZED'])
      .optional(),
    statusSource: z
      .enum(['SELF', 'ADMIN', 'USER_CASCADE', 'SYSTEM', 'ROLE_REVOKED', 'ERASURE'])
      .optional(),
    createdFrom: z.coerce.date().optional(),
    createdTo: z.coerce.date().optional(),
    q: z.string().min(1).max(64).optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict();

const piiQuery = z.object({ reason: z.string().min(3).max(500) }).strict();
const customerParams = z.object({ customerId: z.string().min(1).max(64) });

export type ProfileUpdateDto = z.infer<typeof profileUpdate>;
export type AddressCreateDto = z.infer<typeof addressCreate>;
export type AddressUpdateDto = z.infer<typeof addressUpdate>;
export type ContactCreateDto = z.infer<typeof contactCreate>;
export type ContactUpdateDto = z.infer<typeof contactUpdate>;
export type PreferencesUpdateDto = z.infer<typeof preferencesUpdate>;
export type DeactivateDto = z.infer<typeof deactivate>;
export type AdminStatusChangeDto = z.infer<typeof adminStatusChange>;
export type AdminListQuery = z.infer<typeof adminList>;

/** A place, without the label and default flags: what `PATCH /profile` takes for Home and Work. */
export const addressPlace = addressCreate.omit({
  labelType: true,
  label: true,
  makeDefault: true,
});
export type AddressPlaceDto = z.infer<typeof addressPlace>;

export const CustomerSchemas = {
  profileUpdate,
  addressCreate,
  addressUpdate,
  contactCreate,
  contactUpdate,
  preferencesUpdate,
  deactivate,
  reactivate,
  adminStatusChange,
  adminList,
  piiQuery,
  customerParams,
};

const FIELD_CODES: Record<string, CustomerErrorCode> = {
  latitude: 'CUSTOMER_ADDRESS_INVALID_COORDINATES',
  longitude: 'CUSTOMER_ADDRESS_INVALID_COORDINATES',
  postalCode: 'CUSTOMER_ADDRESS_POSTAL_CODE_INVALID',
  attestation: 'CUSTOMER_EMERGENCY_CONTACT_ATTESTATION_REQUIRED',
  language: 'CUSTOMER_LANGUAGE_UNSUPPORTED',
};

/** Body validation that answers with the module's own 422 codes (spec 12.1). */
export const validateBody =
  (schema: z.ZodType, fallback: CustomerErrorCode) =>
  async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = await schema.safeParseAsync(req.body ?? {});
      if (parsed.success) {
        req.body = parsed.data;
        return next();
      }
      const fields = parsed.error.issues.map((issue) => String(issue.path[0] ?? 'body'));
      const specific = fields.map((field) => FIELD_CODES[field]).find(Boolean);
      throw customerError(
        specific ?? fallback,
        'Some fields are invalid.',
        [...new Set(fields)].map((path) => ({ path, message: 'Invalid value' })),
      );
    } catch (err) {
      next(err);
    }
  };
