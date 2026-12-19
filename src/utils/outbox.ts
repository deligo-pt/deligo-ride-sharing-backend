import type { Prisma } from '@prisma/client';
import type { TransactionClient } from '../config/db';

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
