import { Prisma } from '@prisma/client';
import prisma from '../../config/db';
import { config } from '../../config';
import { enqueueOutboxEvent } from '../../utils/outbox';
import { roundMoney } from '../../utils/money';
import type { PaymentActor } from '../payment/payment.interface';
import { PaymentService } from '../payment/payment.service';
import { LEDGER_ACCOUNT_CODES, WALLET_CURRENCY, WALLET_EVENT_NAMES } from './wallet.constant';
import { WalletErrors } from './wallet.errors';
import { money, presentTransaction } from './wallet.presenter';
import { WalletService } from './wallet.service';

/**
 * Part 18 §10. Part 18 holds the pending top-up and, once Part 17 reports the payment as captured,
 * credits the wallet. A frontend callback never credits anything.
 */

export interface TopUpInput {
  amount: string;
  currency?: string;
  paymentMethodId?: string;
}

const parseTopUpAmount = (raw: string): Prisma.Decimal => {
  const amount = WalletService.parseGross(raw);
  const min = new Prisma.Decimal(config.wallet.topUpMinAmount);
  const max = new Prisma.Decimal(config.wallet.topUpMaxAmount);
  if (amount.lessThan(min) || amount.greaterThan(max)) {
    throw WalletErrors.topUpAmountOutOfRange(money(min), money(max));
  }
  return amount;
};

const topUpKey = (customerId: string, key: string): string => `topup:${customerId}:${key}`;

/** Creates the pending top-up, then asks Part 17 for the external payment. */
const initiate = async (
  userId: string,
  input: TopUpInput,
  idempotencyKey: string,
  actor?: PaymentActor,
): Promise<{
  transaction: ReturnType<typeof presentTransaction>;
  payment: Awaited<ReturnType<typeof PaymentService.createWalletTopUpPayment>>['payment'];
  replayed: boolean;
}> => {
  if (!config.wallet.topUpEnabled) throw WalletErrors.topUpDisabled();
  if (!idempotencyKey) throw WalletErrors.idempotencyKeyRequired();
  const currency = (input.currency ?? WALLET_CURRENCY).toUpperCase();
  if (currency !== WALLET_CURRENCY) throw WalletErrors.currencyUnsupported(currency);
  const amount = parseTopUpAmount(input.amount);

  const pending = await prisma.$transaction(async (tx) => {
    const wallet = await WalletService.lockCustomerWallet(tx, userId);
    const key = topUpKey(wallet.ownerId, idempotencyKey);
    const earlier = await tx.walletTransaction.findUnique({ where: { idempotencyKey: key } });
    if (earlier) {
      if (earlier.walletId !== wallet.id || earlier.type !== 'TOP_UP' || !earlier.grossAmount.equals(amount)) {
        throw WalletErrors.idempotencyConflict();
      }
      return { row: earlier, walletReference: wallet.walletReference, replayed: true };
    }

    WalletService.assertCurrency(wallet, currency);
    WalletService.assertStatusAllows(wallet, 'CUSTOMER_DEBIT');
    const projected = wallet.balance.plus(wallet.pendingBalance).plus(amount);
    const maxBalance = new Prisma.Decimal(config.wallet.maxBalance);
    if (projected.greaterThan(maxBalance)) throw WalletErrors.maxBalanceExceeded(money(maxBalance));

    const row = await tx.walletTransaction.create({
      data: {
        walletId: wallet.id,
        type: 'TOP_UP',
        status: 'PENDING',
        direction: 'CREDIT',
        amount: new Prisma.Decimal(0),
        grossAmount: amount,
        currency,
        sourceType: 'WALLET_TOP_UP',
        description: 'Wallet top-up',
        idempotencyKey: key,
        initiatedByUserId: userId,
      },
    });
    await tx.wallet.update({
      where: { id: wallet.id },
      data: { pendingBalance: wallet.pendingBalance.plus(amount) },
    });
    return { row, walletReference: wallet.walletReference, replayed: false };
  });

  const reference = pending.row.transactionReference;
  if (!reference) throw WalletErrors.transactionNotFound();

  let payment;
  try {
    payment = await PaymentService.createWalletTopUpPayment(
      userId,
      {
        walletTransactionReference: reference,
        amount,
        currency,
        idempotencyKey,
        paymentMethodId: input.paymentMethodId,
      },
      actor,
    );
  } catch (err) {
    if (!pending.replayed) await failPending(pending.row.id, 'PAYMENT_INITIATION_FAILED', 'The payment could not be started');
    throw err;
  }

  const paymentReference = payment.payment.paymentReference;
  const row = await prisma.walletTransaction.update({
    where: { id: pending.row.id },
    data: { paymentReference, sourceId: payment.payment.id },
  });
  return {
    transaction: presentTransaction(row, pending.walletReference),
    payment: payment.payment,
    replayed: pending.replayed || payment.replayed,
  };
};

/** Fails a pending top-up and gives back its pending amount. Never touches a completed one. */
const failPending = async (
  transactionId: string,
  code: string,
  reason: string,
  status: 'FAILED' | 'CANCELLED' = 'FAILED',
): Promise<boolean> =>
  prisma.$transaction(async (tx) => {
    const row = await tx.walletTransaction.findUnique({ where: { id: transactionId } });
    if (!row || row.type !== 'TOP_UP') return false;
    const wallet = await WalletService.lockWalletById(tx, row.walletId);
    if (!wallet) return false;
    const fresh = await tx.walletTransaction.findUnique({ where: { id: transactionId } });
    if (!fresh || (fresh.status !== 'PENDING' && fresh.status !== 'PROCESSING')) return false;
    await tx.walletTransaction.update({
      where: { id: transactionId },
      data: { status, failureCode: code, failureReason: reason.slice(0, 300) },
    });
    const pending = wallet.pendingBalance.minus(fresh.grossAmount);
    await tx.wallet.update({
      where: { id: wallet.id },
      data: { pendingBalance: pending.isNegative() ? new Prisma.Decimal(0) : pending },
    });
    await enqueueOutboxEvent(tx, {
      eventName: WALLET_EVENT_NAMES.TRANSACTION_FAILED,
      aggregateType: 'WALLET_TRANSACTION',
      aggregateId: fresh.id,
      payload: {
        walletId: wallet.id,
        walletReference: wallet.walletReference,
        customerId: wallet.ownerType === 'CUSTOMER' ? wallet.ownerId : null,
        transactionId: fresh.id,
        transactionReference: fresh.transactionReference,
        type: fresh.type,
        status,
        amount: money(fresh.grossAmount),
        currency: fresh.currency,
        paymentReference: fresh.paymentReference,
        failureCode: code,
      },
    });
    return true;
  });

type Outcome =
  | { result: 'COMPLETED' | 'ALREADY_COMPLETED' | 'FAILED' | 'IGNORED' }
  | { result: 'DEFERRED'; code: string };

/**
 * Credits the wallet for a confirmed top-up payment. The Payment is re-read from the database: the
 * event only says which payment to look at. Replays, duplicates and late confirmations all land
 * on the same completed row.
 */
const confirmFromPayment = async (paymentId: string): Promise<Outcome> => {
  const payment = await prisma.payment.findUnique({ where: { id: paymentId } });
  if (!payment || payment.purpose !== 'WALLET_TOP_UP' || !payment.walletTransactionReference) {
    return { result: 'IGNORED' };
  }
  const reference = payment.walletTransactionReference;

  const row = await prisma.walletTransaction.findUnique({ where: { transactionReference: reference } });
  if (!row || row.type !== 'TOP_UP') return { result: 'IGNORED' };

  if (payment.status !== 'CAPTURED' && payment.status !== 'SUCCEEDED') {
    return { result: 'IGNORED' };
  }

  return prisma.$transaction(async (tx): Promise<Outcome> => {
    const wallet = await WalletService.lockWalletById(tx, row.walletId);
    if (!wallet) return { result: 'IGNORED' };
    const fresh = await tx.walletTransaction.findUniqueOrThrow({ where: { id: row.id } });
    if (fresh.status === 'COMPLETED' || fresh.status === 'REVERSED') return { result: 'ALREADY_COMPLETED' };

    const mismatch =
      !roundMoney(payment.amount).equals(fresh.grossAmount) ||
      payment.currency.toUpperCase() !== fresh.currency ||
      (wallet.ownerType === 'CUSTOMER' && wallet.ownerId !== payment.customerId);
    if (mismatch) {
      await tx.walletTransaction.update({
        where: { id: fresh.id },
        data: {
          status: 'PROCESSING',
          failureCode: 'TOP_UP_PAYMENT_MISMATCH',
          failureReason: 'The confirmed payment does not match the top-up',
        },
      });
      return { result: 'DEFERRED', code: 'TOP_UP_PAYMENT_MISMATCH' };
    }

    if (fresh.status === 'FAILED' || fresh.status === 'CANCELLED') {
      // The customer paid after the wallet gave up: reopen it rather than keep the money uncredited.
      await tx.walletTransaction.update({ where: { id: fresh.id }, data: { status: 'PROCESSING' } });
      await tx.wallet.update({
        where: { id: wallet.id },
        data: { pendingBalance: wallet.pendingBalance.plus(fresh.grossAmount) },
      });
      wallet.pendingBalance = wallet.pendingBalance.plus(fresh.grossAmount);
    }

    try {
      await WalletService.applyMovement(tx, {
        wallet,
        kind: 'SYSTEM_CREDIT',
        type: 'TOP_UP',
        amount: fresh.grossAmount,
        balanceDelta: fresh.grossAmount,
        idempotencyKey: fresh.idempotencyKey ?? `topup:${fresh.id}`,
        existingTransactionId: fresh.id,
        sourceType: 'PAYMENT_CONFIRMATION',
        sourceId: payment.id,
        paymentReference: payment.paymentReference,
        description: 'Wallet top-up',
        counterAccountCode: LEDGER_ACCOUNT_CODES.PAYMENT_GATEWAY_CLEARING,
        ledgerIdempotencyKey: `wallet-topup:${payment.id}`,
      });
    } catch (err) {
      if (err instanceof Error && (err as { code?: string }).code === 'WALLET_NOT_ACTIVE') {
        // Money was collected but the wallet cannot take it now. Keep it pending; recovery retries.
        await tx.walletTransaction.update({
          where: { id: fresh.id },
          data: { status: 'PROCESSING', failureCode: 'WALLET_NOT_ACTIVE', failureReason: `Wallet is ${wallet.status}` },
        });
        return { result: 'DEFERRED', code: 'WALLET_NOT_ACTIVE' };
      }
      throw err;
    }
    return { result: 'COMPLETED' };
  });
};

/** Cancelled and expired payments end the top-up at once; a plain failure may still be retried. */
const failFromPayment = async (paymentId: string, terminal: boolean): Promise<Outcome> => {
  const payment = await prisma.payment.findUnique({ where: { id: paymentId } });
  if (!payment || payment.purpose !== 'WALLET_TOP_UP' || !payment.walletTransactionReference) {
    return { result: 'IGNORED' };
  }
  if (!terminal) return { result: 'IGNORED' };
  if (payment.status === 'CAPTURED' || payment.status === 'SUCCEEDED') return { result: 'IGNORED' };
  const row = await prisma.walletTransaction.findUnique({
    where: { transactionReference: payment.walletTransactionReference },
  });
  if (!row) return { result: 'IGNORED' };
  const done = await failPending(
    row.id,
    `PAYMENT_${payment.status}`,
    `The payment ended as ${payment.status}`,
    payment.status === 'CANCELLED' ? 'CANCELLED' : 'FAILED',
  );
  return { result: done ? 'FAILED' : 'IGNORED' };
};

/**
 * Recovery (§23.2): pending top-ups older than the threshold are completed when their payment
 * was captured, failed when it ended without money, and left alone while it is still in flight.
 */
const recoverStuck = async (batchSize = 100): Promise<{ completed: number; failed: number }> => {
  const cutoff = new Date(Date.now() - config.wallet.pendingTopUpStuckMinutes * 60_000);
  const stuck = await prisma.walletTransaction.findMany({
    where: { type: 'TOP_UP', status: { in: ['PENDING', 'PROCESSING'] }, createdAt: { lte: cutoff } },
    orderBy: { createdAt: 'asc' },
    take: batchSize,
    select: { id: true, transactionReference: true },
  });
  let completed = 0;
  let failed = 0;
  for (const item of stuck) {
    const payment = item.transactionReference
      ? await prisma.payment.findUnique({
          where: { walletTransactionReference: item.transactionReference },
          select: { id: true, status: true },
        })
      : null;
    if (!payment) {
      if (await failPending(item.id, 'PAYMENT_NOT_FOUND', 'No payment was started for this top-up')) failed += 1;
      continue;
    }
    if (payment.status === 'CAPTURED' || payment.status === 'SUCCEEDED') {
      const outcome = await confirmFromPayment(payment.id);
      if (outcome.result === 'COMPLETED') completed += 1;
    } else if (['FAILED', 'CANCELLED', 'EXPIRED'].includes(payment.status)) {
      if (await failPending(item.id, `PAYMENT_${payment.status}`, `The payment ended as ${payment.status}`)) failed += 1;
    }
  }
  return { completed, failed };
};

export const WalletTopUpService = {
  initiate,
  confirmFromPayment,
  failFromPayment,
  failPending,
  recoverStuck,
};
