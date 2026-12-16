import type { CustomerPreference, SupportedLocale } from '@prisma/client';
import prisma from '../../config/db';
import { customerError } from './customer.errors';
import { isCustomerOnly } from './customer.profile.service';
import { assertVersion, lockActiveCustomer } from './customer.status';
import { LOCALE_NAMES } from './customer.validation-service';
import type { PreferencesUpdateDto } from './customer.validation';

/** Language, accessibility and ride preferences (spec 5). Values are never logged. */

const toDto = (row: CustomerPreference) => ({
  language: LOCALE_NAMES[row.language],
  accessibilityNeeds: row.accessibilityNeeds,
  preferredVehicleCategory: row.preferredVehicleCategory,
  receiptDelivery: row.receiptDelivery,
  defaultRideInstructions: row.defaultRideInstructions,
  version: row.version,
});

const toLocale = (language: 'pt-PT' | 'en'): SupportedLocale =>
  language === 'pt-PT' ? 'PT_PT' : 'EN';

const get = async (customerId: string) =>
  toDto(
    await prisma.customerPreference.upsert({
      where: { customerId },
      create: { customerId },
      update: {},
    }),
  );

const update = async (customerId: string, input: PreferencesUpdateDto) => {
  // Saving accessibility needs takes a consent that no module records yet. Clearing never does.
  if (input.accessibilityNeeds && input.accessibilityNeeds.length > 0) {
    throw customerError(
      'CUSTOMER_ACCESSIBILITY_CONSENT_REQUIRED',
      'Saving accessibility needs is not available yet.',
    );
  }
  const { version, language, ...rest } = input;

  return prisma.$transaction(async (tx) => {
    const customer = await lockActiveCustomer(tx, customerId);
    const current = await tx.customerPreference.upsert({
      where: { customerId },
      create: { customerId },
      update: {},
    });
    if (version !== undefined) assertVersion(current, version);
    const data = { ...rest, ...(language ? { language: toLocale(language) } : {}) };
    if (Object.keys(data).length === 0) return toDto(current);

    // Messages are still written in the User's language, so keep the two together.
    if (language && (await isCustomerOnly(tx, customer.userId))) {
      await tx.user.update({
        where: { id: customer.userId },
        data: { preferredLanguage: language === 'pt-PT' ? 'PT' : 'EN' },
      });
    }
    return toDto(
      await tx.customerPreference.update({
        where: { customerId },
        data: { ...data, version: { increment: 1 } },
      }),
    );
  });
};

export const CustomerPreferenceService = { get, update };
