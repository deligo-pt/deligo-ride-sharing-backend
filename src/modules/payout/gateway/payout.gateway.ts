import type { IncomingHttpHeaders } from 'node:http';

/** The boundary to a payout provider (§14.3). An adapter declares only what it really supports. */

export interface TransferInstruction {
  /** The same for every attempt of one payout: the provider must never transfer it twice. */
  idempotencyKey: string;
  payoutReference: string;
  amount: string;
  currency: string;
  destination: {
    accountHolderName: string;
    iban: string | null;
    bic: string | null;
    providerAccountReference: string | null;
  };
}

export interface TransferResult {
  /** NOT_FOUND: the provider never received this instruction. */
  status: 'SUCCEEDED' | 'FAILED' | 'PENDING' | 'NOT_FOUND';
  providerReference?: string | null;
  failureCode?: string | null;
  failureReason?: string | null;
  /** When the provider reports it, it must equal the payout. */
  amount?: string | null;
}

export interface PayoutWebhook extends TransferResult {
  eventId: string;
  eventType: string;
  idempotencyKey: string;
}

export interface PayoutGateway {
  readonly provider: string;
  createTransfer(instruction: TransferInstruction): Promise<TransferResult>;
  getTransfer(query: {
    idempotencyKey: string;
    providerReference: string | null;
  }): Promise<TransferResult>;
  /** Null when the signature or the payload cannot be trusted. */
  verifyWebhook(rawBody: Buffer, headers: IncomingHttpHeaders): PayoutWebhook | null;
}
