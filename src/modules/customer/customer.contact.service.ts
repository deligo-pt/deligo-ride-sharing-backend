import { parsePhoneNumberFromString } from 'libphonenumber-js/max';
import { Prisma, type EmergencyContact } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { decryptValue, encryptValue, hashValue } from '../../utils/data-protection';
import redis from '../../utils/redis-client';
import { ConfigProvider } from '../settings/config.provider';
import { customerError } from './customer.errors';
import { lockActiveCustomer } from './customer.status';
import type { ContactCreateDto, ContactUpdateDto } from './customer.validation';

/**
 * Emergency contacts (spec 4.6, 4.7). New numbers are stored encrypted with a keyed hash. Rows the
 * older `/support/emergency-contacts` route wrote hold a plain number; they are listed here, count
 * towards the limit and are encrypted the first time the Customer edits them. Full numbers go only
 * to the owner and to the SOS flow.
 */

export const contactNumber = (
  row: Pick<EmergencyContact, 'phoneNumber' | 'phoneNumberEncrypted'>,
): string | null =>
  row.phoneNumber ?? (row.phoneNumberEncrypted ? decryptValue(row.phoneNumberEncrypted) : null);

const toDto = (row: EmergencyContact) => ({
  contactId: row.id,
  fullName: row.name,
  phoneNumber: contactNumber(row),
  relationship: row.relationship,
  isPrimary: row.isPrimary,
  attestedAt: row.attestedAt?.toISOString() ?? null,
  createdAt: row.createdAt.toISOString(),
});

const toE164 = (raw: string): string | null => {
  const parsed = parsePhoneNumberFromString(raw.trim(), 'PT');
  if (!parsed?.isValid()) return null;
  const type = parsed.getType();
  return type === 'PREMIUM_RATE' || type === 'SHARED_COST' ? null : parsed.number;
};

const parseNumber = (raw: string): string => {
  const number = toE164(raw);
  if (!number) {
    throw customerError(
      'CUSTOMER_EMERGENCY_CONTACT_INVALID_PHONE',
      'This phone number cannot be used.',
      [{ path: 'phoneNumber', message: 'Invalid value' }],
    );
  }
  return number;
};

const protectedNumber = (number: string) => ({
  phoneNumber: null,
  phoneNumberEncrypted: encryptValue(number),
  phoneNumberHash: hashValue(number),
  phoneLast4: number.slice(-4),
});

const assertNotOwnNumber = async (userId: string, number: string): Promise<void> => {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { phone: true, isPhoneVerified: true },
  });
  if (user?.isPhoneVerified && user.phone && toE164(user.phone) === number) {
    throw customerError(
      'CUSTOMER_EMERGENCY_CONTACT_SELF_NUMBER',
      'Use the number of someone else.',
    );
  }
};

const duplicate = () =>
  customerError('CUSTOMER_EMERGENCY_CONTACT_DUPLICATE', 'This number is already saved.');

const assertNotSaved = (rows: EmergencyContact[], number: string): void => {
  const hash = hashValue(number);
  const saved = rows.some(
    (row) =>
      row.phoneNumberHash === hash || (row.phoneNumber && toE164(row.phoneNumber) === number),
  );
  if (saved) throw duplicate();
};

const asDuplicate = (err: unknown): never => {
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
    throw duplicate();
  }
  throw err;
};

const clearPrimary = (tx: TransactionClient, userId: string, exceptId?: string) =>
  tx.emergencyContact.updateMany({
    where: { userId, isPrimary: true, ...(exceptId ? { id: { not: exceptId } } : {}) },
    data: { isPrimary: false },
  });

/** Exactly one contact means that one is primary. */
const promoteOnlyContact = async (tx: TransactionClient, userId: string, customerId: string) => {
  const rows = await tx.emergencyContact.findMany({ where: { userId }, take: 2 });
  if (rows.length === 1 && !rows[0].isPrimary && rows[0].customerId === customerId) {
    await tx.emergencyContact.update({ where: { id: rows[0].id }, data: { isPrimary: true } });
  }
};

const cooldownKey = (customerId: string) => `customer:emergency-contact:cooldown:${customerId}`;

/** Takes the add slot; a Redis outage lets the request through, the count limit still holds. */
const takeAddSlot = async (customerId: string): Promise<void> => {
  const seconds = await ConfigProvider.getNumber(
    'customers.emergency_contact.add_cooldown_seconds',
  );
  if (seconds <= 0) return;
  let wait: number;
  try {
    const taken = await redis.set(cooldownKey(customerId), '1', 'EX', seconds, 'NX');
    if (taken) return;
    wait = Math.max(await redis.ttl(cooldownKey(customerId)), 1);
  } catch {
    return;
  }
  throw customerError(
    'CUSTOMER_EMERGENCY_CONTACT_RATE_LIMITED',
    'Please wait a moment before adding another contact.',
    { retryAfterSeconds: [String(wait)] },
  );
};

const releaseAddSlot = async (customerId: string): Promise<void> => {
  await redis.del(cooldownKey(customerId)).catch(() => undefined);
};

const list = async (userId: string) =>
  (
    await prisma.emergencyContact.findMany({
      where: { userId },
      orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }],
    })
  ).map(toDto);

/** How the older `/support` and `/profile` routes differ from `/customers/me/emergency-contacts`. */
export interface LegacyContactSource {
  /** Stored as the free-text `relation`, which the old response shape returns. */
  relationText?: string;
  /** Those routes never ask the Customer to confirm the contact agreed (spec 4.7 item 5). */
  unattested?: boolean;
}

/** The row every change to one owner's contacts queues on. Non-Customers have only the User. */
const lockOwner = async (tx: TransactionClient, customerId: string | null, userId: string) => {
  if (customerId) await lockActiveCustomer(tx, customerId);
  else await tx.$queryRaw`SELECT 1 FROM "users" WHERE "id" = ${userId} FOR UPDATE`;
};

/** `customerId` is null for the other roles that may keep emergency contacts through `/support`. */
const create = async (
  customerId: string | null,
  userId: string,
  input: Omit<ContactCreateDto, 'attestation'>,
  source: LegacyContactSource = {},
) => {
  const number = parseNumber(input.phoneNumber);
  await assertNotOwnNumber(userId, number);
  const max = await ConfigProvider.getNumber('customers.emergency_contact.max_count');
  const secured = protectedNumber(number);

  const slot = customerId ?? userId;
  await takeAddSlot(slot);
  try {
    return await prisma.$transaction(async (tx) => {
      await lockOwner(tx, customerId, userId);
      const rows = await tx.emergencyContact.findMany({ where: { userId } });
      assertNotSaved(rows, number);
      if (rows.length >= max) {
        throw customerError(
          'CUSTOMER_EMERGENCY_CONTACT_LIMIT_REACHED',
          `You can save at most ${max} emergency contacts.`,
        );
      }
      const isPrimary = input.isPrimary === true || !rows.some((row) => row.isPrimary);
      if (isPrimary) await clearPrimary(tx, userId);
      return toDto(
        await tx.emergencyContact.create({
          data: {
            userId,
            customerId,
            name: input.fullName,
            relation: source.relationText ?? input.relationship,
            relationship: input.relationship,
            isPrimary,
            attestedAt: source.unattested ? null : new Date(),
            ...secured,
          },
        }),
      );
    });
  } catch (err) {
    await releaseAddSlot(slot);
    return asDuplicate(err);
  }
};

const findOwned = async (tx: TransactionClient, userId: string, id: string) => {
  const row = await tx.emergencyContact.findFirst({ where: { id, userId } });
  if (!row) {
    throw customerError('CUSTOMER_EMERGENCY_CONTACT_NOT_FOUND', 'Emergency contact not found.');
  }
  return row;
};

const update = async (
  customerId: string,
  userId: string,
  contactId: string,
  input: ContactUpdateDto,
  source: LegacyContactSource = {},
) => {
  const number = input.phoneNumber === undefined ? null : parseNumber(input.phoneNumber);
  if (number) await assertNotOwnNumber(userId, number);

  return prisma
    .$transaction(async (tx) => {
      await lockActiveCustomer(tx, customerId);
      const current = await findOwned(tx, userId, contactId);
      if (number) {
        const others = await tx.emergencyContact.findMany({
          where: { userId, id: { not: contactId } },
        });
        assertNotSaved(others, number);
      }
      // Editing a legacy row brings it under this module and encrypts its number.
      const stored = number ?? (current.phoneNumber && contactNumber(current));
      if (input.isPrimary) await clearPrimary(tx, userId, contactId);
      await tx.emergencyContact.update({
        where: { id: contactId },
        data: {
          customerId,
          ...(input.fullName ? { name: input.fullName } : {}),
          ...(input.relationship
            ? { relationship: input.relationship, relation: input.relationship }
            : {}),
          ...(input.isPrimary === undefined ? {} : { isPrimary: input.isPrimary }),
          ...(number
            ? { attestedAt: source.unattested ? null : new Date(), notifiedAt: null }
            : {}),
          ...(stored ? protectedNumber(toE164(stored) ?? stored) : {}),
        },
      });
      await promoteOnlyContact(tx, userId, customerId);
      return toDto(await findOwned(tx, userId, contactId));
    })
    .catch(asDuplicate);
};

const remove = async (customerId: string, userId: string, contactId: string): Promise<void> => {
  await prisma.$transaction(async (tx) => {
    await lockActiveCustomer(tx, customerId);
    await findOwned(tx, userId, contactId);
    await tx.emergencyContact.delete({ where: { id: contactId } });
    await promoteOnlyContact(tx, userId, customerId);
  });
};

export const CustomerContactService = { list, create, update, remove };
