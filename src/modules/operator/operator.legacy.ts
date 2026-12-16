/**
 * DEPRECATED compatibility layer for the old `/fleet/onboarding/*` routes.
 *
 * Before Sprint 1 a "fleet manager" onboarded a licensed business. That is an Operator now, so
 * these routes forward to the Operator implementation: the same authentication and authorization
 * (TVDE_OPERATOR), the same validation schemas and the same OperatorService. This file only
 * translates field names, in on the request and out on the response, and adds the deprecation
 * headers. No business rule lives here. Remove it once clients use /operator/onboarding/*.
 */
import { Router } from 'express';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { Prisma } from '@prisma/client';
import { authenticateOnboarding, authorize } from '../../middlewares/auth';
import { deprecatedRoute } from '../../middlewares/deprecated';
import { validateRequest } from '../../middlewares/validateRequest';
import { catchAsync } from '../../utils/catchAsync';
import { sendResponse } from '../../utils/sendResponse';
import { OperatorService } from './operator.service';
import { OperatorValidation } from './operator.validation';
import type {
  BankDetailsInput,
  BusinessDetailsInput,
  DocumentsInput,
  LocationDetailsInput,
  SubmitOnboardingInput,
} from './operator.validation';

type OperatorWithDocuments = Prisma.TvdeOperatorGetPayload<{ include: { documents: true } }>;

/** Old request field -> new request field. */
const BUSINESS_FIELDS = {
  businessName: 'tradingName',
  legalBusinessName: 'legalCompanyName',
  licenseNumber: 'imtLicenceNumber',
  nifNumber: 'nif',
  businessEmail: 'contactEmail',
  businessPhone: 'contactPhone',
} as const;

const DOCUMENT_FIELDS = {
  businessLicenseKey: 'imtLicenceCertificateKey',
  idProofFrontKey: 'representativeIdFrontKey',
  idProofBackKey: 'representativeIdBackKey',
  addressProofKey: 'proofOfRegisteredAddressKey',
  activityDocumentKey: 'companyRegistrationCertificateKey',
  // Old URL names still map to the removed fields, which answer with what to send instead.
  businessLicenseUrl: 'imtLicenceCertificateUrl',
  idProofFrontUrl: 'representativeIdFrontUrl',
  idProofBackUrl: 'representativeIdBackUrl',
  addressProofUrl: 'proofOfRegisteredAddressUrl',
  activityDocumentUrl: 'companyRegistrationCertificateUrl',
} as const;

const SUBMIT_FIELDS = { representativeId: 'representativeIdNumber' } as const;

const renameFields =
  (mapping: Record<string, string>): RequestHandler =>
  (req: Request, _res: Response, next: NextFunction): void => {
    if (typeof req.body === 'object' && req.body !== null) {
      const body = req.body as Record<string, unknown>;
      const renamed: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(body)) {
        renamed[mapping[key] ?? key] = value;
      }
      req.body = renamed;
    }
    next();
  };

/** The old `verificationStatus` values. */
const toLegacyStatus = (status: string): string =>
  status === 'DRAFT' ? 'PENDING_VERIFICATION' : status === 'SUBMITTED' ? 'UNDER_REVIEW' : status;

const currentDocumentUrl = (operator: OperatorWithDocuments, type: string): string | null =>
  operator.documents.find((d) => d.isCurrent && d.type === type)?.fileUrl ?? null;

/** The old FleetManagerProfile response, as old clients expect it. */
export interface LegacyFleetProfile {
  id: string;
  userId: string;
  businessName: string | null;
  legalBusinessName: string | null;
  licenseNumber: string | null;
  nifNumber: string | null;
  businessEmail: string | null;
  businessPhone: string | null;
  latitude: number | null;
  longitude: number | null;
  street: string | null;
  city: string | null;
  district: string | null;
  state: string | null;
  postalCode: string | null;
  country: string | null;
  accountHolderName: string | null;
  iban: string | null;
  photoUrl: string | null;
  businessLicenseUrl: string | null;
  idProofFrontUrl: string | null;
  idProofBackUrl: string | null;
  addressProofUrl: string | null;
  activityDocumentUrl: string | null;
  ibanProofUrl: string | null;
  signerType: string | null;
  representativeName: string | null;
  representativeId: string | null;
  signatureUrl: string | null;
  termsAcceptedAt: Date | null;
  privacyAcceptedAt: Date | null;
  verificationStatus: string;
  submittedAt: Date | null;
  reviewedAt: Date | null;
  reviewedById: string | null;
  rejectionReason: string | null;
  adminNote: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** An Operator in the shape of the old FleetManagerProfile response. */
export const toLegacyProfile = (operator: OperatorWithDocuments): LegacyFleetProfile => ({
  id: operator.id,
  userId: operator.userId,
  businessName: operator.tradingName,
  legalBusinessName: operator.legalCompanyName,
  licenseNumber: operator.imtLicenceNumber,
  nifNumber: operator.nif,
  businessEmail: operator.contactEmail,
  businessPhone: operator.contactPhone,
  latitude: operator.latitude,
  longitude: operator.longitude,
  street: operator.street,
  city: operator.city,
  district: operator.district,
  state: operator.state,
  postalCode: operator.postalCode,
  country: operator.country,
  accountHolderName: operator.accountHolderName,
  iban: operator.iban,
  photoUrl: operator.photoUrl,
  businessLicenseUrl: currentDocumentUrl(operator, 'IMT_LICENCE_CERTIFICATE'),
  idProofFrontUrl: currentDocumentUrl(operator, 'REPRESENTATIVE_ID_FRONT'),
  idProofBackUrl: currentDocumentUrl(operator, 'REPRESENTATIVE_ID_BACK'),
  addressProofUrl: currentDocumentUrl(operator, 'PROOF_OF_REGISTERED_ADDRESS'),
  activityDocumentUrl: currentDocumentUrl(operator, 'COMPANY_REGISTRATION_CERTIFICATE'),
  ibanProofUrl: currentDocumentUrl(operator, 'IBAN_PROOF'),
  signerType: operator.signerType,
  representativeName: operator.representativeName,
  representativeId: operator.representativeIdNumber,
  signatureUrl: operator.signatureUrl,
  termsAcceptedAt: operator.termsAcceptedAt,
  privacyAcceptedAt: operator.privacyAcceptedAt,
  verificationStatus: toLegacyStatus(operator.status),
  submittedAt: operator.submittedAt,
  reviewedAt: operator.reviewedAt,
  reviewedById: operator.reviewedById,
  rejectionReason: operator.rejectionReason,
  adminNote: operator.adminNote,
  createdAt: operator.createdAt,
  updatedAt: operator.updatedAt,
});

/** Runs an Operator service call, then answers with the operator in the old profile shape. */
const respondWithProfile = (
  message: string,
  work: (userId: string, body: never) => Promise<unknown>,
): RequestHandler =>
  catchAsync(async (req, res) => {
    const userId = req.user!.id;
    await work(userId, req.body as never);
    const { operator } = await OperatorService.getOnboardingStatus(userId);
    sendResponse(res, {
      statusCode: 200,
      success: true,
      message,
      data: toLegacyProfile(operator),
    });
  });

const getStatus = catchAsync(async (req, res) => {
  const { operator, completedSteps } = await OperatorService.getOnboardingStatus(req.user!.id);
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Onboarding status retrieved successfully',
    data: { profile: toLegacyProfile(operator), completedSteps },
  });
});

const successor = (req: Request): string =>
  `/api/v1/operator${req.baseUrl.replace(/^.*\/fleet/, '')}${req.path}`;

const guard = [authenticateOnboarding, authorize('TVDE_OPERATOR'), deprecatedRoute(successor)];

const router: Router = Router();

router.get('/onboarding/status', ...guard, getStatus);

router.patch(
  '/onboarding/business',
  ...guard,
  renameFields(BUSINESS_FIELDS),
  validateRequest(OperatorValidation.businessDetails),
  respondWithProfile('Business details updated successfully', (userId, body) =>
    OperatorService.updateBusinessDetails(userId, body as BusinessDetailsInput),
  ),
);

router.patch(
  '/onboarding/location',
  ...guard,
  validateRequest(OperatorValidation.locationDetails),
  respondWithProfile('Location details updated successfully', (userId, body) =>
    OperatorService.updateLocationDetails(userId, body as LocationDetailsInput),
  ),
);

router.patch(
  '/onboarding/bank',
  ...guard,
  validateRequest(OperatorValidation.bankDetails),
  respondWithProfile('Bank details updated successfully', (userId, body) =>
    OperatorService.updateBankDetails(userId, body as BankDetailsInput),
  ),
);

router.patch(
  '/onboarding/documents',
  ...guard,
  renameFields(DOCUMENT_FIELDS),
  validateRequest(OperatorValidation.documents),
  respondWithProfile('Documents updated successfully', (userId, body) =>
    OperatorService.updateDocuments(userId, body as DocumentsInput),
  ),
);

router.post(
  '/onboarding/submit',
  ...guard,
  renameFields(SUBMIT_FIELDS),
  validateRequest(OperatorValidation.submit),
  respondWithProfile('Onboarding submitted for review', (userId, body) =>
    OperatorService.submitOnboarding(userId, body as SubmitOnboardingInput),
  ),
);

export const legacyFleetRouter = router;
