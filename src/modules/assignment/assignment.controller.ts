import { AssignmentService } from './assignment.service';
import type {
  AdminListAssignmentsQuery,
  AssignmentHistoryQuery,
  CandidateQuery,
  ChangeAssignmentInput,
  CreateAssignmentInput,
  ListAssignmentsQuery,
  ReactivateAssignmentInput,
  SuspendAssignmentInput,
  TerminateAssignmentInput,
} from './assignment.validation';
import { sendResponse } from '../../utils/sendResponse';
import { catchAsync } from '../../utils/catchAsync';

const actorFromRequest = (user: { id: string; role: string }) => ({
  id: user.id,
  role: user.role,
});

// ---------------------------------------------------------------------------------------------
// Operator / Fleet Manager
// ---------------------------------------------------------------------------------------------

const listEligibleDrivers = catchAsync(async (req, res) => {
  const result = await AssignmentService.listEligibleDrivers(
    actorFromRequest(req.user!),
    req.query as unknown as CandidateQuery,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Eligible Drivers retrieved successfully',
    meta: result.meta,
    data: { drivers: result.items, total: result.meta.total },
  });
});

const listEligibleVehicles = catchAsync(async (req, res) => {
  const result = await AssignmentService.listEligibleVehicles(
    actorFromRequest(req.user!),
    req.query as unknown as CandidateQuery,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Eligible Vehicles retrieved successfully',
    meta: result.meta,
    data: { vehicles: result.items, total: result.meta.total },
  });
});

const listAssignments = catchAsync(async (req, res) => {
  const result = await AssignmentService.listOperatorAssignments(
    actorFromRequest(req.user!),
    req.query as unknown as ListAssignmentsQuery,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Driver-Vehicle assignments retrieved successfully',
    meta: result.meta,
    data: { assignments: result.items, total: result.meta.total },
  });
});

const getAssignment = catchAsync(async (req, res) => {
  const assignment = await AssignmentService.getOperatorAssignment(
    actorFromRequest(req.user!),
    req.params.id as string,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Driver-Vehicle assignment retrieved successfully',
    data: { assignment },
  });
});

const createAssignment = catchAsync(async (req, res) => {
  const assignment = await AssignmentService.createAssignment(
    actorFromRequest(req.user!),
    req.body as CreateAssignmentInput,
  );

  sendResponse(res, {
    statusCode: 201,
    success: true,
    message: 'Driver-Vehicle assignment created successfully',
    data: { assignment },
  });
});

const changeAssignment = catchAsync(async (req, res) => {
  const assignment = await AssignmentService.changeAssignment(
    actorFromRequest(req.user!),
    req.params.id as string,
    req.body as ChangeAssignmentInput,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Driver-Vehicle assignment changed successfully',
    data: { assignment },
  });
});

const suspendAssignment = catchAsync(async (req, res) => {
  const assignment = await AssignmentService.suspendAssignment(
    actorFromRequest(req.user!),
    req.params.id as string,
    req.body as SuspendAssignmentInput,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Driver-Vehicle assignment suspended successfully',
    data: { assignment },
  });
});

const reactivateAssignment = catchAsync(async (req, res) => {
  const assignment = await AssignmentService.reactivateAssignment(
    actorFromRequest(req.user!),
    req.params.id as string,
    req.body as ReactivateAssignmentInput,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Driver-Vehicle assignment reactivated successfully',
    data: { assignment },
  });
});

const terminateAssignment = catchAsync(async (req, res) => {
  const assignment = await AssignmentService.terminateAssignment(
    actorFromRequest(req.user!),
    req.params.id as string,
    req.body as TerminateAssignmentInput,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Driver-Vehicle assignment terminated successfully',
    data: { assignment },
  });
});

const listAssignmentHistory = catchAsync(async (req, res) => {
  const result = await AssignmentService.listOperatorAssignmentHistory(
    actorFromRequest(req.user!),
    req.query as unknown as AssignmentHistoryQuery,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Driver-Vehicle assignment history retrieved successfully',
    meta: result.meta,
    data: { assignments: result.items, total: result.meta.total },
  });
});

const getAssignmentHistory = catchAsync(async (req, res) => {
  const result = await AssignmentService.getOperatorAssignmentHistory(
    actorFromRequest(req.user!),
    req.params.id as string,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Driver-Vehicle assignment audit trail retrieved successfully',
    data: result,
  });
});

// ---------------------------------------------------------------------------------------------
// Admin read-only oversight
// ---------------------------------------------------------------------------------------------

const adminListAssignments = catchAsync(async (req, res) => {
  const result = await AssignmentService.listAdminAssignments(
    actorFromRequest(req.user!),
    req.query as unknown as AdminListAssignmentsQuery,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Driver-Vehicle assignments retrieved successfully',
    meta: result.meta,
    data: { assignments: result.items, total: result.meta.total },
  });
});

const adminGetAssignment = catchAsync(async (req, res) => {
  const assignment = await AssignmentService.getAdminAssignment(
    actorFromRequest(req.user!),
    req.params.id as string,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Driver-Vehicle assignment retrieved successfully',
    data: { assignment },
  });
});

const adminListAssignmentHistory = catchAsync(async (req, res) => {
  const result = await AssignmentService.listAdminAssignmentHistory(
    actorFromRequest(req.user!),
    req.query as unknown as AdminListAssignmentsQuery,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Driver-Vehicle assignment history retrieved successfully',
    meta: result.meta,
    data: { assignments: result.items, total: result.meta.total },
  });
});

const adminGetAssignmentHistory = catchAsync(async (req, res) => {
  const result = await AssignmentService.getAdminAssignmentHistory(
    actorFromRequest(req.user!),
    req.params.id as string,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Driver-Vehicle assignment audit trail retrieved successfully',
    data: result,
  });
});

export const AssignmentController = {
  listEligibleDrivers,
  listEligibleVehicles,
  listAssignments,
  getAssignment,
  createAssignment,
  changeAssignment,
  suspendAssignment,
  reactivateAssignment,
  terminateAssignment,
  listAssignmentHistory,
  getAssignmentHistory,
  adminListAssignments,
  adminGetAssignment,
  adminListAssignmentHistory,
  adminGetAssignmentHistory,
};
