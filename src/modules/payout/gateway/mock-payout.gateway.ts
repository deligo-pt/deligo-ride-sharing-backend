import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { config } from '../../../config';
import type { PayoutGateway, TransferInstruction, TransferResult } from './payout.gateway';

/** Offline provider for local development and tests. Never available in production. */

export const MOCK_PAYOUT_SIGNATURE_HEADER = 'x-mock-payout-signature';

/** LOST: the request never arrived. TIMEOUT: it arrived, but the answer did not. */
export type MockPayoutOutcome = 'SUCCEEDED' | 'FAILED' | 'PENDING' | 'TIMEOUT' | 'LOST';

const webhookSchema = z.object({
  eventId: z.string().min(1).max(128),
  eventType: z.string().min(1).max(64),
  idempotencyKey: z.string().min(1).max(128),
  status: z.enum(['SUCCEEDED', 'FAILED', 'PENDING']),
  providerReference: z.string().max(128).nullish(),
  failureCode: z.string().max(64).nullish(),
  failureReason: z.string().max(300).nullish(),
  amount: z.string().nullish(),
});

const resultFor = (outcome: MockPayoutOutcome, amount: string): TransferResult => ({
  status: outcome === 'TIMEOUT' ? 'SUCCEEDED' : outcome === 'LOST' ? 'NOT_FOUND' : outcome,
  providerReference: `mock_tr_${randomUUID()}`,
  amount,
  ...(outcome === 'FAILED' && {
    failureCode: 'ACCOUNT_REJECTED',
    failureReason: 'The bank rejected the transfer.',
  }),
});

/** Each user of the mock keeps its own transfers, signature header and secret. */
export const createMockTransferGateway = (
  signatureHeader: string,
  secretOf: () => string | undefined,
) => {
  const transfers = new Map<string, TransferResult>();
  const queued: MockPayoutOutcome[] = [];
  let sent = 0;

  return {
    provider: 'MOCK',

    async createTransfer(instruction: TransferInstruction): Promise<TransferResult> {
      await Promise.resolve();
      const known = transfers.get(instruction.idempotencyKey);
      if (known && known.status !== 'FAILED') return known;
      const outcome = queued.shift() ?? 'SUCCEEDED';
      if (outcome === 'LOST') throw new Error('mock network timeout');
      const result = resultFor(outcome, instruction.amount);
      transfers.set(instruction.idempotencyKey, result);
      if (result.status !== 'FAILED') sent += 1;
      if (outcome === 'TIMEOUT') throw new Error('mock network timeout');
      return result;
    },

    async getTransfer({ idempotencyKey }: { idempotencyKey: string }): Promise<TransferResult> {
      await Promise.resolve();
      return transfers.get(idempotencyKey) ?? { status: 'NOT_FOUND' };
    },

    verifyWebhook(rawBody, headers) {
      const webhookSecret = secretOf();
      const header = headers[signatureHeader];
      if (config.isProduction || !webhookSecret || typeof header !== 'string') return null;
      const expected = createHmac('sha256', webhookSecret).update(rawBody).digest();
      const received = Buffer.from(header, 'hex');
      if (received.length !== expected.length || !timingSafeEqual(received, expected)) return null;
      try {
        const parsed = webhookSchema.safeParse(JSON.parse(rawBody.toString('utf8')));
        return parsed.success ? parsed.data : null;
      } catch {
        return null;
      }
    },

    /** Test controls. */
    queue: (...outcomes: MockPayoutOutcome[]): void => void queued.push(...outcomes),
    settle: (idempotencyKey: string, outcome: 'SUCCEEDED' | 'FAILED'): void => {
      transfers.set(idempotencyKey, {
        ...transfers.get(idempotencyKey),
        ...resultFor(outcome, ''),
        amount: null,
      });
    },
    sentCount: (): number => sent,
    reset: (): void => {
      transfers.clear();
      queued.length = 0;
      sent = 0;
    },
  } satisfies PayoutGateway & Record<string, unknown>;
};

export const mockPayoutGateway = createMockTransferGateway(
  MOCK_PAYOUT_SIGNATURE_HEADER,
  () => config.driverPayouts.webhookSecret,
);
