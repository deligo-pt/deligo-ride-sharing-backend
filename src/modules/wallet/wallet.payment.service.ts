import { Prisma } from '@prisma/client';
import prisma from '../../config/db';
import { config } from '../../config';
import { roundMoney } from '../../utils/money';
import type { PaymentActor } from '../payment/payment.interface';
import { PaymentService } from '../payment/payment.service';
import { resolveAuthoritativeRideFare } from '../payment/payment.util';
import { LEDGER_ACCOUNT_CODES, WALLET_CURRENCY } from './wallet.constant';
import { WalletErrors } from './wallet.errors';
import { presentTransaction } from './wallet.presenter';
import { WalletReservationService } from './wallet.reservation.service';
import { WalletService } from './wallet.service';

/**
 * Part 18 §11. Part 16 supplies the final payable amount, Part 17 owns any external payment, and
 * this service owns the wallet side: an atomic debit for a full wallet payment, a reservation for
 * a split payment that is consumed when the external part is captured or released if it fails.
 */

export interface WalletPaymentInput {
  rideId: string;
  /** Omit to pay the whole fare from the wallet. Less than the fare is a split payment. */
  walletAmount?: string;
  paymentMethodId?: string;
}

export interface WalletPaymentResult {
  mode: 'FULL_WALLET' | 'SPLIT';
  rideId: string;
  fareAmount: string;
  walletAmount: string;
  externalAmount: string;
  currency: string;
  walletTransaction: ReturnType<typeof presentTransaction> | null;
  reservationReference: string | null;
  payment: Awaited<ReturnType<typeof PaymentService.createPayment>>['payment'] | null;
  paymentReference: string | null;
  replayed: boolean;
}

const resolveCustomer = async (userId: string): Promise<{ id: string }> => {
  const profile = await prisma.customerProfile.findUnique({ where: { userId }, select: { id: true } });
  if (!profile) throw WalletErrors.accessDenied();
  return profile;
};

const fmt = (value: Prisma.Decimal): string => value.toFixed(2);

/**
 * A card payment (Part 17) and a wallet payment for one ride race on the unique `payments.rideId`.
 * The loser is told the ride already has a payment, not shown a raw constraint error.
 */
const rethrowRideRace = (err: unknown): never => {
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
    throw WalletErrors.paymentAlreadyExists();
  }
  throw err;
};

const pay = async (
  userId: string,
  input: WalletPaymentInput,
  idempotencyKey: string,
  actor?: PaymentActor,
): Promise<WalletPaymentResult> => {
  if (!config.wallet.paymentEnabled) throw WalletErrors.paymentDisabled();
  if (!idempotencyKey) throw WalletErrors.idempotencyKeyRequired();

  const customer = await resolveCustomer(userId);
  const fare = await resolveAuthoritativeRideFare(prisma, input.rideId).catch(() => {
    throw WalletErrors.paymentRideNotFound();
  });
  if (fare.customerId !== customer.id) throw WalletErrors.paymentRideNotFound();
  // Prepaid-only: a booked Ride is paid from its estimate, a completed one from its final fare.
  const awaitingPayment =
    fare.source !== 'FINAL' &&
    (await prisma.ride.count({
      where: { id: input.rideId, status: { in: ['REQUESTED', 'SCHEDULED'] } },
    })) > 0;
  if (fare.source !== 'FINAL' && !awaitingPayment) {
    throw WalletErrors.paymentAmountInvalid('The final fare is not available yet.');
  }
  const ended = await prisma.ride.count({
    where: { id: input.rideId, status: { in: ['CANCELLED', 'NO_DRIVER_FOUND', 'EXPIRED'] } },
  });
  if (ended > 0) throw WalletErrors.paymentAmountInvalid('This ride has ended without a trip.');
  if (fare.currency !== WALLET_CURRENCY) throw WalletErrors.currencyMismatch();
  if (fare.amount.lessThanOrEqualTo(0)) throw WalletErrors.paymentAmountInvalid('The fare must be positive.');

  const walletAmount = input.walletAmount === undefined ? fare.amount : WalletService.parseGross(input.walletAmount);
  if (walletAmount.greaterThan(fare.amount)) {
    throw WalletErrors.paymentAmountInvalid('The wallet amount cannot exceed the fare.');
  }
  const split = walletAmount.lessThan(fare.amount);
  if (split && !config.wallet.splitPaymentEnabled) throw WalletErrors.splitPaymentDisabled();
  const externalAmount = roundMoney(fare.amount.minus(walletAmount));
  const key = `wallet-payment:${customer.id}:${input.rideId}:${idempotencyKey}`;

  const staged = await prisma.$transaction(async (tx) => {
    const wallet = await WalletService.lockCustomerWallet(tx, userId);
    WalletService.assertCurrency(wallet, fare.currency);

    const existingPayment = await tx.payment.findUnique({ where: { rideId: input.rideId } });
    const earlierTx = await tx.walletTransaction.findUnique({ where: { idempotencyKey: key } });
    const earlierReservation = await tx.walletReservation.findUnique({ where: { idempotencyKey: key } });
    if (earlierTx || earlierReservation) {
      const earlierAmount = earlierTx?.grossAmount ?? earlierReservation?.amount;
      if (!earlierAmount || !earlierAmount.equals(walletAmount)) throw WalletErrors.idempotencyConflict();
      return {
        replayed: true as const,
        walletReference: wallet.walletReference,
        transaction: earlierTx,
        reservation: earlierReservation,
        payment: existingPayment,
      };
    }
    if (existingPayment) throw WalletErrors.paymentAlreadyExists();
    const hasWalletClaim = await tx.walletReservation.findFirst({
      where: { sourceType: 'WALLET_PAYMENT', sourceId: input.rideId, status: 'ACTIVE' },
      select: { id: true },
    });
    if (hasWalletClaim) throw WalletErrors.paymentAlreadyExists();

    if (!split) {
      const movement = await WalletService.applyMovement(tx, {
        wallet,
        kind: 'CUSTOMER_DEBIT',
        type: 'RIDE_PAYMENT',
        amount: walletAmount,
        balanceDelta: walletAmount.negated(),
        idempotencyKey: key,
        sourceType: 'WALLET_PAYMENT',
        sourceId: input.rideId,
        rideId: input.rideId,
        description: 'Ride paid with wallet',
        initiatedByUserId: userId,
        counterAccountCode: LEDGER_ACCOUNT_CODES.RIDE_PAYMENT_CLEARING,
        correlationId: actor?.correlationId ?? null,
      });
      const payment = await PaymentService.recordWalletPayment(tx, {
        customerId: customer.id,
        rideId: input.rideId,
        amount: fare.amount,
        currency: fare.currency,
        fareReference: fare.fareReference,
        walletTransactionReference: movement.transaction.transactionReference,
        idempotencyKey: key,
        actorId: userId,
        correlationId: actor?.correlationId ?? null,
      });
      const row = await tx.walletTransaction.update({
        where: { id: movement.transaction.id },
        data: { paymentReference: payment.paymentReference },
      });
      return {
        replayed: false as const,
        walletReference: wallet.walletReference,
        transaction: row,
        reservation: null,
        payment,
      };
    }

    const reserved = await WalletReservationService.reserve(tx, {
      wallet,
      amount: walletAmount,
      sourceType: 'WALLET_PAYMENT',
      sourceId: input.rideId,
      idempotencyKey: key,
      initiatedByUserId: userId,
      rideId: input.rideId,
      correlationId: actor?.correlationId ?? null,
    });
    return {
      replayed: false as const,
      walletReference: wallet.walletReference,
      transaction: null,
      reservation: reserved.reservation,
      payment: null,
    };
  }).catch(rethrowRideRace);

  if (!split) {
    return {
      mode: 'FULL_WALLET',
      rideId: input.rideId,
      fareAmount: fmt(fare.amount),
      walletAmount: fmt(walletAmount),
      externalAmount: '0.00',
      currency: fare.currency,
      walletTransaction: staged.transaction ? presentTransaction(staged.transaction, staged.walletReference) : null,
      reservationReference: null,
      payment: null,
      paymentReference: staged.payment?.paymentReference ?? null,
      replayed: staged.replayed,
    };
  }

  // Split: the external remainder goes through Part 17. A failure there gives the wallet part back.
  const reservation = staged.reservation!;
  let external: Awaited<ReturnType<typeof PaymentService.createPayment>>;
  try {
    external = await PaymentService.createPayment(
      userId,
      { rideId: input.rideId, paymentMethodId: input.paymentMethodId },
      key,
      actor,
      { externalAmount },
    );
  } catch (err) {
    if (!staged.replayed) await releaseReservationFor(reservation.id, 'EXTERNAL_PAYMENT_NOT_STARTED');
    throw err;
  }
  return {
    mode: 'SPLIT',
    rideId: input.rideId,
    fareAmount: fmt(fare.amount),
    walletAmount: fmt(walletAmount),
    externalAmount: fmt(externalAmount),
    currency: fare.currency,
    walletTransaction: null,
    reservationReference: reservation.reservationReference,
    payment: external.payment,
    paymentReference: external.payment.paymentReference,
    replayed: staged.replayed || external.replayed,
  };
};

const releaseReservationFor = async (reservationId: string, reason: string): Promise<void> => {
  const reservation = await prisma.walletReservation.findUnique({ where: { id: reservationId } });
  if (!reservation) return;
  await WalletService.withWallet(reservation.walletId, (tx, wallet) =>
    WalletReservationService.release(tx, wallet, reservationId, { reason }),
  );
};

/** The external part of a split payment was captured: the wallet part is consumed, once. */
const onExternalCaptured = async (rideId: string, paymentReference: string | null): Promise<boolean> => {
  const reservation = await prisma.walletReservation.findFirst({
    where: { sourceType: 'WALLET_PAYMENT', sourceId: rideId, status: 'ACTIVE' },
    orderBy: { createdAt: 'desc' },
  });
  if (!reservation) return false;
  await WalletService.withWallet(reservation.walletId, async (tx, wallet) => {
    const fresh = await tx.walletReservation.findUnique({ where: { id: reservation.id } });
    if (!fresh || fresh.status !== 'ACTIVE') return;
    await WalletReservationService.consume(tx, wallet, reservation.id, {
      idempotencyKey: `wallet-payment-consume:${reservation.id}`,
      rideId,
      paymentReference,
      description: 'Ride paid with wallet and card',
    });
  });
  return true;
};

/** The external part ended without money (cancelled or expired): the wallet part is released. */
const onExternalFailed = async (rideId: string, reason: string): Promise<boolean> => {
  const reservation = await prisma.walletReservation.findFirst({
    where: { sourceType: 'WALLET_PAYMENT', sourceId: rideId, status: 'ACTIVE' },
    orderBy: { createdAt: 'desc' },
  });
  if (!reservation) return false;
  await releaseReservationFor(reservation.id, reason);
  return true;
};

/**
 * §11.1 step 1: the orchestration layer. A completed ride booked with the WALLET method is paid
 * from the wallet when the final fare is known, if the feature is on and nothing pays it yet.
 */
const handleRideFareFinal = async (rideId: string): Promise<void> => {
  if (!config.wallet.paymentEnabled) return;
  const ride = await prisma.ride.findFirst({
    where: { id: rideId, isDeleted: false },
    select: { paymentMethod: true, customerId: true },
  });
  if (!ride || ride.paymentMethod !== 'WALLET') return;
  const customer = await prisma.customerProfile.findUnique({
    where: { id: ride.customerId },
    select: { userId: true },
  });
  if (!customer) return;
  if (await prisma.payment.findUnique({ where: { rideId }, select: { id: true } })) return;
  try {
    await pay(customer.userId, { rideId }, `ride:${rideId}`, {
      userId: null,
      role: 'SYSTEM',
      correlationId: `ride:${rideId}`,
    });
  } catch (err) {
    const code = (err as { code?: string }).code;
    // Not payable from the wallet (balance, status, no final fare yet): the ride stays unpaid for
    // the normal payment flow. Anything else is retried by the event relay.
    if (
      code &&
      ['WALLET_INSUFFICIENT_BALANCE', 'WALLET_NOT_ACTIVE', 'WALLET_PAYMENT_AMOUNT_INVALID', 'WALLET_PAYMENT_ALREADY_EXISTS'].includes(code)
    ) {
      return;
    }
    throw err;
  }
};

export const WalletPaymentService = {
  pay,
  onExternalCaptured,
  onExternalFailed,
  handleRideFareFinal,
};
