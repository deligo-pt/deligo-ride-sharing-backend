import type { CustomerAccountStatus, SupportedLocale, UserStatus } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { ConfigProvider } from '../settings/config.provider';
import { customerError } from './customer.errors';

/**
 * `CustomerService` (identity resolution) and `CustomerValidationService` (the status gate) of the
 * Customer Management spec 9.4. Other modules use these, never the tables. Every answer is read from
 * the database.
 */

export type CustomerOperation =
  | 'REQUEST_RIDE'
  | 'GET_FARE_ESTIMATE'
  | 'CANCEL_OWN_RIDE'
  | 'SETTLE_EXISTING_PAYMENT'
  | 'ADD_PAYMENT_METHOD'
  | 'REMOVE_PAYMENT_METHOD'
  | 'WALLET_TOP_UP'
  | 'WALLET_SPEND'
  | 'WALLET_VIEW'
  | 'RECEIVE_REFUND'
  | 'VIEW_OWN_HISTORY'
  | 'OPEN_SUPPORT_REQUEST'
  | 'SUBMIT_RATING';

const ACTIVE: readonly CustomerAccountStatus[] = ['ACTIVE'];
const LIVE: readonly CustomerAccountStatus[] = ['ACTIVE', 'SUSPENDED', 'DEACTIVATED'];

/** Spec 3.6: which Customer statuses allow each operation. */
export const OPERATION_MATRIX: Record<CustomerOperation, readonly CustomerAccountStatus[]> = {
  REQUEST_RIDE: ACTIVE,
  GET_FARE_ESTIMATE: ACTIVE,
  CANCEL_OWN_RIDE: LIVE,
  SETTLE_EXISTING_PAYMENT: LIVE,
  ADD_PAYMENT_METHOD: ACTIVE,
  REMOVE_PAYMENT_METHOD: LIVE,
  WALLET_TOP_UP: ACTIVE,
  WALLET_SPEND: ACTIVE,
  WALLET_VIEW: LIVE,
  RECEIVE_REFUND: LIVE,
  VIEW_OWN_HISTORY: LIVE,
  OPEN_SUPPORT_REQUEST: ['ACTIVE', 'SUSPENDED'],
  SUBMIT_RATING: ACTIVE,
};

export type CustomerDenyReason =
  | 'CUSTOMER_NOT_FOUND'
  | 'CUSTOMER_NOT_ACTIVE'
  | 'CUSTOMER_USER_NOT_ACTIVE'
  | 'CUSTOMER_ANONYMIZED'
  | 'CUSTOMER_OPERATION_NOT_ALLOWED';

export type BookingBlockReason =
  'CUSTOMER_NOT_ACTIVE' | 'USER_NOT_ACTIVE' | 'PROFILE_INCOMPLETE' | 'PHONE_NOT_VERIFIED';

export interface CustomerRef {
  customerId: string;
  userId: string;
  accountStatus: CustomerAccountStatus;
}

export interface BookingReadiness {
  customerId: string;
  canBook: boolean;
  accountStatus: CustomerAccountStatus;
  reasons: BookingBlockReason[];
  missingProfileFields: string[];
}

type Db = typeof prisma | TransactionClient;

const toRef = (row: {
  id: string;
  userId: string;
  accountStatus: CustomerAccountStatus;
}): CustomerRef => ({
  customerId: row.id,
  userId: row.userId,
  accountStatus: row.accountStatus,
});

const refSelect = { id: true, userId: true, accountStatus: true } as const;

export const LOCALE_NAMES: Record<SupportedLocale, 'pt-PT' | 'en'> = { PT_PT: 'pt-PT', EN: 'en' };

export const CustomerService = {
  async resolveByUserId(userId: string): Promise<CustomerRef | null> {
    const row = await prisma.customerProfile.findUnique({ where: { userId }, select: refSelect });
    return row ? toRef(row) : null;
  },
  async getRef(customerId: string): Promise<CustomerRef | null> {
    const row = await prisma.customerProfile.findUnique({
      where: { id: customerId },
      select: refSelect,
    });
    return row ? toRef(row) : null;
  },
  async getUserId(customerId: string): Promise<string | null> {
    return (await CustomerService.getRef(customerId))?.userId ?? null;
  },
  /** First name only. */
  async getDisplayName(customerId: string): Promise<string | null> {
    const row = await prisma.customerProfile.findUnique({
      where: { id: customerId },
      select: { firstName: true },
    });
    return row?.firstName ?? null;
  },
  async getLanguage(customerId: string): Promise<'pt-PT' | 'en'> {
    const row = await prisma.customerPreference.findUnique({
      where: { customerId },
      select: { language: true },
    });
    return row ? LOCALE_NAMES[row.language] : 'pt-PT';
  },
  async getRefs(customerIds: string[]): Promise<Map<string, CustomerRef>> {
    const rows = await prisma.customerProfile.findMany({
      where: { id: { in: customerIds } },
      select: refSelect,
    });
    return new Map(rows.map((row) => [row.id, toRef(row)]));
  },
};

const standing = async (customerId: string, db: Db) =>
  db.customerProfile.findUnique({
    where: { id: customerId },
    select: {
      accountStatus: true,
      firstName: true,
      lastName: true,
      user: { select: { status: true, isDeleted: true, isPhoneVerified: true, phone: true } },
    },
  });

const userUsable = (user: { status: UserStatus; isDeleted: boolean }): boolean =>
  user.status === 'ACTIVE' && !user.isDeleted;

const validate = async (input: {
  customerId: string;
  operation: CustomerOperation;
  tx?: TransactionClient;
}): Promise<{ allowed: boolean; reasonCode?: CustomerDenyReason }> => {
  const row = await standing(input.customerId, input.tx ?? prisma);
  if (!row) return { allowed: false, reasonCode: 'CUSTOMER_NOT_FOUND' };
  if (row.accountStatus === 'DELETED_ANONYMIZED') {
    return { allowed: false, reasonCode: 'CUSTOMER_ANONYMIZED' };
  }
  if (!userUsable(row.user)) return { allowed: false, reasonCode: 'CUSTOMER_USER_NOT_ACTIVE' };
  if (!OPERATION_MATRIX[input.operation].includes(row.accountStatus)) {
    return {
      allowed: false,
      reasonCode:
        row.accountStatus === 'ACTIVE' ? 'CUSTOMER_OPERATION_NOT_ALLOWED' : 'CUSTOMER_NOT_ACTIVE',
    };
  }
  return { allowed: true };
};

const DENY_MESSAGES: Record<CustomerDenyReason, string> = {
  CUSTOMER_NOT_FOUND: 'Customer not found.',
  CUSTOMER_NOT_ACTIVE: 'Your customer account does not allow this at the moment.',
  CUSTOMER_USER_NOT_ACTIVE: 'Your account is not active.',
  CUSTOMER_ANONYMIZED: 'This customer account no longer exists.',
  CUSTOMER_OPERATION_NOT_ALLOWED: 'This operation is not allowed.',
};

const assertAllowed = async (input: {
  customerId: string;
  operation: CustomerOperation;
  tx?: TransactionClient;
}): Promise<void> => {
  const { allowed, reasonCode } = await validate(input);
  if (!allowed && reasonCode) throw customerError(reasonCode, DENY_MESSAGES[reasonCode]);
};

const readiness = async (customerId: string, db: Db = prisma): Promise<BookingReadiness> => {
  const row = await standing(customerId, db);
  if (!row) throw customerError('CUSTOMER_NOT_FOUND', DENY_MESSAGES.CUSTOMER_NOT_FOUND);

  const required = await ConfigProvider.getJson<Array<'firstName' | 'lastName'>>(
    'customers.booking.required_profile_fields',
  );
  const needsPhone = await ConfigProvider.getBoolean('customers.booking.require_verified_phone');
  const missingProfileFields = required.filter((field) => !row[field]);

  const reasons: BookingBlockReason[] = [];
  if (row.accountStatus !== 'ACTIVE') reasons.push('CUSTOMER_NOT_ACTIVE');
  if (!userUsable(row.user)) reasons.push('USER_NOT_ACTIVE');
  if (missingProfileFields.length > 0) reasons.push('PROFILE_INCOMPLETE');
  if (needsPhone && !(row.user.phone && row.user.isPhoneVerified)) {
    reasons.push('PHONE_NOT_VERIFIED');
  }

  return {
    customerId,
    canBook: reasons.length === 0,
    accountStatus: row.accountStatus,
    reasons,
    missingProfileFields,
  };
};

/**
 * The status gate of ride creation, inside the caller's transaction. The shared lock makes it wait
 * for a concurrent suspension or deactivation of this Customer, and makes those wait for the ride
 * (spec 12.3). Only status is enforced; the profile and phone rules of booking readiness are
 * reported by `readiness` and are not enforced here.
 */
const validateForBooking = async (tx: TransactionClient, customerId: string): Promise<void> => {
  await tx.$queryRaw`SELECT 1 FROM "customer_profiles" WHERE "id" = ${customerId} FOR SHARE`;
  await assertAllowed({ customerId, operation: 'REQUEST_RIDE', tx });
};

export const CustomerValidationService = {
  validate,
  assertAllowed,
  validateForBooking,
  readiness,
  assertOwnership(input: { customerId: string; resourceCustomerId: string }): void {
    if (input.customerId !== input.resourceCustomerId) {
      throw customerError('CUSTOMER_OPERATION_NOT_ALLOWED', 'This resource is not yours.');
    }
  },
};
