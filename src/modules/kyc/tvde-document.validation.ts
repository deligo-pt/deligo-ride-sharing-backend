import { z } from 'zod';
import { storedFileUrlSchema } from '../upload/upload.validation';
import { TVDE_DOCUMENTS_FOLDER } from '../upload/upload.constant';

export const TVDE_DOCUMENT_URL_KEYS = [
  'companyRegistrationCertificateUrl',
  'nifCertificateUrl',
  'imtLicenceCertificateUrl',
  'proofOfRegisteredAddressUrl',
  'representativeAuthorityUrl',
  'operatorLiabilityInsuranceUrl',
  'otherDocumentUrl',
] as const;

export type TvdeDocumentUrlKey = (typeof TVDE_DOCUMENT_URL_KEYS)[number];
export type DocumentUrls = Partial<Record<TvdeDocumentUrlKey, string>>;

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
const text = (label: string, max: number) =>
  z
    .string({ error: `${label} must be a string` })
    .trim()
    .min(1, `${label} cannot be empty`)
    .max(max, `${label} must be at most ${max} characters`)
    .nullable();

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
const email = (label: string) =>
  z
    .string({ error: `${label} must be a string` })
    .trim()
    .toLowerCase()
    .pipe(z.email({ error: `${label} must be a valid email` }))
    .nullable();

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
const phone = (label: string) =>
  z
    .string({ error: `${label} must be a string` })
    .trim()
    .regex(/^\+?[0-9\s()-]{6,20}$/, `${label} must be a valid phone number`)
    .nullable();

const nif = z
  .string({ error: 'NIF must be a string' })
  .trim()
  .regex(/^\d{9}$/, 'NIF must be exactly 9 digits')
  .nullable();

const nullableDate = z.coerce.date().nullable();

const businessDetailsBody = z
  .object({
    legalCompanyName: text('Legal company name', 255).optional(),
    companyRegistrationNum: text('Company registration number', 50).optional(),
    nif: nif.optional(),
    registeredAddress: text('Registered address', 500).optional(),
    contactEmail: email('Contact email').optional(),
    contactPhone: phone('Contact phone').optional(),
    imtLicenceNumber: text('IMT licence number', 50).optional(),
    licenceIssuedAt: nullableDate.optional(),
    licenceExpiresAt: nullableDate.optional(),
    representativeName: text('Representative name', 255).optional(),
    representativeEmail: email('Representative email').optional(),
    representativePhone: phone('Representative phone').optional(),
    representativeRole: text('Representative role', 100).optional(),
  })
  .refine((d) => Object.values(d).some((v) => v !== undefined), {
    message: 'Send at least one business detail field',
  })
  .refine(
    (d) => !d.licenceIssuedAt || !d.licenceExpiresAt || d.licenceExpiresAt > d.licenceIssuedAt,
    {
      message: 'licenceExpiresAt must be after licenceIssuedAt',
      path: ['licenceExpiresAt'],
    },
  );

const documentUrl = storedFileUrlSchema(TVDE_DOCUMENTS_FOLDER).optional();

const submitTvdeDocumentsBody = z
  .object({
    companyRegistrationCertificateUrl: documentUrl,
    nifCertificateUrl: documentUrl,
    imtLicenceCertificateUrl: documentUrl,
    proofOfRegisteredAddressUrl: documentUrl,
    representativeAuthorityUrl: documentUrl,
    operatorLiabilityInsuranceUrl: documentUrl,
    otherDocumentUrl: documentUrl,
    issuedAt: z.coerce.date().optional(),
    expiresAt: z.coerce.date().optional(),
  })
  .refine((d) => TVDE_DOCUMENT_URL_KEYS.some((key) => d[key] !== undefined), {
    message: 'Upload at least one document',
  })
  .refine((d) => !d.issuedAt || !d.expiresAt || d.expiresAt > d.issuedAt, {
    message: 'expiresAt must be after issuedAt',
    path: ['expiresAt'],
  });

export type UpsertBusinessDetailsInput = z.infer<typeof businessDetailsBody>;
export type SubmitTvdeDocumentsInput = z.infer<typeof submitTvdeDocumentsBody>;

export const TvdeOperatorValidation = {
  upsertBusinessDetails: { body: businessDetailsBody },
  submitDocuments: { body: submitTvdeDocumentsBody },
};
