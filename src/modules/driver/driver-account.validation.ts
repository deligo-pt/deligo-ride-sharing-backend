import { z } from 'zod';

const expectedVersion = z.number({ error: 'expectedVersion is required' }).int().min(0);

/** The reason codes an administrator may give (Part 4 addendum §4A.3). */
export const ADMIN_REASON_CODES = [
  'SAFETY_INCIDENT',
  'FRAUD_SUSPECTED',
  'DOCUMENT_FRAUD',
  'COMPLIANCE_BREACH',
  'REPEATED_VIOLATIONS',
  'REGULATORY_REQUEST',
  'OPERATOR_ESCALATION',
  'ADMIN_OTHER',
] as const;

const selfChange = z.strictObject({ expectedVersion });

const adminChange = z.strictObject({
  reasonCode: z.enum(ADMIN_REASON_CODES),
  note: z.string().trim().min(1).max(1000).optional(),
  expectedVersion,
});

const driverParams = z.object({ driverId: z.string().uuid('Invalid driver ID') });

const historyQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

const idempotencyKey = z.string().trim().min(8).max(128);

export type SelfStatusChangeInput = z.infer<typeof selfChange>;
export type AdminStatusChangeInput = z.infer<typeof adminChange>;
export type HistoryQuery = z.infer<typeof historyQuery>;

export const DriverAccountValidation = {
  selfChange,
  adminChange,
  driverParams,
  historyQuery,
  idempotencyKey,
};
