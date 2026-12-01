import { catchAsync } from '../../utils/catchAsync';
import { sendResponse } from '../../utils/sendResponse';
import { TvdeOperatorService } from './tvde-document.service';
import { SubmitTvdeDocumentsInput, UpsertBusinessDetailsInput } from './tvde-document.validation';

const upsertBusinessDetails = catchAsync(async (req, res) => {
  const { operator, created } = await TvdeOperatorService.upsertBusinessDetails(
    req.user!.id,
    req.body as UpsertBusinessDetailsInput,
  );

  sendResponse(res, {
    statusCode: created ? 201 : 200,
    success: true,
    message: created ? 'Business details created' : 'Business details updated',
    data: operator,
  });
});

const submitDocuments = catchAsync(async (req, res) => {
  const result = await TvdeOperatorService.submitDocuments(
    req.user!.id,
    req.body as SubmitTvdeDocumentsInput,
  );

  sendResponse(res, {
    statusCode: 201,
    success: true,
    message: 'Documents submitted successfully',
    data: result,
  });
});

const getCurrentDocuments = catchAsync(async (req, res) => {
  const result = await TvdeOperatorService.getCurrentDocuments(req.user!.id);

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Current documents retrieved successfully',
    data: result,
  });
});

const getDocumentHistory = catchAsync(async (req, res) => {
  const result = await TvdeOperatorService.getDocumentHistory(req.user!.id);

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Document history retrieved successfully',
    data: result,
  });
});

export const TvdeOperatorController = {
  upsertBusinessDetails,
  submitDocuments,
  getCurrentDocuments,
  getDocumentHistory,
};
