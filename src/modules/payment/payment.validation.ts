import { z } from 'zod';
import {
  Prisma,
  PaymentMethodKind,
  PaymentMethodType,
  PaymentReconciliationStatus,
  PaymentStatus,
  PaymentType,
} from '@prisma/client';

export const amountField = z
  .union([z.number(), z.string()])
  .transform((value) => (typeof value === 'number' ? String(value) : value.trim()))
  .refine(
    (value) =>
      /^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(value) && new Prisma.Decimal(value).greaterThan(0),
    'Amount must be a positive number with at most 2 decimal places.',
  );

export const currencyField = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{3}$/, 'Currency must be a 3-letter ISO code.');

export const idempotencyKeyField = z
  .string()
  .trim()
  .min(1, 'Idempotency key cannot be empty.')
  .max(128, 'Idempotency key is too long.');

export const paymentIdParamSchema = z.object({
  paymentId: z.string().trim().min(1).max(64),
});

export const methodIdParamSchema = z.object({
  methodId: z.string().trim().min(1).max(64),
});

export const providerParamSchema = z.object({
  provider: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9_-]{1,40}$/, 'Invalid payment provider.'),
});

/** The Stripe API version of the app's mobile SDK, needed to issue an ephemeral key. */
export const stripeVersionField = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}(\.[a-z_]+)?$/, 'Invalid Stripe API version.');

export const setupIntentSchema = z.object({ stripeVersion: stripeVersionField.optional() }).strict();

export const createPaymentSchema = z
  .object({
    rideId: z.string().trim().min(1, 'rideId is required.').max(64),
    paymentMethodId: z.string().trim().min(1).max(64).optional(),
    method: z.nativeEnum(PaymentMethodKind).optional(),
    paymentType: z.nativeEnum(PaymentType).optional(),
    amount: amountField.optional(),
    currency: currencyField.optional(),
    idempotencyKey: idempotencyKeyField.optional(),
    stripeVersion: stripeVersionField.optional(),
  })
  .strict();

export const emptyBodySchema = z.object({}).strict().optional();

export const confirmPaymentSchema = emptyBodySchema;

export const retryPaymentSchema = z
  .object({
    paymentMethodId: z.string().trim().min(1).max(64).optional(),
    idempotencyKey: idempotencyKeyField.optional(),
    stripeVersion: stripeVersionField.optional(),
  })
  .strict();

// The provider is never client-chosen: a saved method always belongs to the server's configured
// default provider. The schema is strict, so a `provider` field is rejected rather than ignored.
export const createPaymentMethodSchema = z
  .object({
    providerMethodId: z.string().trim().min(1, 'providerMethodId is required.').max(255),
    type: z.nativeEnum(PaymentMethodType).default('CARD'),
    brand: z.string().trim().min(1).max(60).optional(),
    lastFourDigits: z
      .string()
      .trim()
      .regex(/^\d{4}$/, 'lastFourDigits must be exactly 4 digits.')
      .optional(),
    expiryMonth: z.number().int().min(1).max(12).optional(),
    expiryYear: z.number().int().min(new Date().getFullYear()).max(2100).optional(),
    isDefault: z.boolean().optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.expiryMonth === undefined || value.expiryYear === undefined) return;
    const now = new Date();
    if (
      value.expiryYear < now.getFullYear() ||
      (value.expiryYear === now.getFullYear() && value.expiryMonth < now.getMonth() + 1)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['expiryMonth'],
        message: 'Payment method expiry date is in the past.',
      });
    }
  });

const baseListQuery = {
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
};

export const listPaymentsQuerySchema = z.object({
  ...baseListQuery,
  status: z.nativeEnum(PaymentStatus).optional(),
  rideId: z.string().trim().min(1).max(64).optional(),
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
});

export const adminListPaymentsQuerySchema = listPaymentsQuerySchema.extend({
  customerId: z.string().trim().min(1).max(64).optional(),
  paymentReference: z.string().trim().min(1).max(64).optional(),
  provider: z.string().trim().toUpperCase().max(40).optional(),
});

export const refundSchema = z
  .object({
    amount: amountField.optional(),
    currency: currencyField.optional(),
    reasonCode: z.string().trim().max(64).optional(),
    reason: z.string().trim().min(3, 'A reason is required.').max(500),
    refundId: z.string().trim().min(1).max(128).optional(),
    idempotencyKey: idempotencyKeyField.optional(),
  })
  .strict();

export const reconciliationListQuerySchema = z.object({
  ...baseListQuery,
  paymentId: z.string().trim().min(1).max(64).optional(),
  status: z.nativeEnum(PaymentReconciliationStatus).optional(),
  discrepancyType: z.string().trim().min(1).max(80).optional(),
});

export const historyQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(500).default(200),
});

export const mockWebhookPayloadSchema = z.object({
  providerEventId: z.string().trim().min(1).max(200),
  eventType: z.string().trim().min(1).max(120),
  paymentReference: z.string().trim().min(1).max(128).optional(),
  providerTransactionId: z.string().trim().min(1).max(200).optional(),
  providerSessionId: z.string().trim().min(1).max(200).optional(),
  providerRefundId: z.string().trim().min(1).max(200).optional(),
  refundReference: z.string().trim().min(1).max(200).optional(),
  amount: z.union([z.number(), z.string()]).optional(),
  currency: z.string().trim().min(3).max(3).optional(),
  status: z.string().trim().min(1).max(80).optional(),
  occurredAt: z.string().datetime({ offset: true }).optional(),
});

export const mockWebhookHeaderSchema = z.object({
  'x-mock-signature': z.string().trim().min(1),
  'x-mock-timestamp': z.string().trim().min(1).optional(),
});

export type CreatePaymentDto = z.infer<typeof createPaymentSchema>;
export type RetryPaymentDto = z.infer<typeof retryPaymentSchema>;
export type CreatePaymentMethodDto = z.infer<typeof createPaymentMethodSchema>;
export type ListPaymentsQueryDto = z.infer<typeof listPaymentsQuerySchema>;
export type AdminListPaymentsQueryDto = z.infer<typeof adminListPaymentsQuerySchema>;
export type RefundDto = z.infer<typeof refundSchema>;
export type ReconciliationListQueryDto = z.infer<typeof reconciliationListQuerySchema>;
