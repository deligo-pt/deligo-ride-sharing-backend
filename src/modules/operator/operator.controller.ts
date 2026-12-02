import { OperatorService } from './operator.service';
import {
  BankDetailsInput,
  BusinessDetailsInput,
  DocumentsInput,
  LocationDetailsInput,
  SubmitOnboardingInput,
} from './operator.validation';
import { sendResponse } from '../../utils/sendResponse';
import { catchAsync } from '../../utils/catchAsync';

const getOnboardingStatus = catchAsync(async (req, res) => {
  const result = await OperatorService.getOnboardingStatus(req.user!.id);
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Onboarding status retrieved successfully',
    data: result,
  });
});

const updateBusinessDetails = catchAsync(async (req, res) => {
  const result = await OperatorService.updateBusinessDetails(
    req.user!.id,
    req.body as BusinessDetailsInput,
  );
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Business details updated successfully',
    data: result,
  });
});

/** PATCH /api/v1/operator/onboarding/location — Step 4 */
const updateLocationDetails = catchAsync(async (req, res) => {
  const result = await OperatorService.updateLocationDetails(
    req.user!.id,
    req.body as LocationDetailsInput,
  );
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Location details updated successfully',
    data: result,
  });
});

/** PATCH /api/v1/operator/onboarding/bank — Step 5 */
const updateBankDetails = catchAsync(async (req, res) => {
  const result = await OperatorService.updateBankDetails(
    req.user!.id,
    req.body as BankDetailsInput,
  );
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Bank details updated successfully',
    data: result,
  });
});

/** PATCH /api/v1/operator/onboarding/documents — Step 6 */
const updateDocuments = catchAsync(async (req, res) => {
  const result = await OperatorService.updateDocuments(req.user!.id, req.body as DocumentsInput);
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Documents updated successfully',
    data: result,
  });
});

/** POST /api/v1/operator/onboarding/submit — Step 7: accept terms, sign, submit for review */
const submitOnboarding = catchAsync(async (req, res) => {
  const result = await OperatorService.submitOnboarding(
    req.user!.id,
    req.body as SubmitOnboardingInput,
  );
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Onboarding submitted for review',
    data: result,
  });
});

export const OperatorController = {
  getOnboardingStatus,
  updateBusinessDetails,
  updateLocationDetails,
  updateBankDetails,
  updateDocuments,
  submitOnboarding,
};
