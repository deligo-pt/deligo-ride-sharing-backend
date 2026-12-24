import { z } from 'zod';
import {
  OperatorAdjustmentType,
  OperatorAgreementStatus,
  OperatorAgreementType,
  OperatorCommissionType,
  OperatorHoldType,
  OperatorPayableTransactionType,
  OperatorRevenueModel,
  OperatorRevenueStatus,
  OperatorSettlementFrequency,
  OperatorSettlementStatus,
  OperatorShareType,
} from '@prisma/client';
import { EARNING_BASE_COMPONENTS } from '../earning/earning.constant';
import {
  decimalField,
  idField,
  orderedPeriod,
  pageFields,
  periodFields,
  reasonField,
} from '../earning/earning.validation';
import { amountField } from '../payment/payment.validation';
import { bankAccountFields } from '../payout/payout.validation';
import { OPERATOR_FINANCE_CURRENCY } from './operator-finance.constant';

const currency = z.literal(OPERATOR_FINANCE_CURRENCY).optional();
const textField = (max: number): z.ZodString => z.string().trim().min(1).max(max);

// ------------------------------------------------------------------------------------- queries

const revenueFilters = {
  ...periodFields,
  driverId: idField.optional(),
  rideId: idField.optional(),
  rideReference: textField(64).optional(),
  revenueStatus: z.nativeEnum(OperatorRevenueStatus).optional(),
  agreementId: idField.optional(),
  currency,
};
const revenueQuery = z.object({ ...pageFields, ...revenueFilters }).refine(...orderedPeriod);
export type RevenueQuery = z.infer<typeof revenueQuery>;
const adminRevenueQuery = z
  .object({ ...pageFields, ...revenueFilters, operatorId: idField.optional() })
  .refine(...orderedPeriod);

const settlementFilters = {
  ...periodFields,
  settlementStatus: z.nativeEnum(OperatorSettlementStatus).optional(),
  settlementReference: textField(64).optional(),
  currency,
};
const settlementQuery = z.object({ ...pageFields, ...settlementFilters }).refine(...orderedPeriod);
export type SettlementQuery = z.infer<typeof settlementQuery>;
const adminSettlementQuery = z
  .object({ ...pageFields, ...settlementFilters, operatorId: idField.optional() })
  .refine(...orderedPeriod);

const adjustmentQuery = z
  .object({
    ...pageFields,
    ...periodFields,
    adjustmentType: z.nativeEnum(OperatorAdjustmentType).optional(),
    currency,
  })
  .refine(...orderedPeriod);
export type AdjustmentQuery = z.infer<typeof adjustmentQuery>;

const reportQuery = z
  .object({
    ...pageFields,
    ...revenueFilters,
    settlementStatus: z.nativeEnum(OperatorSettlementStatus).optional(),
    transactionType: z.nativeEnum(OperatorPayableTransactionType).optional(),
    period: z.enum(['day', 'week', 'month']).default('day'),
  })
  .refine(...orderedPeriod);
export type ReportQuery = z.infer<typeof reportQuery>;

const operatorListQuery = z.object({
  ...pageFields,
  search: textField(120).optional(),
});
export type OperatorListQuery = z.infer<typeof operatorListQuery>;

const agreementListQuery = z.object({
  ...pageFields,
  operatorId: idField.optional(),
  agreementKey: idField.optional(),
  status: z.nativeEnum(OperatorAgreementStatus).optional(),
});
export type AgreementListQuery = z.infer<typeof agreementListQuery>;

// ---------------------------------------------------------------------------------- agreements

const agreementFields = {
  agreementName: z.string().trim().min(3).max(120),
  agreementType: z.nativeEnum(OperatorAgreementType),
  revenueModel: z.nativeEnum(OperatorRevenueModel),
  platformCommissionType: z.nativeEnum(OperatorCommissionType),
  platformCommissionValue: decimalField(1_000_000, 4).optional(),
  operatorShareType: z.nativeEnum(OperatorShareType),
  operatorShareValue: decimalField(1_000_000, 4).optional(),
  fixedServiceFee: decimalField(1_000_000, 2).default('0'),
  eligibleFareComponents: z.array(z.enum(EARNING_BASE_COMPONENTS)).min(1).max(20),
  excludeIncludedTax: z.boolean().default(true),
  applicableRideTypes: z.array(z.string().trim().toUpperCase().min(1).max(40)).max(20).default([]),
  currency,
  effectiveFrom: z.coerce.date(),
  effectiveUntil: z.coerce.date().optional(),
  reason: reasonField,
};

type Terms = {
  agreementType: OperatorAgreementType;
  platformCommissionType: OperatorCommissionType;
  platformCommissionValue?: string;
  operatorShareType: OperatorShareType;
  operatorShareValue?: string;
  fixedServiceFee: string;
};

/** Rates are always stated, never assumed, and must fit the agreement type (§5, §6.4). */
const checkTerms = (terms: Terms, ctx: z.RefinementCtx): void => {
  const problem = (path: string, message: string): void =>
    void ctx.addIssue({ code: 'custom', path: [path], message });
  const { agreementType: type, platformCommissionType, operatorShareType } = terms;
  const commission = platformCommissionType !== 'NONE';
  const share = operatorShareType !== 'REMAINDER';
  const fee = Number(terms.fixedServiceFee) > 0;

  if (commission !== (terms.platformCommissionValue !== undefined)) {
    problem('platformCommissionValue', 'Required with a commission, not allowed without one.');
  }
  if (share !== (terms.operatorShareValue !== undefined)) {
    problem('operatorShareValue', 'Required with a stated share, not allowed with REMAINDER.');
  }
  if (platformCommissionType === 'PERCENTAGE' && Number(terms.platformCommissionValue) > 100) {
    problem('platformCommissionValue', 'A percentage cannot exceed 100.');
  }
  if (operatorShareType === 'PERCENTAGE' && Number(terms.operatorShareValue) > 100) {
    problem('operatorShareValue', 'A percentage cannot exceed 100.');
  }
  const fits: Record<OperatorAgreementType, boolean> = {
    COMMISSION_BASED: commission && !share && !fee,
    FIXED_FEE: fee && !commission && !share,
    REVENUE_SHARE: operatorShareType === 'PERCENTAGE' && !fee,
    HYBRID: [commission, share, fee].filter(Boolean).length >= 2,
    CUSTOM: true,
  };
  if (!fits[type]) problem('agreementType', `The terms do not form a ${type} agreement.`);
};

const agreementBody = z.object(agreementFields).strict().superRefine(checkTerms);
export type AgreementBody = z.infer<typeof agreementBody>;
const agreementCreateBody = z
  .object({ operatorId: idField, ...agreementFields })
  .strict()
  .superRefine(checkTerms);
export type AgreementCreateBody = z.infer<typeof agreementCreateBody>;

// ------------------------------------------------------------------------------- configuration

const configurationBody = z
  .object({
    settlementFrequency: z.nativeEnum(OperatorSettlementFrequency),
    settlementDay: z.number().int().min(1).max(28).optional(),
    minimumSettlementAmount: amountField,
    currency,
    automaticSettlement: z.boolean(),
    approvalRequired: z.boolean(),
    effectiveFrom: z.coerce.date().optional(),
    reason: reasonField,
  })
  .strict()
  .superRefine((value, ctx) => {
    const { settlementFrequency: frequency, settlementDay: day } = value;
    const weekly = frequency === 'WEEKLY' || frequency === 'BIWEEKLY';
    const valid =
      weekly || frequency === 'MONTHLY'
        ? day !== undefined && (!weekly || day <= 7)
        : day === undefined;
    if (!valid) {
      ctx.addIssue({
        code: 'custom',
        path: ['settlementDay'],
        message: 'Weekday 1 to 7 for WEEKLY and BIWEEKLY, day 1 to 28 for MONTHLY, else none.',
      });
    }
    if (
      value.automaticSettlement &&
      (frequency === 'ON_DEMAND' || frequency === 'CONTRACT_SPECIFIC')
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['automaticSettlement'],
        message: 'Automatic settlement needs a fixed schedule.',
      });
    }
  });
export type ConfigurationBody = z.infer<typeof configurationBody>;

// -------------------------------------------------------------------------------- destinations

const destinationBody = z
  .object({ ...bankAccountFields, legalEntityName: z.string().trim().min(2).max(200).optional() })
  .strict();
export type DestinationBody = z.infer<typeof destinationBody>;

const destinationPatchBody = z
  .object({
    isDefault: z.literal(true).optional(),
    verificationStatus: z.literal('DEACTIVATED').optional(),
    ...destinationBody.omit({ currency: true }).partial().shape,
  })
  .strict()
  .superRefine(({ isDefault, verificationStatus, ...details }, ctx) => {
    const chosen = [
      isDefault !== undefined,
      verificationStatus !== undefined,
      Object.values(details).some((value) => value !== undefined),
    ].filter(Boolean).length;
    if (chosen !== 1) {
      ctx.addIssue({
        code: 'custom',
        message: 'Send either isDefault, verificationStatus or changed account details.',
      });
    }
  });
export type DestinationPatchBody = z.infer<typeof destinationPatchBody>;

// --------------------------------------------------------------- settlements, holds, adjustments

const settlementBody = z.object({ amount: amountField.optional() }).strict();
export type SettlementBody = z.infer<typeof settlementBody>;

const reasonBody = z.object({ reason: reasonField }).strict();
export type ReasonBody = z.infer<typeof reasonBody>;

const holdBody = z
  .object({
    holdType: z.nativeEnum(OperatorHoldType),
    amount: amountField.optional(),
    currency,
    operatorRevenueId: idField.optional(),
    reason: reasonField,
    referenceType: textField(64).optional(),
    referenceId: textField(128).optional(),
  })
  .strict()
  .refine((value) => !(value.amount && value.operatorRevenueId), {
    path: ['amount'],
    message: 'A hold covers an amount or a revenue record, not both.',
  })
  .refine((value) => (value.referenceType === undefined) === (value.referenceId === undefined), {
    path: ['referenceId'],
    message: 'referenceType and referenceId belong together.',
  });
export type HoldBody = z.infer<typeof holdBody>;

const REVENUE_ONLY: OperatorAdjustmentType[] = ['REVENUE_REVERSAL', 'REFUND', 'CHARGEBACK'];

const adjustmentBody = z
  .object({
    adjustmentType: z.nativeEnum(OperatorAdjustmentType),
    amount: amountField.optional(),
    currency,
    operatorRevenueId: idField.optional(),
    settlementId: idField.optional(),
    reason: reasonField,
    description: z.string().trim().max(1000).optional(),
    reference: textField(128).optional(),
  })
  .strict()
  .superRefine(({ adjustmentType: type, ...value }, ctx) => {
    const problem = (path: string, message: string): void =>
      void ctx.addIssue({ code: 'custom', path: [path], message });
    const reversal = type === 'REVENUE_REVERSAL' || type === 'SETTLEMENT_REVERSAL';
    if (reversal === (value.amount !== undefined)) {
      problem('amount', reversal ? 'A reversal always covers the whole amount.' : 'Required.');
    }
    if (REVENUE_ONLY.includes(type) && !value.operatorRevenueId) {
      problem('operatorRevenueId', `Required for ${type}.`);
    }
    if (type === 'SETTLEMENT_REVERSAL' && value.operatorRevenueId) {
      problem('operatorRevenueId', 'Not allowed for SETTLEMENT_REVERSAL.');
    }
    if ((type === 'SETTLEMENT_REVERSAL') !== (value.settlementId !== undefined)) {
      problem('settlementId', 'Required for SETTLEMENT_REVERSAL, not allowed otherwise.');
    }
  });
export type AdjustmentBody = z.infer<typeof adjustmentBody>;

const operatorParams = z.object({ operatorId: idField });
const revenueParams = z.object({ revenueId: idField });
const settlementParams = z.object({ settlementId: idField });
const destinationParams = z.object({ destinationId: idField });
const agreementParams = z.object({ agreementId: idField });

export const OperatorFinanceValidation = {
  revenueList: { query: revenueQuery },
  adminRevenueList: { query: adminRevenueQuery },
  revenueById: { params: revenueParams },
  settlementList: { query: settlementQuery },
  adminSettlementList: { query: adminSettlementQuery },
  settlementById: { params: settlementParams },
  settlementCreate: { body: settlementBody },
  settlementReason: { params: settlementParams, body: reasonBody },
  adjustmentList: { query: adjustmentQuery },
  adjustmentCreate: { params: operatorParams, body: adjustmentBody },
  report: { query: reportQuery },
  destinationCreate: { body: destinationBody },
  destinationPatch: { params: destinationParams, body: destinationPatchBody },
  destinationReason: { params: destinationParams, body: reasonBody },
  operatorList: { query: operatorListQuery },
  operatorById: { params: operatorParams },
  holdCreate: { params: operatorParams, body: holdBody },
  holdRelease: { params: operatorParams.extend({ holdId: idField }), body: reasonBody },
  configuration: { params: operatorParams, body: configurationBody },
  agreementList: { query: agreementListQuery },
  agreementCreate: { body: agreementCreateBody },
  agreementById: { params: agreementParams },
  agreementVersion: { params: agreementParams, body: agreementBody },
  agreementReason: { params: agreementParams, body: reasonBody },
};
