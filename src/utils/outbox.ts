import type { Prisma } from '@prisma/client';
import type { TransactionClient } from '../config/db';

/**
 * Writes one domain event to the platform outbox. Always called with the transaction that made the
 * change, so the change and its event commit together. Payloads carry ids and codes, never personal
 * values or free text. Names are `lowercase.dotted` from the Platform Event Catalogue.
 */
export interface OutboxEventInput {
  eventName: string;
  aggregateType: string;
  aggregateId: string;
  payload: Prisma.InputJsonObject;
  actorType?: string;
  actorId?: string | null;
  correlationId?: string | null;
}

export const enqueueOutboxEvent = async (
  tx: TransactionClient,
  event: OutboxEventInput,
): Promise<void> => {
  await tx.outboxEvent.create({ data: event });
};
