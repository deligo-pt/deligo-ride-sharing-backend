/**
 * `PATCH /profile` has always taken `emergencyContactNumber`, `homeAddress` and `workAddress` for a
 * Customer. They are now kept as an emergency contact and saved addresses, under the Customer
 * module's rules; the plain columns on the profile are only read (rows written before) and cleared.
 */
import prisma from '../../config/db';
import { BadRequestError, NotFoundError } from '../../utils/errors';
import { contactNumber, CustomerContactService } from '../customer/customer.contact.service';
import { CustomerAddressService } from '../customer/customer.address.service';
import type { AddressPlaceDto } from '../customer/customer.validation';

/** The contact `emergencyContactNumber` stands for, so that it never overwrites a named one. */
const SLOT = { name: 'Emergency contact', relationship: 'OTHER' } as const;

type AddressField = 'homeAddress' | 'workAddress';
const LABEL_OF = { homeAddress: 'HOME', workAddress: 'WORK' } as const;

export interface LegacyCustomerFields {
  emergencyContactNumber?: string;
  homeAddress?: AddressPlaceDto | string | null;
  workAddress?: AddressPlaceDto | string | null;
}

export interface StoredLegacyFields {
  emergencyContactNumber: string | null;
  homeAddress: string | null;
  workAddress: string | null;
}

export const readLegacyCustomerFields = async (
  userId: string,
  stored: Partial<StoredLegacyFields>,
): Promise<StoredLegacyFields> => {
  const [contacts, addresses] = await Promise.all([
    prisma.emergencyContact.findMany({
      where: { userId },
      orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }],
    }),
    prisma.customerAddress.findMany({
      where: { customer: { userId }, labelType: { in: ['HOME', 'WORK'] } },
      select: { labelType: true, formattedAddress: true },
    }),
  ]);
  const contact =
    contacts.find((row) => row.name === SLOT.name && row.relationship === SLOT.relationship) ??
    contacts[0];
  const address = (labelType: 'HOME' | 'WORK') =>
    addresses.find((row) => row.labelType === labelType)?.formattedAddress;

  return {
    emergencyContactNumber:
      (contact && contactNumber(contact)) ?? stored.emergencyContactNumber ?? null,
    homeAddress: address('HOME') ?? stored.homeAddress ?? null,
    workAddress: address('WORK') ?? stored.workAddress ?? null,
  };
};

const applyContact = async (customerId: string, userId: string, raw: string): Promise<void> => {
  const slot = await prisma.emergencyContact.findFirst({
    where: { userId, name: SLOT.name, relationship: SLOT.relationship },
  });
  const value = raw.trim();
  if (!value) {
    if (slot) await CustomerContactService.remove(customerId, userId, slot.id);
    return;
  }
  // Sending back the number the profile shows changes nothing.
  const saved = await CustomerContactService.list(userId);
  if (saved.some((contact) => contact.phoneNumber === value)) return;

  if (slot) {
    await CustomerContactService.update(
      customerId,
      userId,
      slot.id,
      { phoneNumber: value },
      { unattested: true },
    );
    return;
  }
  await CustomerContactService.create(
    customerId,
    userId,
    { fullName: SLOT.name, phoneNumber: value, relationship: SLOT.relationship },
    { unattested: true },
  );
};

const applyAddress = async (
  customerId: string,
  field: AddressField,
  value: AddressPlaceDto | string | null,
): Promise<void> => {
  const labelType = LABEL_OF[field];
  const saved = await prisma.customerAddress.findFirst({
    where: { customerId, labelType },
    select: { id: true },
  });
  if (value === null || (typeof value === 'string' && !value.trim())) {
    if (saved) await CustomerAddressService.remove(customerId, saved.id);
    return;
  }
  if (typeof value === 'string') return; // Unchanged: checked before anything was written.
  if (saved) await CustomerAddressService.update(customerId, saved.id, value);
  else await CustomerAddressService.create(customerId, { ...value, labelType });
};

export const applyLegacyCustomerFields = async (
  userId: string,
  fields: LegacyCustomerFields,
): Promise<void> => {
  const { emergencyContactNumber, homeAddress, workAddress } = fields;
  if ([emergencyContactNumber, homeAddress, workAddress].every((value) => value === undefined)) {
    return;
  }
  const customer = await prisma.customerProfile.findUnique({
    where: { userId },
    select: { id: true, homeAddress: true, workAddress: true, emergencyContactNumber: true },
  });
  if (!customer) throw new NotFoundError('Customer profile');

  // An address string cannot be stored without coordinates. Refuse before changing anything.
  const shown = await readLegacyCustomerFields(userId, customer);
  for (const field of ['homeAddress', 'workAddress'] as const) {
    const value = fields[field];
    if (typeof value === 'string' && value.trim() && value !== shown[field]) {
      throw new BadRequestError(
        `${field} needs formattedAddress, latitude and longitude. See /customers/me/addresses.`,
        [{ path: field, message: 'Coordinates are required' }],
        'PROFILE_ADDRESS_COORDINATES_REQUIRED',
      );
    }
  }

  if (emergencyContactNumber !== undefined) {
    await applyContact(customer.id, userId, emergencyContactNumber);
  }
  for (const field of ['homeAddress', 'workAddress'] as const) {
    const value = fields[field];
    if (value !== undefined && !(typeof value === 'string' && value === shown[field])) {
      await applyAddress(customer.id, field, value);
    }
  }
};
