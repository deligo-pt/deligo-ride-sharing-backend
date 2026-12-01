// tvde-operator-document.constant.ts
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
