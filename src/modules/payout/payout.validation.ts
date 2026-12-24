import { z } from 'zod';
import { DriverPayoutDestinationStatus, DriverPayoutStatus } from '@prisma/client';
import {
  idField,
  orderedPeriod,
  pageFields,
  periodFields,
  reasonField,
} from '../earning/earning.validation';
import { EARNING_CURRENCY } from '../earning/earning.constant';
import { amountField } from '../payment/payment.validation';

const requestBody = z
  .object({
    amount: amountField.optional(),
    destinationId: idField.optional(),
    operatorId: idField.optional(),
  })
  .strict();
export type PayoutRequestBody = z.infer<typeof requestBody>;

const listQuery = z
  .object({
    ...pageFields,
    ...periodFields,
    status: z.nativeEnum(DriverPayoutStatus).optional(),
    payoutReference: z.string().trim().min(1).max(64).optional(),
    driverId: idField.optional(),
    operatorId: idField.optional(),
  })
  .refine(...orderedPeriod);
export type PayoutListQuery = z.infer<typeof listQuery>;

const reasonBody = z.object({ reason: reasonField }).strict();
export type PayoutReasonBody = z.infer<typeof reasonBody>;

const overrideBody = z
  .object({
    outcome: z.enum(['SUCCEEDED', 'FAILED']),
    reason: reasonField,
    /** Where the proof is kept, for example a bank statement or provider case number. */
    evidenceReference: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9._:/-]{3,128}$/, 'Use letters, digits and . _ : / - only.'),
  })
  .strict();
export type PayoutOverrideBody = z.infer<typeof overrideBody>;

const reviewBody = z
  .object({ decision: z.enum(['APPROVE', 'REJECT']), reason: reasonField })
  .strict();
export type PayoutReviewBody = z.infer<typeof reviewBody>;

/** ISO 13616: move the first four characters to the end, letters become numbers, modulo 97 is 1. */
const isIban = (iban: string): boolean => {
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) return false;
  if (iban.startsWith('PT') && iban.length !== 25) return false;
  const digits = (iban.slice(4) + iban.slice(0, 4)).replace(/[A-Z]/g, (letter) =>
    String(letter.charCodeAt(0) - 55),
  );
  return [...digits].reduce((rest, digit) => (rest * 10 + Number(digit)) % 97, 0) === 1;
};

const compact = (value: string): string => value.replace(/\s+/g, '').toUpperCase();

/** A bank account as a person enters it. Shared with Part 20. */
export const bankAccountFields = {
  accountHolderName: z.string().trim().min(2).max(140),
  bankName: z.string().trim().min(2).max(140).optional(),
  iban: z.string().max(64).transform(compact).refine(isIban, 'The IBAN is not valid.'),
  bic: z
    .string()
    .max(20)
    .transform(compact)
    .refine((value) => /^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(value), 'The BIC is not valid.')
    .optional(),
  currency: z.literal(EARNING_CURRENCY).optional(),
};

const destinationBody = z.object(bankAccountFields).strict();
export type DestinationBody = z.infer<typeof destinationBody>;

const destinationListQuery = z.object({
  ...pageFields,
  status: z.nativeEnum(DriverPayoutDestinationStatus).optional(),
  driverId: idField.optional(),
});
export type DestinationListQuery = z.infer<typeof destinationListQuery>;

const payoutId = z.object({ payoutId: idField });
const destinationId = z.object({ destinationId: idField });

export const PayoutValidation = {
  request: { body: requestBody },
  list: { query: listQuery },
  byId: { params: payoutId },
  reason: { params: payoutId, body: reasonBody },
  override: { params: payoutId, body: overrideBody },
  review: { params: payoutId, body: reviewBody },
  destinationCreate: { body: destinationBody },
  destinationList: { query: destinationListQuery },
  destinationById: { params: destinationId },
  destinationReason: { params: destinationId, body: reasonBody },
};
