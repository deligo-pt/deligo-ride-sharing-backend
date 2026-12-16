import type { CustomerAddress } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { ConfigProvider } from '../settings/config.provider';
import { customerError } from './customer.errors';
import { lockActiveCustomer } from './customer.status';
import type { AddressCreateDto, AddressUpdateDto } from './customer.validation';

/**
 * Saved addresses (spec 4). Every query carries the caller's `customerId`, so another Customer's
 * address is simply not found. Limits and uniqueness are checked under the Customer row lock.
 */

/** Coarse sanity bounds, not a service area: mainland, Azores, Madeira. */
const PORTUGAL = [
  { lat: [36.8, 42.2], lng: [-9.6, -6.1] },
  { lat: [36.9, 39.8], lng: [-31.3, -25.0] },
  { lat: [32.3, 33.2], lng: [-17.3, -16.2] },
] as const;

const round6 = (value: number): number => Math.round(value * 1e6) / 1e6;

const toDto = (row: CustomerAddress) => ({
  addressId: row.id,
  labelType: row.labelType,
  label: row.label,
  formattedAddress: row.formattedAddress,
  locality: row.locality,
  postalCode: row.postalCode,
  countryCode: row.countryCode,
  latitude: Number(row.latitude),
  longitude: Number(row.longitude),
  placeReference: row.placeReference,
  additionalInfo: row.additionalInfo,
  isDefault: row.isDefault,
  createdAt: row.createdAt.toISOString(),
});

const assertInRegion = async (latitude: number, longitude: number): Promise<void> => {
  if ((await ConfigProvider.getString('customers.address.region_check')) !== 'PORTUGAL_ENVELOPE') {
    return;
  }
  const inside = PORTUGAL.some(
    ({ lat, lng }) =>
      latitude >= lat[0] && latitude <= lat[1] && longitude >= lng[0] && longitude <= lng[1],
  );
  if (!inside) {
    throw customerError(
      'CUSTOMER_ADDRESS_OUTSIDE_SUPPORTED_REGION',
      'This place is outside the supported region.',
    );
  }
};

/** A favorite has a label; Home and Work do not. */
const assertLabel = (labelType: string, label: string | null | undefined): void => {
  if ((labelType === 'FAVORITE') === Boolean(label)) return;
  throw customerError(
    'CUSTOMER_PROFILE_INVALID',
    labelType === 'FAVORITE' ? 'A favorite needs a label.' : 'Home and Work take no label.',
    [{ path: 'label', message: 'Invalid value' }],
  );
};

/** The rules an address must meet beside the Customer's other addresses. */
const assertNoConflict = async (
  tx: TransactionClient,
  customerId: string,
  next: {
    labelType: CustomerAddress['labelType'];
    formattedAddress: string;
    latitude: number;
    longitude: number;
  },
  excludeId?: string,
): Promise<void> => {
  const others = excludeId ? { id: { not: excludeId } } : {};
  if (next.labelType !== 'FAVORITE') {
    const taken = await tx.customerAddress.count({
      where: { customerId, labelType: next.labelType, ...others },
    });
    if (taken > 0) {
      throw customerError(
        'CUSTOMER_ADDRESS_LABEL_CONFLICT',
        `You already have a ${next.labelType === 'HOME' ? 'Home' : 'Work'} address.`,
      );
    }
    return;
  }
  const same = await tx.customerAddress.count({
    where: {
      customerId,
      labelType: 'FAVORITE',
      formattedAddress: next.formattedAddress,
      // As text: a JavaScript number can reach a numeric column with its float error and miss.
      latitude: next.latitude.toFixed(6),
      longitude: next.longitude.toFixed(6),
      ...others,
    },
  });
  if (same > 0) {
    throw customerError('CUSTOMER_ADDRESS_DUPLICATE', 'This favorite is already saved.');
  }
};

const findOwned = async (db: TransactionClient | typeof prisma, customerId: string, id: string) => {
  const row = await db.customerAddress.findFirst({ where: { id, customerId } });
  if (!row) throw customerError('CUSTOMER_ADDRESS_NOT_FOUND', 'Address not found.');
  return row;
};

const setDefaultIn = async (tx: TransactionClient, customerId: string, id: string) => {
  await tx.customerAddress.updateMany({
    where: { customerId, isDefault: true, id: { not: id } },
    data: { isDefault: false },
  });
  return tx.customerAddress.update({ where: { id }, data: { isDefault: true } });
};

const list = async (customerId: string) =>
  (
    await prisma.customerAddress.findMany({
      where: { customerId },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
    })
  ).map(toDto);

const get = async (customerId: string, addressId: string) =>
  toDto(await findOwned(prisma, customerId, addressId));

const create = async (customerId: string, input: AddressCreateDto) => {
  const { makeDefault, ...fields } = input;
  assertLabel(fields.labelType, fields.label);
  const latitude = round6(fields.latitude);
  const longitude = round6(fields.longitude);
  await assertInRegion(latitude, longitude);
  const max = await ConfigProvider.getNumber('customers.address.max_count');

  return prisma.$transaction(async (tx) => {
    await lockActiveCustomer(tx, customerId);
    if ((await tx.customerAddress.count({ where: { customerId } })) >= max) {
      throw customerError(
        'CUSTOMER_ADDRESS_LIMIT_REACHED',
        `You can save at most ${max} addresses.`,
      );
    }
    await assertNoConflict(tx, customerId, { ...fields, latitude, longitude });
    const row = await tx.customerAddress.create({
      data: { ...fields, customerId, latitude, longitude },
    });
    return toDto(makeDefault ? await setDefaultIn(tx, customerId, row.id) : row);
  });
};

const update = async (customerId: string, addressId: string, input: AddressUpdateDto) =>
  prisma.$transaction(async (tx) => {
    await lockActiveCustomer(tx, customerId);
    const current = await findOwned(tx, customerId, addressId);
    const labelType = input.labelType ?? current.labelType;
    // Turning a favorite into Home or Work drops its label.
    const label =
      input.label ?? (labelType === 'FAVORITE' ? (current.label ?? undefined) : undefined);
    assertLabel(labelType, label);
    const latitude = round6(input.latitude ?? Number(current.latitude));
    const longitude = round6(input.longitude ?? Number(current.longitude));
    if (input.latitude !== undefined || input.longitude !== undefined) {
      await assertInRegion(latitude, longitude);
    }
    const formattedAddress = input.formattedAddress ?? current.formattedAddress;
    await assertNoConflict(
      tx,
      customerId,
      { labelType, formattedAddress, latitude, longitude },
      addressId,
    );
    return toDto(
      await tx.customerAddress.update({
        where: { id: addressId },
        data: { ...input, labelType, label: label ?? null, latitude, longitude },
      }),
    );
  });

const remove = async (customerId: string, addressId: string): Promise<void> => {
  await prisma.$transaction(async (tx) => {
    await lockActiveCustomer(tx, customerId);
    await findOwned(tx, customerId, addressId);
    await tx.customerAddress.delete({ where: { id: addressId } });
  });
};

const makeDefault = async (customerId: string, addressId: string) =>
  prisma.$transaction(async (tx) => {
    await lockActiveCustomer(tx, customerId);
    await findOwned(tx, customerId, addressId);
    return toDto(await setDefaultIn(tx, customerId, addressId));
  });

export const CustomerAddressService = { list, get, create, update, remove, makeDefault };
