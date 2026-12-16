import type { CustomerProfile } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { ConfigProvider } from '../settings/config.provider';
import { customerError } from './customer.errors';
import { assertVersion, lockActiveCustomer } from './customer.status';
import type { ProfileUpdateDto } from './customer.validation';

/** The Customer's own profile (spec 9.1). Email and phone belong to `User`, not to this record. */

const requiredFields = () =>
  ConfigProvider.getJson<Array<'firstName' | 'lastName'>>(
    'customers.booking.required_profile_fields',
  );

const toDto = async (row: CustomerProfile) => ({
  customerId: row.id,
  customerReference: row.customerReference,
  accountStatus: row.accountStatus,
  firstName: row.firstName,
  lastName: row.lastName,
  profileComplete: (await requiredFields()).every((field) => Boolean(row[field])),
  createdAt: row.createdAt.toISOString(),
  version: row.version,
});

/**
 * Whether the account is only a Customer. Only then may a customer setting be copied onto `User`,
 * which other roles also read.
 */
export const isCustomerOnly = async (tx: TransactionClient, userId: string): Promise<boolean> =>
  (await tx.userRoleBinding.count({
    where: { userId, revokedAt: null, role: { not: 'CUSTOMER' } },
  })) === 0;

const get = async (customerId: string) => {
  const row = await prisma.customerProfile.findUnique({ where: { id: customerId } });
  if (!row) throw customerError('CUSTOMER_NOT_FOUND', 'Customer not found.');
  return toDto(row);
};

const update = async (customerId: string, input: ProfileUpdateDto) => {
  const required = await requiredFields();
  const updated = await prisma.$transaction(async (tx) => {
    const row = await lockActiveCustomer(tx, customerId);
    assertVersion(row, input.version);
    const names = { firstName: input.firstName, lastName: input.lastName };
    const next = {
      firstName: input.firstName ?? row.firstName,
      lastName: input.lastName ?? row.lastName,
    };
    const complete = required.every((field) => Boolean(next[field]));
    if (await isCustomerOnly(tx, row.userId)) {
      await tx.user.update({ where: { id: row.userId }, data: names });
    }
    return tx.customerProfile.update({
      where: { id: customerId },
      data: {
        ...names,
        version: { increment: 1 },
        ...(complete && !row.profileCompletedAt ? { profileCompletedAt: new Date() } : {}),
      },
    });
  });
  return toDto(updated);
};

export const CustomerProfileService = { get, update, toDto };
