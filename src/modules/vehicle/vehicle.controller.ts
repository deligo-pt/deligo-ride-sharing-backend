import type { Request, Response } from 'express';
import { VehicleService } from './vehicle.service';
import {
  AddVehicleDocumentInput,
  AddVehiclePhotosInput,
  AdminListVehiclesQuery,
  CreateVehicleInput,
  OperatorListVehiclesQuery,
  ReviewVehicleDocumentInput,
  ReviewVehicleInput,
  UpdateVehicleInput,
} from './vehicle.validation';
import { sendResponse } from '../../utils/sendResponse';
import { catchAsync } from '../../utils/catchAsync';
import { BadRequestError } from '../../utils/errors';
import { isAdminRole } from '../../utils/roles';
import { adminActionContext } from '../admin/admin-actor';

/** The actor of an action an administrator or an Operator may take. */
const actorWithAudit = (req: Request) => ({
  id: req.user!.id,
  role: req.user!.role,
  operatorId: req.operatorId,
  admin: isAdminRole(req.user!.role) ? adminActionContext(req) : undefined,
});

const sendDownloadLink = (res: Response, data: { url: string; expiresAt: Date }): void => {
  res.setHeader('Cache-Control', 'no-store');
  sendResponse(res, { statusCode: 200, success: true, message: 'Download link issued', data });
};

const uploadDocumentFile = catchAsync(async (req, res) => {
  if (!req.file) {
    throw new BadRequestError('No file uploaded. Please attach a file under the "file" field.');
  }
  const result = await VehicleService.uploadDocumentFile(
    { id: req.user!.id, role: req.user!.role, operatorId: req.operatorId },
    req.file,
  );
  sendResponse(res, {
    statusCode: 201,
    success: true,
    message: 'Document file uploaded successfully',
    data: result,
  });
});

const getDocumentDownloadUrl = catchAsync(async (req, res) => {
  sendDownloadLink(
    res,
    await VehicleService.createDocumentDownloadUrl(
      { id: req.user!.id, role: req.user!.role, operatorId: req.operatorId },
      req.params.id as string,
      req.params.documentId as string,
    ),
  );
});

const getAdminDocumentDownloadUrl = catchAsync(async (req, res) => {
  sendDownloadLink(
    res,
    await VehicleService.createAdminDocumentDownloadUrl(
      adminActionContext(req),
      req.params.id as string,
      req.params.documentId as string,
      req.query.reason as string,
    ),
  );
});

const createVehicle = catchAsync(async (req, res) => {
  const vehicle = await VehicleService.createVehicle(
    { id: req.user!.id, role: req.user!.role, operatorId: req.operatorId },
    req.body as CreateVehicleInput,
  );
  sendResponse(res, {
    statusCode: 201,
    success: true,
    message: 'Vehicle created successfully',
    data: vehicle,
  });
});

const listOperatorVehicles = catchAsync(async (req, res) => {
  const result = await VehicleService.listOperatorVehicles(
    { id: req.user!.id, role: req.user!.role, operatorId: req.operatorId },
    req.query as unknown as OperatorListVehiclesQuery,
  );
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Vehicles retrieved successfully',
    data: result.items,
    meta: result.meta,
  });
});

const getOperatorVehicle = catchAsync(async (req, res) => {
  const vehicle = await VehicleService.getOperatorVehicle(
    { id: req.user!.id, role: req.user!.role, operatorId: req.operatorId },
    req.params.id as string,
  );
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Vehicle retrieved successfully',
    data: vehicle,
  });
});

const updateOperatorVehicle = catchAsync(async (req, res) => {
  const vehicle = await VehicleService.updateOperatorVehicle(
    { id: req.user!.id, role: req.user!.role, operatorId: req.operatorId },
    req.params.id as string,
    req.body as UpdateVehicleInput,
  );
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Vehicle updated successfully',
    data: vehicle,
  });
});

const addVehiclePhotos = catchAsync(async (req, res) => {
  const vehicle = await VehicleService.addVehiclePhotos(
    { id: req.user!.id, role: req.user!.role, operatorId: req.operatorId },
    req.params.id as string,
    req.body as AddVehiclePhotosInput,
  );
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Vehicle photos saved successfully',
    data: vehicle,
  });
});

const submitVehicle = catchAsync(async (req, res) => {
  const vehicle = await VehicleService.submitVehicle(
    { id: req.user!.id, role: req.user!.role, operatorId: req.operatorId },
    req.params.id as string,
  );
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Vehicle submitted for review',
    data: vehicle,
  });
});

const addVehicleDocument = catchAsync(async (req, res) => {
  const vehicle = await VehicleService.addVehicleDocument(
    { id: req.user!.id, role: req.user!.role, operatorId: req.operatorId },
    req.params.id as string,
    req.body as AddVehicleDocumentInput,
  );
  sendResponse(res, {
    statusCode: 201,
    success: true,
    message: 'Vehicle document saved successfully',
    data: vehicle,
  });
});

const listVehicleDocuments = catchAsync(async (req, res) => {
  const result = await VehicleService.listVehicleDocuments(
    { id: req.user!.id, role: req.user!.role, operatorId: req.operatorId },
    req.params.id as string,
  );
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Vehicle documents retrieved successfully',
    data: result,
  });
});

const reviewVehicleDocument = catchAsync(async (req, res) => {
  const result = await VehicleService.reviewVehicleDocument(
    actorWithAudit(req),
    req.params.id as string,
    req.params.documentId as string,
    req.body as ReviewVehicleDocumentInput,
  );
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Vehicle document reviewed successfully',
    data: result,
  });
});

const suspendVehicle = catchAsync(async (req, res) => {
  const vehicle = await VehicleService.suspendVehicle(
    actorWithAudit(req),
    req.params.id as string,
    (req.body as { reason: string }).reason,
  );
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Vehicle suspended successfully',
    data: vehicle,
  });
});

const deactivateVehicle = catchAsync(async (req, res) => {
  const vehicle = await VehicleService.deactivateVehicle(
    actorWithAudit(req),
    req.params.id as string,
    (req.body as { reason: string }).reason,
  );
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Vehicle deactivated successfully',
    data: vehicle,
  });
});

const reinstateVehicle = catchAsync(async (req, res) => {
  const vehicle = await VehicleService.reinstateVehicle(
    actorWithAudit(req),
    req.params.id as string,
    (req.body as { note?: string }).note,
  );
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Vehicle reinstated successfully',
    data: vehicle,
  });
});

const reactivateVehicle = catchAsync(async (req, res) => {
  const vehicle = await VehicleService.reactivateVehicle(
    actorWithAudit(req),
    req.params.id as string,
    (req.body as { note?: string }).note,
  );
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Vehicle reactivated successfully',
    data: vehicle,
  });
});

const getMyVehicle = catchAsync(async (req, res) => {
  const vehicle = await VehicleService.getMyVehicle(req.user!.id);
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Vehicle retrieved successfully',
    data: vehicle,
  });
});

const listAllVehicles = catchAsync(async (req, res) => {
  const result = await VehicleService.listAllVehicles(
    { id: req.user!.id, role: req.user!.role, operatorId: req.operatorId },
    req.query as unknown as AdminListVehiclesQuery,
  );
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Vehicles retrieved successfully',
    data: result.items,
    meta: result.meta,
  });
});

const getVehicleById = catchAsync(async (req, res) => {
  const vehicle = await VehicleService.getVehicleById(
    { id: req.user!.id, role: req.user!.role, operatorId: req.operatorId },
    req.params.id as string,
  );
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Vehicle retrieved successfully',
    data: vehicle,
  });
});

const reviewVehicle = catchAsync(async (req, res) => {
  const vehicle = await VehicleService.reviewVehicle(
    actorWithAudit(req),
    req.params.id as string,
    req.body as ReviewVehicleInput,
  );
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Vehicle reviewed successfully',
    data: vehicle,
  });
});

export const VehicleController = {
  uploadDocumentFile,
  getDocumentDownloadUrl,
  getAdminDocumentDownloadUrl,
  createVehicle,
  listOperatorVehicles,
  getOperatorVehicle,
  updateOperatorVehicle,
  addVehiclePhotos,
  submitVehicle,
  addVehicleDocument,
  listVehicleDocuments,
  reviewVehicleDocument,
  getMyVehicle,
  listAllVehicles,
  getVehicleById,
  reviewVehicle,
  suspendVehicle,
  deactivateVehicle,
  reinstateVehicle,
  reactivateVehicle,
};
