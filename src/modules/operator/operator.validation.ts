import { z } from 'zod';
import { storedFileUrlSchema } from '../upload/upload.validation';
import { isoUtcDatetimeSchema } from '../kyc/kyc.validation';
import { privateStorageKeySchema } from '../../utils/private-file.util';
import { REQUIRED_ONBOARDING_DOCUMENT_TYPES } from './operator.constant';

const isoDate = (field: string): z.ZodString =>
  z
    .string()
    .datetime({ message: `${field} must be a valid ISO 8601 date (e.g. 2030-12-31T00:00:00Z)` });

/**
 * IMT licence validity. It is captured in onboarding and must be renewed through
 * PATCH /operator/licence, which stays available after approval.
 */
const addLicenceDateIssues = (
  data: { licenceIssuedAt?: string; licenceExpiresAt?: string },
  ctx: z.RefinementCtx,
): void => {
  const now = Date.now();

  const issuedAt = data.licenceIssuedAt ? new Date(data.licenceIssuedAt).getTime() : null;
  if (issuedAt !== null && issuedAt > now) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['licenceIssuedAt'],
      message: 'licenceIssuedAt cannot be in the future',
    });
  }

  if (data.licenceExpiresAt) {
    const expiresAt = new Date(data.licenceExpiresAt).getTime();
    if (expiresAt <= now) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['licenceExpiresAt'],
        message: 'licenceExpiresAt must be in the future',
      });
    }
    if (issuedAt !== null && expiresAt <= issuedAt) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['licenceExpiresAt'],
        message: 'licenceExpiresAt must be after licenceIssuedAt',
      });
    }
  }
};

/** A removed `...Url` field: an error, not silently dropped, so nothing looks saved when it was not. */
const replacedByKey = (keyField: string): z.ZodOptional<z.ZodNever> =>
  z
    .never({
      error: `Public URLs are no longer accepted. Upload with POST /operator/documents/uploads and send ${keyField}.`,
    })
    .optional();

const businessDetailsSchema = z.object({
  tradingName: z.string().trim().min(1, 'Trading name is required'),
  legalCompanyName: z.string().trim().optional(),
  imtLicenceNumber: z.string().trim().min(1, 'IMT licence number is required'),
  nif: z.string().trim().min(1, 'NIF is required'),
  contactEmail: z.string().trim().email('Invalid contact email').optional().or(z.literal('')),
  contactPhone: z.string().trim().optional(),
});

export type BusinessDetailsInput = z.infer<typeof businessDetailsSchema>;

const licenceDatesSchema = z
  .object({
    licenceIssuedAt: isoDate('licenceIssuedAt').optional(),
    licenceExpiresAt: isoDate('licenceExpiresAt'),
    /** Evidence for the Admin who reviews the request: a private storage key. */
    documentKey: privateStorageKeySchema().optional(),
    documentUrl: replacedByKey('documentKey'),
  })
  .superRefine(addLicenceDateIssues);

export type LicenceDatesInput = z.infer<typeof licenceDatesSchema>;

const locationDetailsSchema = z.object({
  latitude: z
    .number()
    .min(-90, 'Latitude must be between -90 and 90')
    .max(90, 'Latitude must be between -90 and 90'),
  longitude: z
    .number()
    .min(-180, 'Longitude must be between -180 and 180')
    .max(180, 'Longitude must be between -180 and 180'),
  street: z.string().trim().min(1, 'Street is required'),
  city: z.string().trim().optional(),
  district: z.string().trim().optional(),
  state: z.string().trim().optional(),
  postalCode: z.string().trim().min(1, 'Postal code is required'),
  country: z.string().trim().min(1, 'Country is required'),
});

export type LocationDetailsInput = z.infer<typeof locationDetailsSchema>;

const bankDetailsSchema = z.object({
  accountHolderName: z.string().trim().min(1, 'Account holder name is required'),
  iban: z
    .string()
    .min(1, 'IBAN is required')
    .transform((val) => val.replace(/\s+/g, '').toUpperCase())
    .refine((val) => /^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$/.test(val), {
      message: 'Invalid IBAN format',
    }),
});

export type BankDetailsInput = z.infer<typeof bankDetailsSchema>;

const documentsSchema = z
  .object({
    // The photo is public. Every document is a private storage key.
    photoUrl: storedFileUrlSchema().optional(),
    imtLicenceCertificateKey: privateStorageKeySchema().optional(),
    representativeIdFrontKey: privateStorageKeySchema().optional(),
    representativeIdBackKey: privateStorageKeySchema().optional(),
    proofOfRegisteredAddressKey: privateStorageKeySchema().optional(),
    companyRegistrationCertificateKey: privateStorageKeySchema().optional(),
    ibanProofKey: privateStorageKeySchema().optional(),
    imtLicenceCertificateUrl: replacedByKey('imtLicenceCertificateKey'),
    representativeIdFrontUrl: replacedByKey('representativeIdFrontKey'),
    representativeIdBackUrl: replacedByKey('representativeIdBackKey'),
    proofOfRegisteredAddressUrl: replacedByKey('proofOfRegisteredAddressKey'),
    companyRegistrationCertificateUrl: replacedByKey('companyRegistrationCertificateKey'),
    ibanProofUrl: replacedByKey('ibanProofKey'),
    // Optional expiry of each document, as an ISO 8601 UTC datetime. Omitted means "not supplied";
    // null and the other malformed values are rejected, so an expiry can be replaced but not cleared.
    representativeIdFrontExpiresAt: isoUtcDatetimeSchema.optional(),
    representativeIdBackExpiresAt: isoUtcDatetimeSchema.optional(),
    proofOfRegisteredAddressExpiresAt: isoUtcDatetimeSchema.optional(),
    companyRegistrationCertificateExpiresAt: isoUtcDatetimeSchema.optional(),
    ibanProofExpiresAt: isoUtcDatetimeSchema.optional(),
    // There is no IMT expiry input here, and sending one is an error rather than being dropped, so
    // the Operator is not told that a date was saved when it was not.
    imtLicenceCertificateExpiresAt: z
      .never({
        error:
          'The IMT licence expiry is not entered by the Operator. An Admin records it after reviewing the licence certificate.',
      })
      .optional(),
  })
  .refine((data) => Object.values(data).some((val) => val !== undefined && val !== ''), {
    message: 'At least one document key or expiry date must be provided',
  });

export type DocumentsInput = z.infer<typeof documentsSchema>;

const submitOnboardingSchema = z
  .object({
    signerType: z.enum(['MYSELF', 'AUTHORIZED_REPRESENTATIVE']),
    representativeName: z.string().trim().optional(),
    representativeIdNumber: z.string().trim().optional(),
    signatureKey: privateStorageKeySchema(),
    termsAccepted: z.literal(true, {
      message: 'You must accept the terms and conditions',
    }),
    privacyAccepted: z.literal(true, {
      message: 'You must accept the privacy policy',
    }),
  })
  .superRefine((data, ctx) => {
    if (
      data.signerType === 'AUTHORIZED_REPRESENTATIVE' &&
      (!data.representativeName || data.representativeName.trim() === '')
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Representative name is required when signerType is AUTHORIZED_REPRESENTATIVE',
        path: ['representativeName'],
      });
    }
  });

export type SubmitOnboardingInput = z.infer<typeof submitOnboardingSchema>;

export const OPERATOR_UPLOAD_TYPES = [...REQUIRED_ONBOARDING_DOCUMENT_TYPES, 'SIGNATURE'] as const;

const uploadSchema = z.strictObject({
  documentType: z.enum(OPERATOR_UPLOAD_TYPES as unknown as [string, ...string[]], {
    error: `documentType must be one of: ${OPERATOR_UPLOAD_TYPES.join(', ')}`,
  }),
});

export type OperatorUploadInput = z.infer<typeof uploadSchema>;

const documentIdParams = z.object({ documentId: z.string().uuid('documentId must be a UUID') });

export const OperatorValidation = {
  upload: { body: uploadSchema },
  documentDownload: { params: documentIdParams },
  businessDetails: { body: businessDetailsSchema },
  licenceDates: { body: licenceDatesSchema },
  locationDetails: { body: locationDetailsSchema },
  bankDetails: { body: bankDetailsSchema },
  documents: { body: documentsSchema },
  submit: { body: submitOnboardingSchema },
};
