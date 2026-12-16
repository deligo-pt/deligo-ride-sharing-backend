import type { OperatorDocumentType } from '@prisma/client';

export const ONBOARDING_DOCUMENT_FIELDS = {
  imtLicenceCertificateKey: 'IMT_LICENCE_CERTIFICATE',
  representativeIdFrontKey: 'REPRESENTATIVE_ID_FRONT',
  representativeIdBackKey: 'REPRESENTATIVE_ID_BACK',
  proofOfRegisteredAddressKey: 'PROOF_OF_REGISTERED_ADDRESS',
  companyRegistrationCertificateKey: 'COMPANY_REGISTRATION_CERTIFICATE',
  ibanProofKey: 'IBAN_PROOF',
} as const satisfies Record<string, OperatorDocumentType>;

export type OnboardingDocumentField = keyof typeof ONBOARDING_DOCUMENT_FIELDS;

export const ONBOARDING_DOCUMENT_FIELD_NAMES = Object.keys(
  ONBOARDING_DOCUMENT_FIELDS,
) as OnboardingDocumentField[];

export const ONBOARDING_DOCUMENT_EXPIRY_FIELDS = {
  representativeIdFrontKey: 'representativeIdFrontExpiresAt',
  representativeIdBackKey: 'representativeIdBackExpiresAt',
  proofOfRegisteredAddressKey: 'proofOfRegisteredAddressExpiresAt',
  companyRegistrationCertificateKey: 'companyRegistrationCertificateExpiresAt',
  ibanProofKey: 'ibanProofExpiresAt',
} as const satisfies Partial<Record<OnboardingDocumentField, string>>;

export const REQUIRED_ONBOARDING_DOCUMENT_TYPES: readonly OperatorDocumentType[] =
  ONBOARDING_DOCUMENT_FIELD_NAMES.map((field) => ONBOARDING_DOCUMENT_FIELDS[field]);

export const EDITABLE_OPERATOR_STATUSES = ['DRAFT', 'REJECTED'] as const;
