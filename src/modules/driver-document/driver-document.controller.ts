import { adminActionContext } from '../admin/admin-actor';
import type { UserRole } from '@prisma/client';
import { catchAsync } from '../../utils/catchAsync';
import { BadRequestError } from '../../utils/errors';
import { sendResponse } from '../../utils/sendResponse';
import { DriverDocumentService } from './driver-document.service';
import { DriverDocumentQueryService } from './driver-document.query.service';
import { DriverDocumentVersionService } from './driver-document.version.service';
import type {
  DriverRecordsQuery,
  HistoryQuery,
  PendingVersionsQuery,
  ReconcileInput,
  ReviewVersionInput,
  SubmitDocumentInput,
  UploadDocumentFileInput,
} from './driver-document.validation';

const uploadFile = catchAsync(async (req, res) => {
  if (!req.file) {
    throw new BadRequestError('Please attach a file in the "file" field.', undefined, 'NO_FILE');
  }

  const result = await DriverDocumentService.uploadDocumentFile(
    req.user!.id,
    req.file,
    req.body as UploadDocumentFileInput,
  );

  res.setHeader('Cache-Control', 'no-store');
  sendResponse(res, {
    statusCode: 201,
    success: true,
    message: 'Document file uploaded successfully',
    data: result,
  });
});

const getDownloadUrl = catchAsync(async (req, res) => {
  const result = await DriverDocumentService.createDownloadUrl(
    { id: req.user!.id, role: req.user!.role as UserRole, ip: req.ip },
    req.params.fileId as string,
  );

  res.setHeader('Cache-Control', 'no-store');
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Download link created',
    data: result,
  });
});

const submitDocument = catchAsync(async (req, res) => {
  const result = await DriverDocumentVersionService.submitDocument(
    req.user!.id,
    req.body as SubmitDocumentInput,
  );
  sendResponse(res, {
    statusCode: 201,
    success: true,
    message: 'Document submitted for review',
    data: result,
  });
});

const getPendingVersions = catchAsync(async (req, res) => {
  const { items, meta } = await DriverDocumentVersionService.getPendingVersions(
    req.query as unknown as PendingVersionsQuery,
  );
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Documents awaiting review retrieved successfully',
    meta,
    data: { items },
  });
});

const reviewVersion = catchAsync(async (req, res) => {
  const result = await DriverDocumentVersionService.reviewVersion(
    adminActionContext(req),
    req.params.recordId as string,
    req.body as ReviewVersionInput,
  );
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: result.outcome === 'UNCHANGED' ? 'Document was already reviewed' : 'Document reviewed',
    data: result,
  });
});

const getMyDocuments = catchAsync(async (req, res) => {
  const result = await DriverDocumentQueryService.getMyDocuments(req.user!.id);
  res.setHeader('Cache-Control', 'no-store');
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Documents retrieved successfully',
    data: result,
  });
});

const getMyHistory = catchAsync(async (req, res) => {
  const { items, meta } = await DriverDocumentQueryService.getMyHistory(
    req.user!.id,
    req.query as unknown as HistoryQuery,
  );
  res.setHeader('Cache-Control', 'no-store');
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Document history retrieved successfully',
    meta,
    data: { items },
  });
});

const getDriverRecords = catchAsync(async (req, res) => {
  const { meta, ...data } = await DriverDocumentQueryService.getDriverRecords(
    req.params.driverProfileId as string,
    req.query as unknown as DriverRecordsQuery,
  );
  res.setHeader('Cache-Control', 'no-store');
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Driver documents retrieved successfully',
    meta,
    data,
  });
});

const reconcileRecord = catchAsync(async (req, res) => {
  const result = await DriverDocumentVersionService.reconcileRecord(
    adminActionContext(req),
    req.params.recordId as string,
    req.body as ReconcileInput,
  );
  res.setHeader('Cache-Control', 'no-store');
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message:
      result.outcome === 'UNCHANGED' ? 'Nothing to reconcile' : 'Document reconciled successfully',
    data: result,
  });
});

export const DriverDocumentController = {
  getMyDocuments,
  getMyHistory,
  getDriverRecords,
  reconcileRecord,
  uploadFile,
  getDownloadUrl,
  submitDocument,
  getPendingVersions,
  reviewVersion,
};
