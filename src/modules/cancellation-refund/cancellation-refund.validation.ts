import { z } from 'zod';
import {
  CancellationFeePayer,
  CancellationFeeStatus,
  CancellationFeeType,
  CancellationPolicyScenario,
  CancellationSource,
  RefundApprovalStatus,
  RefundDisputeDecision,
  RefundDisputeStatus,
  RefundDisputeType,
  RefundMethod,
  RefundStatus,
  RideCancellationStatus,
  RideNoShowStatus,
  RideNoShowType,
  RideStatus,
} from '@prisma/client';
import {
  decimalField,
  idField,
  orderedPeriod,
  pageFields,
  periodFields,
  reasonField,
} from '../earning/earning.validation';
import { amountField, currencyField } from '../payment/payment.validation';
import { ApprovalBodies } from '../approvals/approval.validation';
import { CUSTOMER_REFUND_REASONS, REFUND_REASONS } from './cancellation-refund.constant';

const textField = (max: number) => z.string().trim().min(1).max(max);

// ------------------------------------------------------------------------------------- policies

const percentage = decimalField(100, 4);

const policyBody = z
  .object({
    /** Creates the next version of the policy this one belongs to. */
    basedOnPolicyId: idField.optional(),
    name: z.string().trim().min(3).max(120),
    description: z.string().trim().max(1000).optional(),
    scenario: z.nativeEnum(CancellationPolicyScenario).default('CANCELLATION'),
    applicableActor: z.nativeEnum(CancellationSource),
    applicableRideStatuses: z.array(z.nativeEnum(RideStatus)).max(20).default([]),
    applicableRideTypes: z.array(textField(64)).max(50).default([]),
    conditions: z.object({ afterWaitingPeriod: z.boolean().optional() }).strict().default({}),
    cancellationAllowed: z.boolean().default(true),
    refundApplicable: z.boolean().default(true),
    requiresApproval: z.boolean().default(false),
    feeCalculationType: z.nativeEnum(CancellationFeeType).default('NO_FEE'),
    feeAmount: decimalField(1_000_000, 4).optional(),
    feePayer: z.nativeEnum(CancellationFeePayer).default('CUSTOMER'),
    allocation: z
      .object({ driver: percentage, operator: percentage, platform: percentage })
      .strict()
      .optional(),
    waitingPeriodSeconds: z.number().int().min(0).max(86_400).optional(),
    effectiveFrom: z.coerce.date(),
    effectiveUntil: z.coerce.date().optional(),
    reason: reasonField,
  })
  .strict()
  .superRefine((policy, ctx) => {
    const problem = (path: string, message: string): void =>
      void ctx.addIssue({ code: 'custom', path: [path], message });
    const free = policy.feeCalculationType === 'NO_FEE';
    if (free !== (policy.feeAmount === undefined)) {
      problem('feeAmount', free ? 'Not allowed for NO_FEE.' : 'Required for this fee type.');
    }
    if (policy.feeCalculationType.startsWith('PERCENTAGE') && Number(policy.feeAmount) > 100) {
      problem('feeAmount', 'A percentage cannot be more than 100.');
    }
    if (policy.allocation) {
      const { driver, operator, platform } = policy.allocation;
      if (Math.abs(Number(driver) + Number(operator) + Number(platform) - 100) > 1e-9) {
        problem('allocation', 'The shares must add up to 100.');
      }
    }
    if (policy.effectiveUntil && policy.effectiveUntil <= policy.effectiveFrom) {
      problem('effectiveUntil', 'Must be after `effectiveFrom`.');
    }
    const noShow = policy.scenario === 'CUSTOMER_NO_SHOW' || policy.scenario === 'DRIVER_NO_SHOW';
    if ((noShow || policy.conditions.afterWaitingPeriod) && !policy.waitingPeriodSeconds) {
      problem('waitingPeriodSeconds', 'Required, and longer than zero, for this policy.');
    }
    if (noShow && (policy.requiresApproval || !policy.cancellationAllowed)) {
      problem('scenario', 'A no-show is reviewed after it was recorded, not before.');
    }
    const reporter = policy.scenario === 'CUSTOMER_NO_SHOW' ? 'DRIVER' : 'CUSTOMER';
    if (noShow && policy.applicableActor !== reporter) {
      problem('applicableActor', `Must be ${reporter}, who reports this no-show.`);
    }
    if (
      policy.scenario === 'EMERGENCY_TERMINATION' &&
      (policy.applicableActor !== 'ADMIN' || policy.requiresApproval || !policy.cancellationAllowed)
    ) {
      problem('scenario', 'An emergency termination is an approved administrator action.');
    }
    if (
      policy.applicableActor === 'SYSTEM' &&
      (policy.requiresApproval || !policy.cancellationAllowed)
    ) {
      problem('applicableActor', 'A system cancellation cannot be refused or wait for approval.');
    }
  });
export type PolicyBody = z.infer<typeof policyBody>;

const policyQuery = z.object({
  ...pageFields,
  scenario: z.nativeEnum(CancellationPolicyScenario).optional(),
  applicableActor: z.nativeEnum(CancellationSource).optional(),
  policyKey: idField.optional(),
  isActive: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .optional(),
});
export type PolicyListQuery = z.infer<typeof policyQuery>;

const reasonBody = z.object({ reason: reasonField }).strict();

// -------------------------------------------------------------------------------- cancellations

const cancellationQuery = z
  .object({
    ...pageFields,
    ...periodFields,
    source: z.nativeEnum(CancellationSource).optional(),
    status: z.nativeEnum(RideCancellationStatus).optional(),
    feeStatus: z.nativeEnum(CancellationFeeStatus).optional(),
    reason: textField(64).optional(),
    rideId: idField.optional(),
    driverId: idField.optional(),
    operatorId: idField.optional(),
  })
  .refine(...orderedPeriod);
export type CancellationListQuery = z.infer<typeof cancellationQuery>;

const operatorCancellationQuery = z
  .object({
    ...pageFields,
    ...periodFields,
    source: z.nativeEnum(CancellationSource).optional(),
    driverId: idField.optional(),
  })
  .refine(...orderedPeriod);
export type OperatorCancellationQuery = z.infer<typeof operatorCancellationQuery>;

const summaryQuery = z.object(periodFields).refine(...orderedPeriod);
export type CancellationSummaryQuery = z.infer<typeof summaryQuery>;

const reviewBody = z
  .object({ decision: z.enum(['APPROVE', 'REJECT']), reason: reasonField })
  .strict();
export type CancellationReviewBody = z.infer<typeof reviewBody>;

const correctionBody = z.object({ reasonCode: textField(64), reason: reasonField }).strict();
export type ReasonCorrectionBody = z.infer<typeof correctionBody>;

const feeBody = z
  .object({ adjustedAmount: decimalField(1_000_000, 2), reason: reasonField })
  .strict();
export type FeeAdjustmentBody = z.infer<typeof feeBody>;

// ------------------------------------------------------------------------------------- no-shows

const customerNoShowBody = z
  .object({
    note: textField(500).optional(),
    contactAttempts: z
      .array(
        z
          .object({ channel: z.enum(['CALL', 'MESSAGE', 'IN_APP']), attemptedAt: z.coerce.date() })
          .strict(),
      )
      .max(10)
      .optional(),
  })
  .strict();
export type CustomerNoShowBody = z.infer<typeof customerNoShowBody>;

const driverNoShowBody = z
  .object({ outcome: z.enum(['REASSIGN', 'CANCEL']), note: textField(500).optional() })
  .strict();
export type DriverNoShowBody = z.infer<typeof driverNoShowBody>;

const noShowQuery = z
  .object({
    ...pageFields,
    ...periodFields,
    noShowType: z.nativeEnum(RideNoShowType).optional(),
    status: z.nativeEnum(RideNoShowStatus).optional(),
    rideId: idField.optional(),
  })
  .refine(...orderedPeriod);
export type NoShowListQuery = z.infer<typeof noShowQuery>;

const noShowReviewBody = z
  .object({ decision: z.enum(['CONFIRM', 'REJECT']), reason: reasonField })
  .strict();
export type NoShowReviewBody = z.infer<typeof noShowReviewBody>;

// -------------------------------------------------------------------------------------- refunds

const refundRequestBody = z
  .object({
    amount: amountField.optional(),
    currency: currencyField.optional(),
    reason: z.enum(CUSTOMER_REFUND_REASONS),
    description: textField(1000).optional(),
    refundMethod: z.nativeEnum(RefundMethod).optional(),
  })
  .strict();
export type RefundRequestBody = z.infer<typeof refundRequestBody>;

const adminRefundBody = z
  .object({
    amount: amountField.optional(),
    currency: currencyField.optional(),
    refundReason: z.enum(REFUND_REASONS),
    description: textField(1000).optional(),
    refundMethod: z.nativeEnum(RefundMethod).optional(),
    reason: reasonField,
  })
  .strict();
export type AdminRefundBody = z.infer<typeof adminRefundBody>;

const refundQuery = z
  .object({
    ...pageFields,
    ...periodFields,
    status: z.nativeEnum(RefundStatus).optional(),
  })
  .refine(...orderedPeriod);
export type RefundListQuery = z.infer<typeof refundQuery>;

const adminRefundQuery = z
  .object({
    ...pageFields,
    ...periodFields,
    status: z.nativeEnum(RefundStatus).optional(),
    approvalStatus: z.nativeEnum(RefundApprovalStatus).optional(),
    refundMethod: z.nativeEnum(RefundMethod).optional(),
    rideId: idField.optional(),
    customerId: idField.optional(),
    refundReference: textField(64).optional(),
  })
  .refine(...orderedPeriod);
export type AdminRefundListQuery = z.infer<typeof adminRefundQuery>;

// ------------------------------------------------------------------------------------- disputes

const disputeBody = z
  .object({
    disputeReason: z.nativeEnum(RefundDisputeType),
    description: z.string().trim().min(10).max(2000),
    evidence: z
      .object({ references: z.array(textField(500)).min(1).max(10) })
      .strict()
      .optional(),
  })
  .strict();
export type DisputeBody = z.infer<typeof disputeBody>;

const disputeQuery = z
  .object({
    ...pageFields,
    ...periodFields,
    status: z.nativeEnum(RefundDisputeStatus).optional(),
    disputeReason: z.nativeEnum(RefundDisputeType).optional(),
    rideId: idField.optional(),
  })
  .refine(...orderedPeriod);
export type DisputeListQuery = z.infer<typeof disputeQuery>;

const resolveBody = z
  .object({
    decision: z.nativeEnum(RefundDisputeDecision),
    amount: amountField.optional(),
    reason: reasonField,
  })
  .strict();
export type DisputeResolveBody = z.infer<typeof resolveBody>;

const params = <Name extends string>(name: Name) =>
  z.object({ [name]: idField } as Record<Name, typeof idField>);

export const CancellationRefundValidation = {
  ride: { params: params('rideId') },
  policyList: { query: policyQuery },
  policyById: { params: params('policyId') },
  policyCreate: { body: policyBody },
  policyChange: { params: params('policyId'), body: reasonBody },
  cancellationList: { query: cancellationQuery },
  cancellationById: { params: params('cancellationId') },
  cancellationReview: { params: params('cancellationId'), body: reviewBody },
  reasonCorrection: { params: params('cancellationId'), body: correctionBody },
  feeAdjustment: { params: params('cancellationId'), body: feeBody },
  operatorCancellationList: { query: operatorCancellationQuery },
  operatorSummary: { query: summaryQuery },
  customerNoShow: { params: params('rideId'), body: customerNoShowBody },
  driverNoShow: { params: params('rideId'), body: driverNoShowBody },
  noShowList: { query: noShowQuery },
  noShowReview: { params: params('noShowId'), body: noShowReviewBody },
  refundRequest: { params: params('rideId'), body: refundRequestBody },
  adminRefund: { params: params('rideId'), body: adminRefundBody },
  refundList: { query: refundQuery },
  adminRefundList: { query: adminRefundQuery },
  refundById: { params: params('refundId') },
  refundApprove: { params: params('refundId'), body: ApprovalBodies.approve },
  refundReject: { params: params('refundId'), body: ApprovalBodies.reject },
  refundDispute: { params: params('refundId'), body: disputeBody },
  rideDispute: { params: params('rideId'), body: disputeBody },
  disputeList: { query: disputeQuery },
  disputeResolve: { params: params('disputeId'), body: resolveBody },
};
