import { UserService } from './user.service';
import { adminActionContext } from '../admin/admin-actor';
import { ListUsersQuery, SaveFidDto, UpdateUserStatusInput } from './user.validation';
import { sendResponse } from '../../utils/sendResponse';
import { catchAsync } from '../../utils/catchAsync';

const saveFid = catchAsync(async (req, res) => {
  const { fid } = req.body as SaveFidDto;
  const result = await UserService.saveFid(req.user!.id, req.user!.sessionId, fid);

  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'FCM token saved successfully',
    data: result,
  });
});

const listUsers = catchAsync(async (req, res) => {
  const { users, meta } = await UserService.listUsers(req.query as unknown as ListUsersQuery);
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Users retrieved successfully',
    meta,
    data: { users },
  });
});

const updateUserStatus = catchAsync(async (req, res) => {
  const updated = await UserService.updateUserStatus(
    adminActionContext(req),
    req.params.userId as string,
    req.body as UpdateUserStatusInput,
  );
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'User status updated successfully',
    data: updated,
  });
});

export const UserController = {
  listUsers,
  updateUserStatus,
  saveFid,
};
