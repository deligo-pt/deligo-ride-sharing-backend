import type { OperatorDocumentType } from '@prisma/client';

/**
 * Body field of PATCH /operator/onboarding/documents -> the document type it is stored under.
 * (`photoUrl` is not a document: it is stored on the operator itself.)
 */
export const ONBOARDING_DOCUMENT_FIELDS = {
  imtLicenceCertificateUrl: 'IMT_LICENCE_CERTIFICATE',
  representativeIdFrontUrl: 'REPRESENTATIVE_ID_FRONT',
  representativeIdBackUrl: 'REPRESENTATIVE_ID_BACK',
  proofOfRegisteredAddressUrl: 'PROOF_OF_REGISTERED_ADDRESS',
  companyRegistrationCertificateUrl: 'COMPANY_REGISTRATION_CERTIFICATE',
  ibanProofUrl: 'IBAN_PROOF',
} as const satisfies Record<string, OperatorDocumentType>;

export type OnboardingDocumentField = keyof typeof ONBOARDING_DOCUMENT_FIELDS;

export const ONBOARDING_DOCUMENT_FIELD_NAMES = Object.keys(
  ONBOARDING_DOCUMENT_FIELDS,
) as OnboardingDocumentField[];

/** Documents that must be on file before an Operator can submit onboarding for review. */
export const REQUIRED_ONBOARDING_DOCUMENT_TYPES: readonly OperatorDocumentType[] =
  ONBOARDING_DOCUMENT_FIELD_NAMES.map((field) => ONBOARDING_DOCUMENT_FIELDS[field]);

/** Statuses in which the Operator may still edit its onboarding data. */
export const EDITABLE_OPERATOR_STATUSES = ['DRAFT', 'REJECTED'] as const;
