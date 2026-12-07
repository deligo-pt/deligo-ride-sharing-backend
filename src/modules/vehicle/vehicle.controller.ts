import { VehicleService } from './vehicle.service';
import {
  AddVehiclePhotosInput,
  AdminListVehiclesQuery,
  CreateVehicleInput,
  OperatorListVehiclesQuery,
  ReviewVehicleInput,
  UpdateVehicleInput,
} from './vehicle.validation';
import { sendResponse } from '../../utils/sendResponse';
import { catchAsync } from '../../utils/catchAsync';

const createVehicle = catchAsync(async (req, res) => {
  const vehicle = await VehicleService.createVehicle(
    { id: req.user!.id, role: req.user!.role },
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
    { id: req.user!.id, role: req.user!.role },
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
    { id: req.user!.id, role: req.user!.role },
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
    { id: req.user!.id, role: req.user!.role },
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
    { id: req.user!.id, role: req.user!.role },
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
    { id: req.user!.id, role: req.user!.role },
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
    { id: req.user!.id, role: req.user!.role },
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
    { id: req.user!.id, role: req.user!.role },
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
  createVehicle,
  listOperatorVehicles,
  getOperatorVehicle,
  updateOperatorVehicle,
  addVehiclePhotos,
  getMyVehicle,
  listAllVehicles,
  getVehicleById,
  reviewVehicle,
};
