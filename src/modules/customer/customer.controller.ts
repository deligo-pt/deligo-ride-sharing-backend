import type { Request, Response } from 'express';
import { catchAsync } from '../../utils/catchAsync';
import { sendResponse } from '../../utils/sendResponse';
import { CustomerAddressService } from './customer.address.service';
import { CustomerAdminService } from './customer.admin.service';
import { CustomerContactService } from './customer.contact.service';
import { CustomerLifecycleService } from './customer.lifecycle';
import { CustomerPreferenceService } from './customer.preference.service';
import { CustomerProfileService } from './customer.profile.service';
import { CustomerValidationService } from './customer.validation-service';
import type {
  AddressCreateDto,
  AddressUpdateDto,
  AdminListQuery,
  AdminStatusChangeDto,
  ContactCreateDto,
  ContactUpdateDto,
  DeactivateDto,
  PreferencesUpdateDto,
  ProfileUpdateDto,
} from './customer.validation';

/**
 * No self route takes a `customerId`: it comes from the signed-in User, set by `requireCustomer`.
 */

const me = (req: Request) => ({ customerId: req.customerId!, userId: req.user!.id });

const ok = <T>(res: Response, message: string, data: T, statusCode = 200): void =>
  sendResponse(res, { statusCode, success: true, message, data });

const noContent = (res: Response): void => {
  res.status(204).end();
};

const param = (req: Request, name: string): string => req.params[name] as string;

export const CustomerController = {
  getMe: catchAsync(async (req, res) => {
    ok(res, 'Profile retrieved', await CustomerProfileService.get(me(req).customerId));
  }),
  updateMe: catchAsync(async (req, res) => {
    ok(
      res,
      'Profile updated',
      await CustomerProfileService.update(me(req).customerId, req.body as ProfileUpdateDto),
    );
  }),
  readiness: catchAsync(async (req, res) => {
    ok(res, 'Readiness checked', await CustomerValidationService.readiness(me(req).customerId));
  }),

  listAddresses: catchAsync(async (req, res) => {
    ok(res, 'Addresses retrieved', await CustomerAddressService.list(me(req).customerId));
  }),
  getAddress: catchAsync(async (req, res) => {
    const data = await CustomerAddressService.get(me(req).customerId, param(req, 'addressId'));
    ok(res, 'Address retrieved', data);
  }),
  createAddress: catchAsync(async (req, res) => {
    const data = await CustomerAddressService.create(
      me(req).customerId,
      req.body as AddressCreateDto,
    );
    ok(res, 'Address saved', data, 201);
  }),
  updateAddress: catchAsync(async (req, res) => {
    const data = await CustomerAddressService.update(
      me(req).customerId,
      param(req, 'addressId'),
      req.body as AddressUpdateDto,
    );
    ok(res, 'Address updated', data);
  }),
  deleteAddress: catchAsync(async (req, res) => {
    await CustomerAddressService.remove(me(req).customerId, param(req, 'addressId'));
    noContent(res);
  }),
  setDefaultAddress: catchAsync(async (req, res) => {
    const data = await CustomerAddressService.makeDefault(
      me(req).customerId,
      param(req, 'addressId'),
    );
    ok(res, 'Default address set', data);
  }),

  listContacts: catchAsync(async (req, res) => {
    ok(res, 'Emergency contacts retrieved', await CustomerContactService.list(me(req).userId));
  }),
  createContact: catchAsync(async (req, res) => {
    const { customerId, userId } = me(req);
    try {
      const data = await CustomerContactService.create(
        customerId,
        userId,
        req.body as ContactCreateDto,
      );
      ok(res, 'Emergency contact added', data, 201);
    } catch (err) {
      const wait = (err as { details?: { retryAfterSeconds?: string[] } }).details
        ?.retryAfterSeconds?.[0];
      if (wait) res.setHeader('Retry-After', wait);
      throw err;
    }
  }),
  updateContact: catchAsync(async (req, res) => {
    const { customerId, userId } = me(req);
    const data = await CustomerContactService.update(
      customerId,
      userId,
      param(req, 'contactId'),
      req.body as ContactUpdateDto,
    );
    ok(res, 'Emergency contact updated', data);
  }),
  deleteContact: catchAsync(async (req, res) => {
    const { customerId, userId } = me(req);
    await CustomerContactService.remove(customerId, userId, param(req, 'contactId'));
    noContent(res);
  }),
  setPrimaryContact: catchAsync(async (req, res) => {
    const { customerId, userId } = me(req);
    const data = await CustomerContactService.update(customerId, userId, param(req, 'contactId'), {
      isPrimary: true,
    });
    ok(res, 'Primary contact set', data);
  }),

  getPreferences: catchAsync(async (req, res) => {
    ok(res, 'Preferences retrieved', await CustomerPreferenceService.get(me(req).customerId));
  }),
  updatePreferences: catchAsync(async (req, res) => {
    const data = await CustomerPreferenceService.update(
      me(req).customerId,
      req.body as PreferencesUpdateDto,
    );
    ok(res, 'Preferences updated', data);
  }),

  deactivationCheck: catchAsync(async (req, res) => {
    const data = await CustomerLifecycleService.deactivationCheck(me(req).customerId);
    ok(res, 'Deactivation checked', data);
  }),
  deactivate: catchAsync(async (req, res) => {
    const { customerId, userId } = me(req);
    await CustomerLifecycleService.deactivateSelf(customerId, userId, req.body as DeactivateDto);
    ok(res, 'Customer profile deactivated', await CustomerProfileService.get(customerId));
  }),
  reactivate: catchAsync(async (req, res) => {
    const { customerId, userId } = me(req);
    const { version } = req.body as { version: number };
    await CustomerLifecycleService.reactivateSelf(customerId, userId, version);
    ok(res, 'Customer profile reactivated', await CustomerProfileService.get(customerId));
  }),

  adminList: catchAsync(async (req, res) => {
    const query = req.query as unknown as AdminListQuery;
    const { items, total } = await CustomerAdminService.list(query);
    sendResponse(res, {
      statusCode: 200,
      success: true,
      message: 'Customers retrieved',
      meta: {
        page: query.page,
        limit: query.limit,
        total,
        totalPage: Math.ceil(total / query.limit),
      },
      data: items,
    });
  }),
  adminDetail: catchAsync(async (req, res) => {
    ok(res, 'Customer retrieved', await CustomerAdminService.detail(param(req, 'customerId')));
  }),
  adminPersonalData: catchAsync(async (req, res) => {
    const data = await CustomerAdminService.personalData(
      req.auth!,
      param(req, 'customerId'),
      (req.query as { reason: string }).reason,
    );
    res.setHeader('Cache-Control', 'no-store');
    ok(res, 'Customer personal data retrieved', data);
  }),
  adminSuspend: catchAsync(async (req, res) => {
    const id = param(req, 'customerId');
    const data = await CustomerAdminService.changeStatus(
      req.auth!,
      id,
      'suspend',
      req.body as AdminStatusChangeDto,
    );
    ok(res, 'Customer suspended', data);
  }),
  adminReactivate: catchAsync(async (req, res) => {
    const id = param(req, 'customerId');
    const data = await CustomerAdminService.changeStatus(
      req.auth!,
      id,
      'reactivate',
      req.body as AdminStatusChangeDto,
    );
    ok(res, 'Customer reactivated', data);
  }),
  adminDeactivate: catchAsync(async (req, res) => {
    const id = param(req, 'customerId');
    const data = await CustomerAdminService.changeStatus(
      req.auth!,
      id,
      'deactivate',
      req.body as AdminStatusChangeDto,
    );
    ok(res, 'Customer deactivated', data);
  }),
  adminDeactivationCheck: catchAsync(async (req, res) => {
    const id = param(req, 'customerId');
    await CustomerAdminService.detail(id);
    ok(res, 'Deactivation checked', await CustomerLifecycleService.deactivationCheck(id));
  }),
};
