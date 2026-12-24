import type {
  CancellationAdjustmentInstruction,
  CancellationAdjustmentTarget,
  CancellationFee,
  CancellationPolicy,
  Prisma,
  Ride,
} from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { config } from '../../config';
import { HUNDRED, multiply, roundMoney, toDecimal, toFixedMoney } from '../../utils/money';
import { SYSTEM_ACTOR } from '../earning/earning.state';
import { PERMISSION } from './cancellation-refund.constant';
import { notifyAdmins } from './cancellation-refund.notification';
import { recordCancellationHistory } from './cancellation-refund.state';

/**
 * §7.3 and §20. Tells the owner of Driver earnings or Operator revenue to credit a share of a
 * collected fee. It only ever adds: taking money back is always a person's decision there.
 */

export type InstructionResult =
  { applied: true; reference: string } | { applied: false; reason: string };

/** Implemented by Part 19 and Part 20. An answer is final, an exception is retried. */
export type InstructionHandler = (
  instruction: CancellationAdjustmentInstruction,
) => Promise<InstructionResult>;

const handlers = new Map<CancellationAdjustmentTarget, InstructionHandler>();

/** Without a handler the instruction waits, so Part 21 works before Parts 19 and 20 are enabled. */
export const registerInstructionHandler = (
  target: CancellationAdjustmentTarget,
  handler: InstructionHandler,
): void => {
  handlers.set(target, handler);
};

const shares = (
  fee: CancellationFee,
  ride: Pick<Ride, 'driverProfileId' | 'operatorId'>,
): Array<{
  target: CancellationAdjustmentTarget;
  beneficiaryId: string;
  amount: Prisma.Decimal;
}> => {
  const { percentages } = fee.allocationSnapshot as {
    percentages: Partial<Record<'driver' | 'operator', string | number>>;
  };
  const share = (percentage: string | number | undefined): Prisma.Decimal =>
    roundMoney(multiply(fee.adjustedAmount, toDecimal(percentage ?? 0)).div(HUNDRED));
  return [
    {
      target: 'DRIVER_EARNING' as const,
      beneficiaryId: ride.driverProfileId,
      amount: share(percentages.driver),
    },
    {
      target: 'OPERATOR_REVENUE' as const,
      beneficiaryId: ride.operatorId,
      amount: share(percentages.operator),
    },
  ].filter(
    (entry): entry is typeof entry & { beneficiaryId: string } =>
      entry.beneficiaryId !== null && entry.amount.greaterThan(0),
  );
};

/** Called once the fee was really collected; a calculated fee alone pays nobody (§7.4). */
const createForFee = async (
  tx: TransactionClient,
  fee: CancellationFee & { policy: Pick<CancellationPolicy, 'scenario'> },
): Promise<void> => {
  if (!config.cancellationRefund.compensationEnabled || fee.collectionStatus !== 'COLLECTED')
    return;
  const ride = await tx.ride.findUniqueOrThrow({
    where: { id: fee.rideId },
    select: { driverProfileId: true, operatorId: true },
  });
  for (const { target, beneficiaryId, amount } of shares(fee, ride)) {
    const idempotencyKey = `cancellation-adjustment:${fee.cancellationId}:${target}`;
    const { count } = await tx.cancellationAdjustmentInstruction.createMany({
      data: [
        {
          cancellationId: fee.cancellationId,
          rideId: fee.rideId,
          target,
          beneficiaryId,
          reason:
            fee.policy.scenario === 'CUSTOMER_NO_SHOW'
              ? 'CUSTOMER_NO_SHOW_COMPENSATION'
              : 'CANCELLATION_COMPENSATION',
          amount,
          currency: fee.currency,
          policyReference: `${fee.policyId}:${fee.policyVersion}`,
          idempotencyKey,
        },
      ],
      skipDuplicates: true,
    });
    if (count === 0) continue;
    await recordCancellationHistory(tx, {
      rideId: fee.rideId,
      cancellationId: fee.cancellationId,
      action: `${target}_INSTRUCTION`,
      newStatus: 'PENDING',
      actor: SYSTEM_ACTOR,
      metadata: { beneficiaryId, amount: toFixedMoney(amount) },
      idempotencyKey,
    });
  }
};

const deliver = async (instructionId: string): Promise<boolean> => {
  const instruction = await prisma.cancellationAdjustmentInstruction.findUnique({
    where: { id: instructionId },
  });
  if (instruction?.status !== 'PENDING') return false;
  const handler = handlers.get(instruction.target);
  if (!handler) return false;

  let result: InstructionResult;
  try {
    result = await handler(instruction);
  } catch (err) {
    await prisma.cancellationAdjustmentInstruction.updateMany({
      where: { id: instructionId, status: 'PENDING' },
      data: {
        attempts: { increment: 1 },
        lastError: err instanceof Error ? err.message.slice(0, 300) : 'unknown',
      },
    });
    throw err;
  }
  const status = result.applied ? 'DELIVERED' : 'REQUIRES_REVIEW';
  const changed = await prisma.$transaction(async (tx) => {
    const { count } = await tx.cancellationAdjustmentInstruction.updateMany({
      where: { id: instructionId, status: 'PENDING' },
      data: {
        status,
        attempts: { increment: 1 },
        lastError: result.applied ? null : result.reason,
        ...(result.applied && { resultReference: result.reference, deliveredAt: new Date() }),
      },
    });
    if (count === 0) return false;
    await recordCancellationHistory(tx, {
      rideId: instruction.rideId,
      cancellationId: instruction.cancellationId,
      action: `${instruction.target}_INSTRUCTION`,
      previousStatus: 'PENDING',
      newStatus: status,
      actor: SYSTEM_ACTOR,
      reason: result.applied ? null : result.reason,
      metadata: result.applied ? { reference: result.reference } : {},
    });
    return true;
  });
  if (changed && !result.applied) {
    notifyAdmins(
      PERMISSION.CANCELLATION_VIEW,
      'Cancellation compensation needs review',
      `A compensation of €${toFixedMoney(instruction.amount)} could not be applied.`,
      { instructionId, rideId: instruction.rideId, reason: result.reason },
    );
  }
  return changed && result.applied;
};

const pendingFor = async (rideId: string): Promise<string[]> =>
  (
    await prisma.cancellationAdjustmentInstruction.findMany({
      where: { rideId, status: 'PENDING' },
      select: { id: true },
    })
  ).map(({ id }) => id);

/** Delivers what a Ride still has open. A failure is left to the maintenance job. */
const deliverForRide = async (rideId: string): Promise<void> => {
  for (const id of await pendingFor(rideId)) {
    await deliver(id).catch((err: unknown) =>
      console.error(
        '[cancellation-refund] adjustment instruction failed',
        err instanceof Error ? err.message : 'unknown',
      ),
    );
  }
};

export const AdjustmentInstructionService = { createForFee, deliver, deliverForRide };
