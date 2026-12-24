import { z } from 'zod';
import {
  AssociationContractType,
  DriverCommissionType,
  DriverEarningPolicyStatus,
  DriverEarningStatus,
  DriverEarningType,
  DriverFinanceCheck,
  DriverFinanceRecordStatus,
} from '@prisma/client';
import { amountField, currencyField } from '../payment/payment.validation';
import { EARNING_BASE_COMPONENTS } from './earning.constant';

export const idField = z.string().trim().min(1).max(64);
export const pageFields = {
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
};
export const periodFields = { from: z.coerce.date().optional(), to: z.coerce.date().optional() };
export const reasonField = z.string().trim().min(10).max(500);
export const orderedPeriod: [
  (value: { from?: Date; to?: Date }) => boolean,
  { message: string; path: string[] },
] = [
  (value) => !value.from || !value.to || value.from <= value.to,
  { message: '`from` must not be after `to`.', path: ['from'] },
];

const listQuery = z
  .object({
    ...pageFields,
    ...periodFields,
    status: z.nativeEnum(DriverEarningStatus).optional(),
    rideReference: z.string().trim().min(1).max(64).optional(),
    earningType: z.nativeEnum(DriverEarningType).optional(),
    driverId: idField.optional(),
    operatorId: idField.optional(),
  })
  .refine(...orderedPeriod);
export type EarningListQuery = z.infer<typeof listQuery>;

const byPeriodQuery = z
  .object({ ...periodFields, period: z.enum(['day', 'week', 'month']).default('day') })
  .refine(...orderedPeriod);
export type ByPeriodQuery = z.infer<typeof byPeriodQuery>;

const summaryQuery = z.object({ driverId: idField.optional(), operatorId: idField.optional() });
export type SummaryQuery = z.infer<typeof summaryQuery>;

const reportQuery = z
  .object({ ...periodFields, operatorId: idField.optional() })
  .refine(...orderedPeriod);
export type ReportQuery = z.infer<typeof reportQuery>;

const reconciliationQuery = z.object({
  ...pageFields,
  status: z.nativeEnum(DriverFinanceRecordStatus).optional(),
  check: z.nativeEnum(DriverFinanceCheck).optional(),
});
export type ReconciliationQuery = z.infer<typeof reconciliationQuery>;

const issueQuery = z.object({
  ...pageFields,
  status: z.enum(['OPEN', 'RESOLVED']).default('OPEN'),
});
export type IssueQuery = z.infer<typeof issueQuery>;

const reasonBody = z.object({ reason: reasonField }).strict();
export type ReasonBody = z.infer<typeof reasonBody>;

const adjustBody = z
  .object({
    adjustmentType: z.enum([
      'BONUS',
      'INCENTIVE',
      'CORRECTION_CREDIT',
      'CORRECTION_DEBIT',
      'PENALTY',
      'DEDUCTION',
      'REVERSAL',
    ]),
    amount: amountField.optional(),
    reason: reasonField,
    description: z.string().trim().max(1000).optional(),
    sourceReference: z.string().trim().min(1).max(128).optional(),
  })
  .strict();
export type AdjustEarningBody = z.infer<typeof adjustBody>;

export const decimalField = (max: number, scale: number) =>
  z
    .union([z.number(), z.string()])
    .transform((value) => String(value).trim())
    .refine(
      (value) => new RegExp(`^\\d+(\\.\\d{1,${scale}})?$`).test(value) && Number(value) <= max,
      `Must be a number from 0 to ${max} with at most ${scale} decimal places.`,
    );

const policyBody = z
  .object({
    name: z.string().trim().min(3).max(120),
    description: z.string().trim().max(1000).optional(),
    earningType: z.nativeEnum(DriverEarningType),
    fixedAmount: decimalField(1_000_000, 2).optional(),
    percentageRate: decimalField(100, 4).optional(),
    perKmRate: decimalField(10_000, 4).optional(),
    perMinuteRate: decimalField(10_000, 4).optional(),
    commissionType: z.nativeEnum(DriverCommissionType),
    commissionValue: decimalField(1_000_000, 4).default('0'),
    fixedDeduction: decimalField(1_000_000, 2).default('0'),
    eligibleFareComponents: z.array(z.enum(EARNING_BASE_COMPONENTS)).max(20).default([]),
    excludeIncludedTax: z.boolean().default(true),
    applicableRideTypes: z
      .array(z.string().trim().toUpperCase().min(1).max(40))
      .max(20)
      .default([]),
    applicableOperators: z.array(idField).max(200).default([]),
    applicableContractTypes: z.array(z.nativeEnum(AssociationContractType)).max(4).default([]),
    effectiveFrom: z.coerce.date(),
    effectiveUntil: z.coerce.date().optional(),
    currency: currencyField.optional(),
  })
  .strict();
export type PolicyBody = z.infer<typeof policyBody>;

const policyListQuery = z.object({
  ...pageFields,
  status: z.nativeEnum(DriverEarningPolicyStatus).optional(),
  policyKey: idField.optional(),
  operatorId: idField.optional(),
});
export type PolicyListQuery = z.infer<typeof policyListQuery>;

const earningIdParams = z.object({ earningId: idField });
const policyIdParams = z.object({ policyId: idField });

export const EarningValidation = {
  list: { query: listQuery },
  byPeriod: { query: byPeriodQuery },
  summary: { query: summaryQuery },
  report: { query: reportQuery },
  reconciliation: { query: reconciliationQuery },
  issues: { query: issueQuery },
  byId: { params: earningIdParams },
  reason: { params: earningIdParams, body: reasonBody },
  adjust: { params: earningIdParams, body: adjustBody },
  policyList: { query: policyListQuery },
  policyCreate: { body: policyBody },
  policyById: { params: policyIdParams },
  policyVersion: { params: policyIdParams, body: policyBody },
};
