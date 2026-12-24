import type { IncomingHttpHeaders } from 'node:http';
import type { OperatorSettlement, OperatorSettlementAttempt, Prisma } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { config } from '../../config';
import { isSameMoney, toFixedMoney } from '../../utils/money';
import { SYSTEM_ACTOR, type FinanceActor } from '../earning/earning.state';
import type {
  PayoutGateway,
  PayoutWebhook,
  TransferInstruction,
  TransferResult,
} from '../payout/gateway/payout.gateway';
import { readAccount } from './destination.service';
import { getSettlementGateway } from './gateway/settlement.gateway.registry';
import { IN_FLIGHT_SETTLEMENT_STATUSES } from './operator-finance.constant';
import { OperatorFinanceErrors } from './operator-finance.errors';
import { announce } from './operator-finance.notification';
import { changeSettlement, lockSettlement } from './operator-finance.state';
import { fail, reservationProblem, succeed } from './settlement.funds';
import {
  assertEnabled,
  assertOperatorEligible,
  destinationProblem,
  reserveAgain,
  settlementHash,
} from './settlement.service';

/**
 * Sends approved settlements and settles their outcome (§16, §17). The attempt is committed before
 * the provider is called, no transaction is open during the call, and only a definite answer moves
 * money: anything else is REQUIRES_REVIEW with the funds still reserved.
 */

const BATCH_SIZE = 20;

const withTimeout = async <T>(call: Promise<T>): Promise<T> => {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error('PROVIDER_TIMEOUT')),
      config.operatorSettlements.providerTimeoutMs,
    );
  });
  try {
    return await Promise.race([call, timeout]);
  } finally {
    clearTimeout(timer);
  }
};

/** Why the money must not leave right now, or null when it may (§16.1). */
const submissionProblem = async (
  tx: TransactionClient,
  settlement: OperatorSettlement,
): Promise<string | null> => {
  if (settlementHash(settlement) !== settlement.snapshotHash) return 'SNAPSHOT_CHANGED';
  const eligible = await assertOperatorEligible(tx, settlement.operatorId).then(
    () => true,
    () => false,
  );
  if (!eligible) return 'OPERATOR_NOT_ELIGIBLE';
  return (await destinationProblem(tx, settlement)) ?? reservationProblem(tx, settlement);
};

const newAttempt = async (
  tx: TransactionClient,
  settlement: OperatorSettlement,
): Promise<OperatorSettlementAttempt> => {
  const attempts = await tx.operatorSettlementAttempt.count({
    where: { settlementId: settlement.id },
  });
  return tx.operatorSettlementAttempt.create({
    data: {
      settlementId: settlement.id,
      attemptNumber: attempts + 1,
      provider: settlement.provider,
      idempotencyKey: settlement.settlementReference,
    },
  });
};

const instructionFor = async (
  tx: TransactionClient,
  settlement: OperatorSettlement,
): Promise<TransferInstruction> => {
  const destination = await tx.operatorSettlementDestination.findUniqueOrThrow({
    where: { id: settlement.payoutDestinationId },
  });
  return {
    idempotencyKey: settlement.settlementReference,
    payoutReference: settlement.settlementReference,
    amount: toFixedMoney(settlement.settlementAmount),
    currency: settlement.currency,
    destination: {
      accountHolderName: destination.accountHolderName,
      ...readAccount(destination),
      providerAccountReference: destination.providerAccountReference,
    },
  };
};

interface Submission {
  attempt: OperatorSettlementAttempt;
  instruction: TransferInstruction;
  gateway: PayoutGateway;
}

const startAttempt = async (
  tx: TransactionClient,
  settlement: OperatorSettlement,
  action: string,
  actor: FinanceActor,
  reason: string | null,
): Promise<{ processing: OperatorSettlement; submission: Submission }> => {
  const gateway = getSettlementGateway(settlement.provider);
  const attempt = await newAttempt(tx, settlement);
  const processing = await changeSettlement(tx, settlement, {
    to: 'PROCESSING',
    action,
    actor,
    reason,
    metadata: { attemptNumber: attempt.attemptNumber },
    data: {
      processedAt: new Date(),
      completedAt: null,
      failureCode: null,
      failureReason: null,
      reviewReason: null,
    },
  });
  const instruction = await instructionFor(tx, settlement);
  return { processing, submission: { attempt, instruction, gateway } };
};

/** Everything that must hold right before money leaves. Null when the settlement is not sent now. */
const prepare = async (settlementId: string): Promise<Submission | null> => {
  const { settlement, submission } = await prisma.$transaction(async (tx) => {
    const settlement = await lockSettlement(tx, settlementId);
    if (settlement.settlementStatus !== 'APPROVED') return { settlement, submission: null };
    const problem = await submissionProblem(tx, settlement);
    if (problem) {
      // The approval no longer covers what would be sent, so it is withdrawn (§14.1).
      const returned = await changeSettlement(tx, settlement, {
        to: 'PENDING_REVIEW',
        action: 'APPROVAL_INVALIDATED',
        actor: SYSTEM_ACTOR,
        reason: problem,
        data: { reviewReason: problem, approvedBy: null, approvedAt: null },
      });
      return { settlement: returned, submission: null };
    }
    const started = await startAttempt(tx, settlement, 'SUBMITTED', SYSTEM_ACTOR, null);
    return { settlement: started.processing, submission: started.submission };
  });
  announce(settlement);
  return submission;
};

const ATTEMPT_STATUS = {
  SUCCEEDED: 'SUCCEEDED',
  FAILED: 'FAILED',
  PENDING: 'PENDING',
  NOT_FOUND: 'UNCERTAIN',
} as const;

const requireReview = async (
  tx: TransactionClient,
  settlement: OperatorSettlement,
  reviewReason: string,
): Promise<OperatorSettlement | null> => {
  if (settlement.settlementStatus !== 'PROCESSING') return null;
  await tx.operatorSettlementAttempt.updateMany({
    where: {
      settlementId: settlement.id,
      OR: [{ responseStatus: null }, { responseStatus: 'PENDING' }],
    },
    data: { responseStatus: 'UNCERTAIN' },
  });
  return changeSettlement(tx, settlement, {
    to: 'REQUIRES_REVIEW',
    action: 'OUTCOME_UNCERTAIN',
    actor: SYSTEM_ACTOR,
    reason: reviewReason,
    data: { reviewReason },
  });
};

const applyInTx = async (
  tx: TransactionClient,
  settlementId: string,
  result: TransferResult,
  source: 'RESPONSE' | 'RECONCILIATION',
): Promise<OperatorSettlement | null> => {
  let settlement = await lockSettlement(tx, settlementId);
  const { status } = result;
  if (!IN_FLIGHT_SETTLEMENT_STATUSES.includes(settlement.settlementStatus)) {
    // The provider contradicts a closed settlement: nothing moves, but a person has to look.
    const contradicts =
      (settlement.settlementStatus === 'FAILED' && status === 'SUCCEEDED') ||
      (settlement.settlementStatus === 'SUCCEEDED' && status === 'FAILED');
    if (contradicts && !settlement.reviewReason) {
      await changeSettlement(tx, settlement, {
        action: 'PROVIDER_CONTRADICTION',
        actor: SYSTEM_ACTOR,
        data: { reviewReason: `PROVIDER_REPORTED_${status}` },
      });
    }
    return null;
  }

  const attempt = await tx.operatorSettlementAttempt.findFirst({
    where: { settlementId },
    orderBy: { attemptNumber: 'desc' },
  });
  if (attempt) {
    await tx.operatorSettlementAttempt.update({
      where: { id: attempt.id },
      data: {
        requestStatus: ATTEMPT_STATUS[status],
        responseStatus: ATTEMPT_STATUS[status],
        providerReference: result.providerReference ?? attempt.providerReference,
        failureCode: result.failureCode ?? null,
        failureReason: result.failureReason ?? null,
        sanitizedProviderResponse: {
          status,
          amount: result.amount ?? null,
        } satisfies Prisma.InputJsonObject,
        respondedAt: attempt.respondedAt ?? new Date(),
        ...(source === 'RECONCILIATION' && { reconciledAt: new Date() }),
      },
    });
  }
  if (result.providerReference && result.providerReference !== settlement.providerReference) {
    settlement = await changeSettlement(tx, settlement, {
      action: 'PROVIDER_REFERENCE_STORED',
      actor: SYSTEM_ACTOR,
      data: { providerReference: result.providerReference },
    });
  }

  if (status === 'SUCCEEDED') {
    const mismatch = result.amount && !isSameMoney(result.amount, settlement.settlementAmount);
    if (mismatch) return requireReview(tx, settlement, 'PROVIDER_AMOUNT_MISMATCH');
    return succeed(tx, settlement, SYSTEM_ACTOR);
  }
  if (status === 'FAILED') {
    return fail(tx, settlement, SYSTEM_ACTOR, {
      code: result.failureCode ?? 'PROVIDER_FAILED',
      reason: result.failureReason ?? 'The transfer failed.',
    });
  }
  return null;
};

const applyResult = async (
  settlementId: string,
  result: TransferResult,
  source: 'RESPONSE' | 'RECONCILIATION',
): Promise<boolean> => {
  const settled = await prisma.$transaction((tx) => applyInTx(tx, settlementId, result, source));
  if (settled) announce(settled);
  return settled !== null;
};

const markUncertain = async (settlementId: string, reason: string): Promise<void> => {
  const review = await prisma.$transaction(async (tx) =>
    requireReview(tx, await lockSettlement(tx, settlementId), reason),
  );
  if (review) announce(review);
};

/** A second attempt first asks what became of the earlier one, so money is never sent twice. */
const send = async (
  settlementId: string,
  { attempt, instruction, gateway }: Submission,
): Promise<void> => {
  const { idempotencyKey } = instruction;
  let result: TransferResult;
  try {
    if (attempt.attemptNumber > 1) {
      const known = await withTimeout(
        gateway.getTransfer({ idempotencyKey, providerReference: null }),
      );
      if (known.status === 'SUCCEEDED' || known.status === 'PENDING') {
        await applyResult(settlementId, known, 'RECONCILIATION');
        return;
      }
    }
    result = await withTimeout(gateway.createTransfer(instruction));
  } catch (err) {
    console.warn(
      '[operator-settlements] provider outcome unknown',
      settlementId,
      err instanceof Error ? err.name : 'unknown',
    );
    await markUncertain(settlementId, 'PROVIDER_OUTCOME_UNKNOWN');
    return;
  }
  if (result.status === 'NOT_FOUND') await markUncertain(settlementId, 'PROVIDER_OUTCOME_UNKNOWN');
  else await applyResult(settlementId, result, 'RESPONSE');
};

const submit = async (settlementId: string): Promise<boolean> => {
  const submission = await prepare(settlementId);
  if (!submission) return false;
  await send(settlementId, submission);
  return true;
};

const each = async (
  rows: ReadonlyArray<{ id: string }>,
  work: (id: string) => Promise<boolean>,
): Promise<number> => {
  let done = 0;
  for (const { id } of rows) {
    try {
      if (await work(id)) done += 1;
    } catch (err) {
      console.error(
        '[operator-settlements] settlement job failed',
        id,
        err instanceof Error ? err.message : 'unknown',
      );
    }
  }
  return done;
};

const processApproved = async (): Promise<number> => {
  if (!config.operatorSettlements.enabled) return 0;
  const settlements = await prisma.operatorSettlement.findMany({
    where: { settlementStatus: 'APPROVED' },
    orderBy: { approvedAt: 'asc' },
    take: BATCH_SIZE,
    select: { id: true },
  });
  return each(settlements, submit);
};

const query = (settlement: OperatorSettlement): Promise<TransferResult> =>
  withTimeout(
    getSettlementGateway(settlement.provider).getTransfer({
      idempotencyKey: settlement.settlementReference,
      providerReference: settlement.providerReference,
    }),
  );

/** Asks the provider about one transfer whose outcome is still open. It never sends one (§24.2). */
const reconcile = async (settlementId: string): Promise<boolean> => {
  const settlement = await prisma.operatorSettlement.findUniqueOrThrow({
    where: { id: settlementId },
  });
  if (!IN_FLIGHT_SETTLEMENT_STATUSES.includes(settlement.settlementStatus)) return false;
  const result = await query(settlement).catch((): TransferResult => ({ status: 'NOT_FOUND' }));
  if (result.status === 'SUCCEEDED' || result.status === 'FAILED') {
    return applyResult(settlementId, result, 'RECONCILIATION');
  }
  const stuckBefore = new Date(Date.now() - config.operatorSettlements.stuckMinutes * 60_000);
  if (settlement.settlementStatus === 'PROCESSING' && settlement.processedAt! < stuckBefore) {
    await markUncertain(settlementId, 'NO_PROVIDER_CONFIRMATION');
    return true;
  }
  // Moves it behind the settlements that were not asked about yet.
  await prisma.operatorSettlement.updateMany({
    where: { id: settlementId, version: settlement.version },
    data: { updatedAt: new Date() },
  });
  return false;
};

const reconcileInFlight = async (): Promise<number> => {
  const settlements = await prisma.operatorSettlement.findMany({
    where: {
      settlementStatus: { in: IN_FLIGHT_SETTLEMENT_STATUSES },
      processedAt: { lt: new Date(Date.now() - config.operatorSettlements.providerTimeoutMs * 3) },
    },
    orderBy: { updatedAt: 'asc' },
    take: BATCH_SIZE,
    select: { id: true },
  });
  return each(settlements, reconcile);
};

type RetryAudit = (
  tx: TransactionClient,
  before: OperatorSettlement,
  after: OperatorSettlement,
) => Promise<void>;

/** An uncertain transfer is sent again only when the provider confirms it never received it. */
const retryUncertain = async (
  seen: OperatorSettlement,
  actor: FinanceActor,
  reason: string,
  audit: RetryAudit,
): Promise<void> => {
  const known = await query(seen).catch(() => null);
  if (known?.status === 'NOT_FOUND') {
    const submission = await prisma.$transaction(async (tx) => {
      const settlement = await lockSettlement(tx, seen.id);
      const { settlementStatus: status } = settlement;
      if (status !== 'REQUIRES_REVIEW') throw OperatorFinanceErrors.notRetryable(status);
      const problem = await submissionProblem(tx, settlement);
      if (problem) throw OperatorFinanceErrors.notRetryable(status, problem);
      const started = await startAttempt(tx, settlement, 'RETRIED', actor, reason);
      await audit(tx, settlement, started.processing);
      return started.submission;
    });
    await send(seen.id, submission);
    return;
  }
  // A known outcome is applied; without one nothing is sent and it stays in review.
  const settled = await prisma.$transaction(async (tx) => {
    const before = await lockSettlement(tx, seen.id);
    const after = known ? await applyInTx(tx, seen.id, known, 'RECONCILIATION') : null;
    await audit(tx, before, after ?? before);
    return after;
  });
  if (settled) announce(settled);
};

/** Retries the same logical transfer (§17.1): a new attempt under the same idempotency key. */
const retry = async (
  settlementId: string,
  actor: FinanceActor,
  reason: string,
  audit: RetryAudit,
): Promise<OperatorSettlement> => {
  assertEnabled();
  const seen = await prisma.operatorSettlement.findUnique({ where: { id: settlementId } });
  if (!seen) throw OperatorFinanceErrors.settlementNotFound();
  if (seen.settlementStatus === 'REQUIRES_REVIEW') {
    await retryUncertain(seen, actor, reason, audit);
  } else {
    await prisma.$transaction(async (tx) => {
      const settlement = await lockSettlement(tx, settlementId);
      // The provider later reported success for it: sending it again would pay twice.
      if (settlement.settlementStatus !== 'FAILED' || settlement.reviewReason) {
        throw OperatorFinanceErrors.notRetryable(
          settlement.settlementStatus,
          settlement.reviewReason ?? undefined,
        );
      }
      await reserveAgain(tx, settlement, actor);
      const after = await changeSettlement(tx, settlement, {
        to: 'APPROVED',
        action: 'RETRIED',
        actor,
        reason,
        data: { completedAt: null },
      });
      await audit(tx, settlement, after);
    });
    await submit(settlementId);
  }
  return prisma.operatorSettlement.findUniqueOrThrow({ where: { id: settlementId } });
};

const webhookOutcome = (event: PayoutWebhook, known: boolean): string =>
  known ? event.status : 'UNKNOWN_SETTLEMENT';

/** Authenticated by the provider's signature. Each event changes a settlement at most once. */
const handleWebhook = async (
  rawBody: Buffer,
  headers: IncomingHttpHeaders,
): Promise<{ duplicate: boolean }> => {
  const gateway = getSettlementGateway(config.operatorSettlements.provider);
  const event = gateway.verifyWebhook(rawBody, headers);
  if (!event) throw OperatorFinanceErrors.webhookInvalid();
  const { duplicate, settled } = await prisma.$transaction(async (tx) => {
    const settlement = await tx.operatorSettlement.findUnique({
      where: { settlementReference: event.idempotencyKey },
      select: { id: true, provider: true },
    });
    const known = settlement?.provider === gateway.provider ? settlement : null;
    const { count } = await tx.operatorSettlementWebhookEvent.createMany({
      data: [
        {
          provider: gateway.provider,
          eventId: event.eventId,
          eventType: event.eventType,
          settlementId: known?.id ?? null,
          outcome: webhookOutcome(event, known !== null),
          sanitizedPayload: {
            settlementReference: event.idempotencyKey,
            status: event.status,
            amount: event.amount ?? null,
            failureCode: event.failureCode ?? null,
          },
        },
      ],
      skipDuplicates: true,
    });
    if (count === 0) return { duplicate: true, settled: null };
    return {
      duplicate: false,
      settled: known ? await applyInTx(tx, known.id, event, 'RECONCILIATION') : null,
    };
  });
  if (settled) announce(settled);
  return { duplicate };
};

export const OperatorSettlementProcessingService = {
  submit,
  processApproved,
  reconcile,
  reconcileInFlight,
  retry,
  handleWebhook,
};
