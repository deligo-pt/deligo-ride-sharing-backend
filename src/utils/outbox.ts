import type { Prisma } from '@prisma/client';
import type { TransactionClient } from '../config/db';
import { currentContext } from '../infrastructure/monitoring/execution-context';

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
  const correlationId = event.correlationId ?? currentContext()?.correlationId;
  await tx.outboxEvent.create({ data: { ...event, correlationId } });
};
