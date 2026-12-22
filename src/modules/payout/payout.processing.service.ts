import type { IncomingHttpHeaders } from 'node:http';
import type { DriverPayout, DriverPayoutAttempt, Prisma } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { config } from '../../config';
import { isSameMoney, toFixedMoney } from '../../utils/money';
import {
  SYSTEM_ACTOR,
  financeReference,
  outstandingOf,
  type FinanceActor,
} from '../earning/earning.state';
import type { PayoutGateway, TransferInstruction, TransferResult } from './gateway/payout.gateway';
import { getPayoutGateway } from './gateway/payout.gateway.registry';
import {
  IN_FLIGHT_PAYOUT_STATUSES,
  PAYOUT_ATTEMPT_REFERENCE_PREFIX,
  TRANSFER_RETURNED,
} from './payout.constant';
import { readAccountDetails } from './payout.destination.service';
import { PayoutErrors } from './payout.errors';
import { fail, payableEarnings, reserve, succeed } from './payout.settlement';
import { changePayout, lockPayout, notifyPayout } from './payout.state';

/**
 * Sends approved payouts and settles their outcome (§14, §15). The attempt is committed before the
 * provider is called, no transaction is open during the call, and only a definite answer moves
 * money: anything else is REQUIRES_REVIEW with the funds still reserved.
 */

const BATCH_SIZE = 20;

const withTimeout = async <T>(call: Promise<T>): Promise<T> => {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error('PROVIDER_TIMEOUT')),
      config.driverPayouts.providerTimeoutMs,
    );
  });
  try {
    return await Promise.race([call, timeout]);
  } finally {
    clearTimeout(timer);
  }
};

const notifyOutcome = (payout: DriverPayout): void => {
  const amount = `€${toFixedMoney(payout.requestedAmount)}`;
  if (payout.payoutStatus === 'PROCESSING') {
    notifyPayout(payout, 'Payout processing', `Your payout of ${amount} is on its way.`);
  } else if (payout.payoutStatus === 'SUCCEEDED') {
    notifyPayout(payout, 'Payout completed', `Your payout of ${amount} was sent to your account.`);
  } else if (payout.payoutStatus === 'FAILED') {
    notifyPayout(
      payout,
      'Payout failed',
      `Your payout of ${amount} failed. The amount is available again.`,
    );
  } else if (payout.payoutStatus === 'REQUIRES_REVIEW') {
    notifyPayout(
      payout,
      'Payout under review',
      `We are confirming your payout of ${amount} with the bank.`,
    );
  }
};

/** An earning was reduced after this payout reserved it, so the payout would now pay too much. */
export const reservationIsStale = async (
  tx: TransactionClient,
  payoutId: string,
): Promise<boolean> => {
  const allocations = await tx.driverPayoutAllocation.findMany({
    where: { payoutId, status: 'ACTIVE' },
    include: { earning: true },
  });
  return (
    allocations.length === 0 ||
    allocations.some(
      ({ amount, earning }) => amount.isPositive() && outstandingOf(earning).isNegative(),
    )
  );
};

/** Why the money must not leave right now, or null when it may. */
const submissionProblem = async (
  tx: TransactionClient,
  payout: DriverPayout,
): Promise<string | null> => {
  const driver = await tx.driverProfile.findUniqueOrThrow({
    where: { id: payout.driverId },
    select: { accountStatus: true },
  });
  if (driver.accountStatus !== 'ACTIVE') return `DRIVER_ACCOUNT_${driver.accountStatus}`;
  const destination = await tx.driverPayoutDestination.findUniqueOrThrow({
    where: { id: payout.payoutDestinationId },
    select: { verificationStatus: true },
  });
  if (destination.verificationStatus !== 'VERIFIED')
    return `DESTINATION_${destination.verificationStatus}`;
  return (await reservationIsStale(tx, payout.id)) ? 'EARNING_CHANGED_AFTER_RESERVATION' : null;
};

const newAttempt = async (
  tx: TransactionClient,
  payout: DriverPayout,
): Promise<DriverPayoutAttempt> => {
  const attemptNumber =
    (await tx.driverPayoutAttempt.count({ where: { payoutId: payout.id } })) + 1;
  return tx.driverPayoutAttempt.create({
    data: {
      payoutId: payout.id,
      attemptReference: financeReference(PAYOUT_ATTEMPT_REFERENCE_PREFIX),
      attemptNumber,
      provider: payout.provider,
      idempotencyKey: payout.payoutReference,
      requestMetadata: { amount: toFixedMoney(payout.requestedAmount), currency: payout.currency },
    },
  });
};

interface Submission {
  attempt: DriverPayoutAttempt;
  instruction: TransferInstruction;
  gateway: PayoutGateway;
}

/** Everything that must hold right before money leaves. Null when the payout is not sent now. */
const prepare = async (payoutId: string): Promise<Submission | null> => {
  const outcome = await prisma.$transaction(async (tx) => {
    const payout = await lockPayout(tx, payoutId);
    if (payout.payoutStatus !== 'APPROVED') return null;
    const gateway = getPayoutGateway(payout.provider);
    const problem = await submissionProblem(tx, payout);
    if (problem) {
      await changePayout(tx, payout, {
        to: 'PENDING_REVIEW',
        action: 'RETURNED_TO_REVIEW',
        actor: SYSTEM_ACTOR,
        reason: problem,
        data: { reviewReason: problem, approvedAmount: null, approvedAt: null, approvedById: null },
      });
      return null;
    }
    const attempt = await newAttempt(tx, payout);
    const processing = await changePayout(tx, payout, {
      to: 'PROCESSING',
      action: 'SUBMITTED',
      actor: SYSTEM_ACTOR,
      metadata: { attemptReference: attempt.attemptReference },
      data: { processedAt: new Date(), completedAt: null, failureCode: null, failureReason: null },
    });
    return { processing, attempt, gateway, instruction: await instructionFor(tx, payout) };
  });
  if (!outcome) return null;
  notifyOutcome(outcome.processing);
  return outcome;
};

const instructionFor = async (
  tx: TransactionClient,
  payout: DriverPayout,
): Promise<TransferInstruction> => {
  const destination = await tx.driverPayoutDestination.findUniqueOrThrow({
    where: { id: payout.payoutDestinationId },
  });
  return {
    idempotencyKey: payout.payoutReference,
    payoutReference: payout.payoutReference,
    amount: toFixedMoney(payout.requestedAmount),
    currency: payout.currency,
    destination: {
      accountHolderName: destination.accountHolderName,
      ...readAccountDetails(destination),
      providerAccountReference: destination.providerAccountReference,
    },
  };
};

const ATTEMPT_STATUS = {
  SUCCEEDED: 'SUCCEEDED',
  FAILED: 'FAILED',
  PENDING: 'PENDING',
  NOT_FOUND: 'UNCERTAIN',
} as const;

const applyInTx = async (
  tx: TransactionClient,
  payoutId: string,
  result: TransferResult,
  actor: FinanceActor,
): Promise<DriverPayout | null> => {
  let payout = await lockPayout(tx, payoutId);
  const { status } = result;
  if (!IN_FLIGHT_PAYOUT_STATUSES.includes(payout.payoutStatus)) {
    // The provider contradicts a settled payout: nothing moves, but a person has to look.
    const contradicts =
      (payout.payoutStatus === 'FAILED' &&
        status === 'SUCCEEDED' &&
        payout.failureCode !== TRANSFER_RETURNED) ||
      (payout.payoutStatus === 'SUCCEEDED' && status === 'FAILED');
    if (contradicts && !payout.reviewReason) {
      await changePayout(tx, payout, {
        action: 'PROVIDER_CONTRADICTION',
        actor,
        data: { reviewReason: `PROVIDER_REPORTED_${status}` },
      });
    }
    return null;
  }

  const attempt = await tx.driverPayoutAttempt.findFirst({
    where: { payoutId },
    orderBy: { attemptNumber: 'desc' },
  });
  const settled = status === 'SUCCEEDED' || status === 'FAILED';
  if (attempt) {
    await tx.driverPayoutAttempt.update({
      where: { id: attempt.id },
      data: {
        status: ATTEMPT_STATUS[status],
        providerReference: result.providerReference ?? attempt.providerReference,
        failureCode: result.failureCode ?? null,
        failureReason: result.failureReason ?? null,
        responseMetadata: {
          status,
          amount: result.amount ?? null,
        } satisfies Prisma.InputJsonObject,
        completedAt: settled ? new Date() : null,
      },
    });
  }
  if (result.providerReference && result.providerReference !== payout.providerReference) {
    payout = await changePayout(tx, payout, {
      action: 'PROVIDER_REFERENCE_STORED',
      actor,
      data: { providerReference: result.providerReference },
    });
  }

  if (
    status === 'SUCCEEDED' &&
    result.amount &&
    !isSameMoney(result.amount, payout.requestedAmount)
  ) {
    return requireReview(tx, payout, 'PROVIDER_AMOUNT_MISMATCH', actor);
  }
  if (status === 'SUCCEEDED') return succeed(tx, payout, actor);
  if (status === 'FAILED') {
    return fail(tx, payout, actor, {
      code: result.failureCode ?? 'PROVIDER_FAILED',
      reason: result.failureReason ?? 'The transfer failed.',
    });
  }
  return null;
};

const requireReview = async (
  tx: TransactionClient,
  payout: DriverPayout,
  reviewReason: string,
  actor: FinanceActor = SYSTEM_ACTOR,
): Promise<DriverPayout | null> => {
  if (payout.payoutStatus !== 'PROCESSING') return null;
  await tx.driverPayoutAttempt.updateMany({
    where: { payoutId: payout.id, status: { in: ['INITIATED', 'PENDING'] } },
    data: { status: 'UNCERTAIN' },
  });
  return changePayout(tx, payout, {
    to: 'REQUIRES_REVIEW',
    action: 'OUTCOME_UNCERTAIN',
    actor,
    reason: reviewReason,
    data: { reviewReason },
  });
};

const applyResult = async (
  payoutId: string,
  result: TransferResult,
): Promise<DriverPayout | null> => {
  const settled = await prisma.$transaction((tx) => applyInTx(tx, payoutId, result, SYSTEM_ACTOR));
  if (settled) notifyOutcome(settled);
  return settled;
};

const markUncertain = async (payoutId: string, reason: string): Promise<void> => {
  const review = await prisma.$transaction(async (tx) =>
    requireReview(tx, await lockPayout(tx, payoutId), reason),
  );
  if (review) notifyOutcome(review);
};

/** A second attempt first asks what became of the earlier one, so money is never sent twice. */
const send = async (
  payoutId: string,
  { attempt, instruction, gateway }: Submission,
): Promise<void> => {
  let result: TransferResult;
  try {
    if (attempt.attemptNumber > 1) {
      const known = await withTimeout(
        gateway.getTransfer({
          idempotencyKey: instruction.idempotencyKey,
          providerReference: null,
        }),
      );
      if (known.status === 'SUCCEEDED' || known.status === 'PENDING') {
        await applyResult(payoutId, known);
        return;
      }
    }
    result = await withTimeout(gateway.createTransfer(instruction));
  } catch (err) {
    console.warn(
      '[driver-payouts] provider outcome unknown',
      payoutId,
      err instanceof Error ? err.name : 'unknown',
    );
    await markUncertain(payoutId, 'PROVIDER_OUTCOME_UNKNOWN');
    return;
  }
  if (result.status === 'NOT_FOUND') await markUncertain(payoutId, 'PROVIDER_OUTCOME_UNKNOWN');
  else await applyResult(payoutId, result);
};

const submit = async (payoutId: string): Promise<boolean> => {
  const submission = await prepare(payoutId);
  if (!submission) return false;
  await send(payoutId, submission);
  return true;
};

const each = async (
  ids: Array<{ id: string }>,
  work: (id: string) => Promise<boolean>,
): Promise<number> => {
  let done = 0;
  for (const { id } of ids) {
    try {
      if (await work(id)) done += 1;
    } catch (err) {
      console.error(
        '[driver-payouts] payout job failed',
        id,
        err instanceof Error ? err.message : 'unknown',
      );
    }
  }
  return done;
};

/** §23.3 */
const processApproved = async (): Promise<number> => {
  if (!config.driverPayouts.enabled) return 0;
  const payouts = await prisma.driverPayout.findMany({
    where: { payoutStatus: 'APPROVED' },
    orderBy: { approvedAt: 'asc' },
    take: BATCH_SIZE,
    select: { id: true },
  });
  return each(payouts, submit);
};

const query = async (
  payout: Pick<DriverPayout, 'id' | 'payoutReference' | 'provider' | 'providerReference'>,
): Promise<TransferResult> =>
  withTimeout(
    getPayoutGateway(payout.provider).getTransfer({
      idempotencyKey: payout.payoutReference,
      providerReference: payout.providerReference,
    }),
  );

/** §23.4: asks the provider about every transfer whose outcome is still open. It never sends one. */
const reconcileInFlight = async (): Promise<number> => {
  const now = Date.now();
  const stuckBefore = new Date(now - config.driverPayouts.stuckMinutes * 60_000);
  const payouts = await prisma.driverPayout.findMany({
    where: {
      payoutStatus: { in: IN_FLIGHT_PAYOUT_STATUSES },
      processedAt: { lt: new Date(now - config.driverPayouts.providerTimeoutMs * 3) },
    },
    orderBy: { updatedAt: 'asc' },
    take: BATCH_SIZE,
  });
  return each(payouts, async (id) => {
    const payout = payouts.find((row) => row.id === id)!;
    const result = await query(payout).catch((): TransferResult => ({ status: 'NOT_FOUND' }));
    if (result.status === 'SUCCEEDED' || result.status === 'FAILED')
      return (await applyResult(id, result)) !== null;
    if (payout.payoutStatus === 'PROCESSING' && payout.processedAt! < stuckBefore) {
      await markUncertain(id, 'NO_PROVIDER_CONFIRMATION');
      return true;
    }
    // Moves it behind the payouts that were not asked about yet.
    await prisma.driverPayout.updateMany({
      where: { id, version: payout.version },
      data: { updatedAt: new Date() },
    });
    return false;
  });
};

/**
 * Retries the same logical transfer (§15.3). A failed payout reserves its funds again first; an
 * uncertain one is sent again only when the provider confirms it never received it.
 */
const retry = async (
  payoutId: string,
  actor: FinanceActor,
  reason: string,
  audit: (tx: TransactionClient, before: DriverPayout, after: DriverPayout) => Promise<void>,
): Promise<DriverPayout> => {
  if (!config.driverPayouts.enabled) throw PayoutErrors.disabled();
  const seen = await prisma.driverPayout.findUnique({ where: { id: payoutId } });
  if (!seen) throw PayoutErrors.notFound();

  if (seen.payoutStatus === 'REQUIRES_REVIEW') {
    getPayoutGateway(seen.provider);
    const known = await query(seen).catch(() => null);
    if (known && (known.status === 'SUCCEEDED' || known.status === 'FAILED')) {
      const settled = await prisma.$transaction(async (tx) => {
        const before = await lockPayout(tx, payoutId);
        const after = await applyInTx(tx, payoutId, known, actor);
        await audit(tx, before, after ?? before);
        return after;
      });
      if (settled) notifyOutcome(settled);
    } else if (known?.status === 'NOT_FOUND') {
      const submission = await prisma.$transaction(async (tx) => {
        const payout = await lockPayout(tx, payoutId);
        if (payout.payoutStatus !== 'REQUIRES_REVIEW')
          throw PayoutErrors.notRetryable(payout.payoutStatus);
        const problem = await submissionProblem(tx, payout);
        if (problem) throw PayoutErrors.notRetryable(payout.payoutStatus, problem);
        const attempt = await newAttempt(tx, payout);
        const after = await changePayout(tx, payout, {
          to: 'PROCESSING',
          action: 'RETRIED',
          actor,
          reason,
          metadata: { attemptReference: attempt.attemptReference },
          data: { processedAt: new Date(), reviewReason: null },
        });
        await audit(tx, payout, after);
        return {
          attempt,
          instruction: await instructionFor(tx, payout),
          gateway: getPayoutGateway(payout.provider),
        };
      });
      await send(payoutId, submission);
    } else {
      // Still pending or no answer: nothing is sent and the payout stays in review.
      await prisma.$transaction(async (tx) => {
        const payout = await lockPayout(tx, payoutId);
        await audit(tx, payout, payout);
      });
    }
    return prisma.driverPayout.findUniqueOrThrow({ where: { id: payoutId } });
  }

  await prisma.$transaction(async (tx) => {
    const payout = await lockPayout(tx, payoutId);
    if (payout.payoutStatus !== 'FAILED' || payout.failureCode === TRANSFER_RETURNED) {
      throw PayoutErrors.notRetryable(payout.payoutStatus);
    }
    await reserve(tx, payout, await payableEarnings(tx, payout.driverId, payout.operatorId), actor);
    const after = await changePayout(tx, payout, {
      to: 'APPROVED',
      action: 'RETRIED',
      actor,
      reason,
      data: { reviewReason: null, completedAt: null },
    });
    await audit(tx, payout, after);
  });
  await submit(payoutId);
  return prisma.driverPayout.findUniqueOrThrow({ where: { id: payoutId } });
};

/** Authenticated by the provider's signature. Each event changes a payout at most once. */
const handleWebhook = async (
  provider: string,
  rawBody: Buffer,
  headers: IncomingHttpHeaders,
): Promise<{ duplicate: boolean }> => {
  const gateway = getPayoutGateway(provider);
  const event = gateway.verifyWebhook(rawBody, headers);
  if (!event) throw PayoutErrors.webhookInvalid();
  const outcome = await prisma.$transaction(async (tx) => {
    const payout = await tx.driverPayout.findUnique({
      where: { payoutReference: event.idempotencyKey },
      select: { id: true, provider: true },
    });
    const known = payout?.provider === gateway.provider ? payout : null;
    const { count } = await tx.driverPayoutWebhookEvent.createMany({
      data: [
        {
          provider: gateway.provider,
          eventId: event.eventId,
          eventType: event.eventType,
          payoutId: known?.id ?? null,
        },
      ],
      skipDuplicates: true,
    });
    if (count === 0) return { duplicate: true, settled: null };
    return {
      duplicate: false,
      settled: known ? await applyInTx(tx, known.id, event, SYSTEM_ACTOR) : null,
    };
  });
  if (outcome.settled) notifyOutcome(outcome.settled);
  return { duplicate: outcome.duplicate };
};

export const PayoutProcessingService = {
  submit,
  processApproved,
  reconcileInFlight,
  retry,
  handleWebhook,
};
