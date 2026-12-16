import type { Request } from 'express';
import { AssociationService } from './association.service';
import {
  AdminListAssociationsQuery,
  AvailableOperatorsQuery,
  ConfirmAssociationInput,
  CreateInvitationInput,
  DriverRejectInput,
  DriverRequestInput,
  ListAssociationsQuery,
  OperatorDriversQuery,
  OperatorRejectInput,
  ReinstateAssociationInput,
  SuspendAssociationInput,
  TerminationConfirmInput,
  TerminationDeclineInput,
  TerminationRequestInput,
  UpdateContractInput,
  UpdateMemberPermissionsInput,
} from './association.validation';
import { sendResponse } from '../../utils/sendResponse';
import { catchAsync } from '../../utils/catchAsync';
import { adminActionContext } from '../admin/admin-actor';

const actorFromRequest = (req: Request) => ({
  id: req.user!.id,
  role: req.user!.role,
  operatorId: req.operatorId,
});

// ---------------------------------------------------------------------------------------------
// Driver
// ---------------------------------------------------------------------------------------------

const listMyAssociations = catchAsync(async (req, res) => {
  const result = await AssociationService.listDriverAssociations(
    actorFromRequest(req),
    req.query as unknown as ListAssociationsQuery,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Driver associations retrieved successfully',
    meta: result.meta,
    data: { associations: result.items, total: result.meta.total },
  });
});

const getMyAssociation = catchAsync(async (req, res) => {
  const association = await AssociationService.getDriverAssociation(
    actorFromRequest(req),
    req.params.id as string,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Driver association retrieved successfully',
    data: { association },
  });
});

const acceptAssociation = catchAsync(async (req, res) => {
  const association = await AssociationService.acceptInvitation(
    actorFromRequest(req),
    req.params.id as string,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message:
      association.status === 'ACTIVE'
        ? 'Association accepted and activated successfully'
        : 'Association accepted. The Operator must confirm it before it becomes active',
    data: { association },
  });
});

const rejectInvitation = catchAsync(async (req, res) => {
  const association = await AssociationService.rejectInvitation(
    actorFromRequest(req),
    req.params.id as string,
    req.body as DriverRejectInput,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Association invitation rejected',
    data: { association },
  });
});

const requestAssociation = catchAsync(async (req, res) => {
  const association = await AssociationService.requestAssociation(
    actorFromRequest(req),
    req.body as DriverRequestInput,
  );

  sendResponse(res, {
    statusCode: 201,
    success: true,
    message: 'Association request submitted successfully',
    data: { association },
  });
});

const requestTermination = catchAsync(async (req, res) => {
  const association = await AssociationService.driverRequestTermination(
    actorFromRequest(req),
    req.params.id as string,
    req.body as TerminationRequestInput,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message:
      association.status === 'TERMINATED'
        ? 'Association terminated successfully'
        : 'Termination request submitted. The Operator must confirm it',
    data: { association },
  });
});

const confirmTermination = catchAsync(async (req, res) => {
  const association = await AssociationService.driverConfirmTermination(
    actorFromRequest(req),
    req.params.id as string,
    req.body as TerminationConfirmInput,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Association terminated successfully',
    data: { association },
  });
});

const declineTermination = catchAsync(async (req, res) => {
  const association = await AssociationService.driverDeclineTermination(
    actorFromRequest(req),
    req.params.id as string,
    req.body as TerminationDeclineInput,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Termination request declined successfully',
    data: { association },
  });
});

const listAvailableOperators = catchAsync(async (req, res) => {
  const result = await AssociationService.listAvailableOperators(
    actorFromRequest(req),
    req.query as unknown as AvailableOperatorsQuery,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Available Operators retrieved successfully',
    meta: result.meta,
    data: { operators: result.items, total: result.meta.total },
  });
});

// ---------------------------------------------------------------------------------------------
// Operator / Fleet Manager
// ---------------------------------------------------------------------------------------------

const inviteDriver = catchAsync(async (req, res) => {
  const association = await AssociationService.createInvitation(
    actorFromRequest(req),
    req.body as CreateInvitationInput,
  );

  sendResponse(res, {
    statusCode: 201,
    success: true,
    message: 'Driver association invitation sent successfully',
    data: { association },
  });
});

const listOperatorAssociations = catchAsync(async (req, res) => {
  const result = await AssociationService.listOperatorAssociations(
    actorFromRequest(req),
    req.query as unknown as ListAssociationsQuery,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Operator associations retrieved successfully',
    meta: result.meta,
    data: { associations: result.items, total: result.meta.total },
  });
});

const getOperatorAssociation = catchAsync(async (req, res) => {
  const association = await AssociationService.getOperatorAssociation(
    actorFromRequest(req),
    req.params.id as string,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Operator association retrieved successfully',
    data: { association },
  });
});

const confirmAssociation = catchAsync(async (req, res) => {
  const association = await AssociationService.confirmAssociation(
    actorFromRequest(req),
    req.params.id as string,
    req.body as ConfirmAssociationInput,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message:
      association.status === 'ACTIVE'
        ? 'Association confirmed and activated successfully'
        : 'Association approved. The Driver must accept the final contract before it becomes active',
    data: { association },
  });
});

const rejectAssociation = catchAsync(async (req, res) => {
  const association = await AssociationService.rejectAssociation(
    actorFromRequest(req),
    req.params.id as string,
    req.body as OperatorRejectInput,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Association rejected successfully',
    data: { association },
  });
});

const suspendAssociation = catchAsync(async (req, res) => {
  const association = await AssociationService.suspendAssociation(
    actorFromRequest(req),
    req.params.id as string,
    req.body as SuspendAssociationInput,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Association suspended successfully',
    data: { association },
  });
});

const reinstateAssociation = catchAsync(async (req, res) => {
  const association = await AssociationService.reinstateAssociation(
    actorFromRequest(req),
    req.params.id as string,
    req.body as ReinstateAssociationInput,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Association reinstated successfully',
    data: { association },
  });
});

const updateContract = catchAsync(async (req, res) => {
  const association = await AssociationService.updateContract(
    actorFromRequest(req),
    req.params.id as string,
    req.body as UpdateContractInput,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Association contract updated successfully',
    data: { association },
  });
});

const requestOperatorTermination = catchAsync(async (req, res) => {
  const association = await AssociationService.operatorRequestTermination(
    actorFromRequest(req),
    req.params.id as string,
    req.body as TerminationRequestInput,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message:
      association.status === 'TERMINATED'
        ? 'Association terminated successfully'
        : 'Termination request submitted. The Driver must confirm it',
    data: { association },
  });
});

const confirmOperatorTermination = catchAsync(async (req, res) => {
  const association = await AssociationService.operatorConfirmTermination(
    actorFromRequest(req),
    req.params.id as string,
    req.body as TerminationConfirmInput,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Association terminated successfully',
    data: { association },
  });
});

const declineOperatorTermination = catchAsync(async (req, res) => {
  const association = await AssociationService.operatorDeclineTermination(
    actorFromRequest(req),
    req.params.id as string,
    req.body as TerminationDeclineInput,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Termination request declined successfully',
    data: { association },
  });
});

const listOperatorDrivers = catchAsync(async (req, res) => {
  const result = await AssociationService.listOperatorDrivers(
    actorFromRequest(req),
    req.query as unknown as OperatorDriversQuery,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Drivers retrieved successfully',
    meta: result.meta,
    data: { drivers: result.items, total: result.meta.total },
  });
});

const listMembers = catchAsync(async (req, res) => {
  const result = await AssociationService.listMembers(actorFromRequest(req));

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Fleet Manager memberships retrieved successfully',
    data: result,
  });
});

const updateMemberPermissions = catchAsync(async (req, res) => {
  const member = await AssociationService.updateMemberPermissions(
    actorFromRequest(req),
    req.params.memberId as string,
    req.body as UpdateMemberPermissionsInput,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Fleet Manager permissions updated successfully',
    data: { member },
  });
});

// ---------------------------------------------------------------------------------------------
// Admin
// ---------------------------------------------------------------------------------------------

const adminListAssociations = catchAsync(async (req, res) => {
  const result = await AssociationService.adminListAssociations(
    actorFromRequest(req),
    req.query as unknown as AdminListAssociationsQuery,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Associations retrieved successfully',
    meta: result.meta,
    data: { associations: result.items, total: result.meta.total },
  });
});

const adminGetAssociation = catchAsync(async (req, res) => {
  const association = await AssociationService.adminGetAssociation(
    actorFromRequest(req),
    req.params.id as string,
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Association retrieved successfully',
    data: { association },
  });
});

const adminSuspendAssociation = catchAsync(async (req, res) => {
  const association = await AssociationService.adminSuspendAssociation(
    actorFromRequest(req),
    req.params.id as string,
    req.body as SuspendAssociationInput,
    adminActionContext(req),
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Association suspended by administrator',
    data: { association },
  });
});

const adminTerminateAssociation = catchAsync(async (req, res) => {
  const association = await AssociationService.adminTerminateAssociation(
    actorFromRequest(req),
    req.params.id as string,
    req.body as TerminationRequestInput,
    adminActionContext(req),
  );

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Association terminated by administrator',
    data: { association },
  });
});

export const AssociationController = {
  // driver
  listMyAssociations,
  getMyAssociation,
  acceptAssociation,
  rejectInvitation,
  requestAssociation,
  requestTermination,
  confirmTermination,
  declineTermination,
  listAvailableOperators,
  // operator
  inviteDriver,
  listOperatorAssociations,
  getOperatorAssociation,
  confirmAssociation,
  rejectAssociation,
  suspendAssociation,
  reinstateAssociation,
  updateContract,
  requestOperatorTermination,
  confirmOperatorTermination,
  declineOperatorTermination,
  listOperatorDrivers,
  listMembers,
  updateMemberPermissions,
  // admin
  adminListAssociations,
  adminGetAssociation,
  adminSuspendAssociation,
  adminTerminateAssociation,
};
