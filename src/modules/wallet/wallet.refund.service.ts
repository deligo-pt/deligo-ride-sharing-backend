import { Prisma, type WalletTransaction } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { enqueueOutboxEvent } from '../../utils/outbox';
import { roundMoney } from '../../utils/money';
import { LEDGER_ACCOUNT_CODES, WALLET_CURRENCY, WALLET_EVENT_NAMES } from './wallet.constant';
import { WalletErrors } from './wallet.errors';
import { money } from './wallet.presenter';
import { WalletService } from './wallet.service';

/**
 * Part 18 §15. Part 21 decides a refund and sends one idempotent instruction; Part 18 only credits
 * the wallet and keeps the ledger straight. A refund never edits the transaction it refunds, and a
 * reversal never deletes one: both are new, linked rows.
 */

export interface WalletRefundInstruction {
  /** CustomerProfile.id (ADR-001). */
  customerId: string;
  amount: string;
  currency: string;
  /** Part 21's refund id: the stable reference this credit is traced by. */
  refundReference: string;
  /** A wallet RIDE_PAYMENT this refund credits against. */
  originalTransactionId?: string | null;
  /** Or the ride whose wallet or card payment is being refunded. */
  rideId?: string | null;
  idempotencyKey: string;
  reasonCode?: string | null;
  correlationId?: string | null;
}

interface RefundBase {
  base: Prisma.Decimal;
  prior: Prisma.Decimal;
  currency: string;
  originalTransactionId: string | null;
  paymentReference: string | null;
  rideId: string | null;
}

const sumRefunds = async (
  tx: TransactionClient,
  where: Prisma.WalletTransactionWhereInput,
): Promise<Prisma.Decimal> => {
  const sums = await tx.walletTransaction.aggregate({
    where: { type: 'REFUND', status: { in: ['COMPLETED', 'REVERSED'] }, ...where },
    _sum: { grossAmount: true },
  });
  return sums._sum.grossAmount ?? new Prisma.Decimal(0);
};

const resolveBase = async (
  tx: TransactionClient,
  wallet: { id: string; ownerId: string },
  instruction: WalletRefundInstruction,
): Promise<RefundBase> => {
  let original: WalletTransaction | null = null;
  if (instruction.originalTransactionId) {
    original = await tx.walletTransaction.findUnique({ where: { id: instruction.originalTransactionId } });
    if (!original || original.walletId !== wallet.id) throw WalletErrors.originalTransactionInvalid();
  } else if (instruction.rideId) {
    original = await tx.walletTransaction.findFirst({
      where: { walletId: wallet.id, rideId: instruction.rideId, type: 'RIDE_PAYMENT', status: 'COMPLETED' },
      orderBy: { createdAt: 'desc' },
    });
  }

  if (original) {
    if (original.type !== 'RIDE_PAYMENT') {
      throw WalletErrors.refundInvalid('Only a wallet ride payment can be refunded to the wallet.');
    }
    if (original.status !== 'COMPLETED') throw WalletErrors.originalTransactionInvalid();
    return {
      base: original.grossAmount,
      prior: await sumRefunds(tx, { originalTransactionId: original.id }),
      currency: original.currency,
      originalTransactionId: original.id,
      paymentReference: original.paymentReference,
      rideId: original.rideId,
    };
  }

  // A ride paid by card and refunded to the wallet: the original is the Part 17 payment.
  if (!instruction.rideId) throw WalletErrors.originalTransactionInvalid();
  const payment = await tx.payment.findUnique({ where: { rideId: instruction.rideId } });
  if (!payment || payment.customerId !== wallet.ownerId) throw WalletErrors.originalTransactionInvalid();
  if (!['CAPTURED', 'SUCCEEDED', 'PARTIALLY_REFUNDED', 'REFUND_PENDING'].includes(payment.status)) {
    throw WalletErrors.refundInvalid('The original payment was not completed.');
  }
  const gatewayRefunds = await tx.paymentRefund.aggregate({
    where: { paymentId: payment.id, status: { in: ['PENDING', 'PROCESSING', 'SUCCEEDED'] } },
    _sum: { amount: true },
  });
  const walletRefunds = await sumRefunds(tx, { paymentReference: payment.paymentReference, originalTransactionId: null });
  return {
    base: payment.amount,
    prior: (gatewayRefunds._sum.amount ?? new Prisma.Decimal(0)).plus(walletRefunds),
    currency: payment.currency,
    originalTransactionId: null,
    paymentReference: payment.paymentReference,
    rideId: payment.rideId,
  };
};

/** Credits an approved refund to the Customer wallet. Same instruction twice credits once. */
const credit = async (
  instruction: WalletRefundInstruction,
): Promise<{ applied: boolean; transactionId: string; transactionReference: string | null }> => {
  const amount = WalletService.parseGross(instruction.amount);
  if (!instruction.refundReference) throw WalletErrors.instructionInvalid('A refund reference is required.');
  if (!instruction.idempotencyKey) throw WalletErrors.idempotencyKeyRequired();
  if (instruction.currency.toUpperCase() !== WALLET_CURRENCY) throw WalletErrors.currencyMismatch();

  const wallet = await prisma.wallet.findFirst({
    where: { ownerType: 'CUSTOMER', ownerId: instruction.customerId },
    select: { id: true },
  });
  if (!wallet) throw WalletErrors.notFound();

  return WalletService.withWallet(wallet.id, async (tx, locked) => {
    const key = `wallet-refund:${instruction.idempotencyKey}`;
    const earlier = await tx.walletTransaction.findUnique({ where: { idempotencyKey: key } });
    if (earlier) {
      if (
        earlier.walletId !== locked.id ||
        !earlier.grossAmount.equals(amount) ||
        earlier.refundReference !== instruction.refundReference
      ) {
        throw WalletErrors.idempotencyConflict();
      }
      return { applied: false, transactionId: earlier.id, transactionReference: earlier.transactionReference };
    }

    const base = await resolveBase(tx, locked, instruction);
    if (base.currency.toUpperCase() !== instruction.currency.toUpperCase()) throw WalletErrors.currencyMismatch();
    const remaining = roundMoney(base.base.minus(base.prior));
    if (amount.greaterThan(remaining)) {
      throw WalletErrors.refundExceedsRefundable(money(remaining.isNegative() ? new Prisma.Decimal(0) : remaining));
    }

    const result = await WalletService.applyMovement(tx, {
      wallet: locked,
      kind: 'SYSTEM_CREDIT',
      type: 'REFUND',
      amount,
      balanceDelta: amount,
      idempotencyKey: key,
      sourceType: 'APPROVED_REFUND',
      sourceId: instruction.refundReference,
      refundReference: instruction.refundReference,
      originalTransactionId: base.originalTransactionId,
      paymentReference: base.paymentReference,
      rideId: base.rideId ?? instruction.rideId ?? null,
      description: `Refund ${instruction.refundReference}`,
      counterAccountCode: LEDGER_ACCOUNT_CODES.REFUND_CLEARING,
      correlationId: instruction.correlationId ?? null,
      ...(instruction.reasonCode ? { metadata: { reasonCode: instruction.reasonCode } } : {}),
    });
    return {
      applied: result.applied,
      transactionId: result.transaction.id,
      transactionReference: result.transaction.transactionReference,
    };
  });
};

const REVERSIBLE_TYPES = new Set(['TOP_UP', 'RIDE_PAYMENT', 'REFUND', 'ADJUSTMENT', 'CREDIT', 'DEBIT', 'REFERRAL_REWARD']);

/**
 * Corrects a completed transaction with a linked reversal (§15.4). The original stays as it was,
 * flagged REVERSED; the reversal mirrors its ledger journal. A reversal that would overdraw the
 * wallet is refused, never forced.
 */
const reverse = async (
  transactionId: string,
  options: {
    reason: string;
    idempotencyKey: string;
    actorId?: string | null;
    correlationId?: string | null;
  },
): Promise<{ applied: boolean; reversalId: string }> => {
  if (!options.reason.trim()) throw WalletErrors.transactionNotReversible('A reason is required.');
  const original = await prisma.walletTransaction.findUnique({
    where: { id: transactionId },
    select: { walletId: true },
  });
  if (!original) throw WalletErrors.transactionNotFound();

  return WalletService.withWallet(original.walletId, async (tx, wallet) => {
    const key = `wallet-reversal:${options.idempotencyKey}`;
    const earlier = await tx.walletTransaction.findUnique({ where: { idempotencyKey: key } });
    if (earlier) {
      if (earlier.originalTransactionId !== transactionId) throw WalletErrors.idempotencyConflict();
      return { applied: false, reversalId: earlier.id };
    }

    const row = await tx.walletTransaction.findUniqueOrThrow({ where: { id: transactionId } });
    if (row.status !== 'COMPLETED') {
      throw WalletErrors.transactionNotReversible(`A ${row.status.toLowerCase()} transaction cannot be reversed.`);
    }
    if (!REVERSIBLE_TYPES.has(row.type) || row.amount.isZero() || !row.ledgerTransactionId) {
      throw WalletErrors.transactionNotReversible();
    }
    const refunded = await tx.walletTransaction.count({
      where: { originalTransactionId: row.id, type: 'REFUND', status: 'COMPLETED' },
    });
    if (refunded > 0) {
      throw WalletErrors.transactionNotReversible('Reverse the refunds of this payment first.');
    }

    const result = await WalletService.applyMovement(tx, {
      wallet,
      kind: 'ADMIN',
      type: 'REVERSAL',
      amount: row.grossAmount,
      balanceDelta: row.amount.negated(),
      idempotencyKey: key,
      sourceType: 'WALLET_REVERSAL',
      sourceId: row.id,
      originalTransactionId: row.id,
      rideId: row.rideId,
      paymentReference: row.paymentReference,
      refundReference: row.refundReference,
      description: `Reversal of ${row.transactionReference ?? row.id}: ${options.reason}`.slice(0, 300),
      initiatedByUserId: options.actorId ?? null,
      mirrorLedgerTransactionId: row.ledgerTransactionId,
      ledgerIdempotencyKey: `wallet-reversal-ledger:${row.id}`,
      actorId: options.actorId ?? null,
      correlationId: options.correlationId ?? null,
      metadata: { reason: options.reason.slice(0, 300) },
    });
    await tx.walletTransaction.update({ where: { id: row.id }, data: { status: 'REVERSED' } });
    await enqueueOutboxEvent(tx, {
      eventName: WALLET_EVENT_NAMES.TRANSACTION_REVERSED,
      aggregateType: 'WALLET_TRANSACTION',
      aggregateId: row.id,
      actorId: options.actorId ?? undefined,
      correlationId: options.correlationId ?? undefined,
      payload: {
        walletId: wallet.id,
        walletReference: wallet.walletReference,
        transactionId: row.id,
        transactionReference: row.transactionReference,
        reversalTransactionId: result.transaction.id,
        amount: money(row.grossAmount),
        currency: row.currency,
        reason: options.reason.slice(0, 300),
      },
    });
    return { applied: result.applied, reversalId: result.transaction.id };
  });
};

export const WalletRefundService = { credit, reverse };
