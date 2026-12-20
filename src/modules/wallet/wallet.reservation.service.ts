import { randomBytes } from 'node:crypto';
import { Prisma, type WalletReservation, type WalletSourceType } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { config } from '../../config';
import {
  LEDGER_ACCOUNT_CODES,
  WALLET_RESERVATION_REFERENCE_PREFIX,
} from './wallet.constant';
import { WalletErrors } from './wallet.errors';
import type { LockedWallet } from './wallet.interface';
import { WalletService } from './wallet.service';

/**
 * Reservations hold funds so that two operations cannot spend the same balance. A reservation is
 * consumed (money leaves, as a RIDE_PAYMENT) or released exactly once.
 */

export interface ReserveInput {
  wallet: LockedWallet;
  amount: Prisma.Decimal;
  sourceType: WalletSourceType;
  sourceId: string;
  idempotencyKey: string;
  ttlMinutes?: number;
  initiatedByUserId?: string | null;
  rideId?: string | null;
  correlationId?: string | null;
}

const newReference = (): string =>
  `${WALLET_RESERVATION_REFERENCE_PREFIX}-${randomBytes(6).toString('hex').toUpperCase()}`;

const sameReservation = (existing: WalletReservation, input: ReserveInput): boolean =>
  existing.walletId === input.wallet.id &&
  existing.sourceType === input.sourceType &&
  existing.sourceId === input.sourceId &&
  existing.amount.equals(input.amount);

/** Reserves funds on a locked wallet. Idempotent: the same key returns the same reservation. */
const reserve = async (
  tx: TransactionClient,
  input: ReserveInput,
): Promise<{ reservation: WalletReservation; applied: boolean }> => {
  const amount = WalletService.parseGross(input.amount);
  const earlier = await tx.walletReservation.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
  if (earlier) {
    if (!sameReservation(earlier, { ...input, amount })) throw WalletErrors.idempotencyConflict();
    return { reservation: earlier, applied: false };
  }

  const ttl = input.ttlMinutes ?? config.wallet.reservationTtlMinutes;
  const reservation = await tx.walletReservation.create({
    data: {
      reservationReference: newReference(),
      walletId: input.wallet.id,
      amount,
      currency: input.wallet.currency,
      sourceType: input.sourceType,
      sourceId: input.sourceId,
      status: 'ACTIVE',
      idempotencyKey: input.idempotencyKey,
      expiresAt: new Date(Date.now() + ttl * 60_000),
    },
  });

  // Recorded as a wallet transaction with no balance movement: it only raises the reserved amount.
  await WalletService.applyMovement(tx, {
    wallet: input.wallet,
    kind: 'CUSTOMER_DEBIT',
    type: 'RESERVATION',
    amount,
    balanceDelta: new Prisma.Decimal(0),
    reservedDelta: amount,
    idempotencyKey: `reservation:${input.idempotencyKey}`,
    sourceType: 'WALLET_RESERVATION',
    sourceId: reservation.id,
    description: `Reservation ${reservation.reservationReference}`,
    reservationId: reservation.id,
    rideId: input.rideId ?? null,
    initiatedByUserId: input.initiatedByUserId ?? null,
    correlationId: input.correlationId ?? null,
  });
  return { reservation, applied: true };
};

const loadActive = async (tx: TransactionClient, reservationId: string): Promise<WalletReservation> => {
  const reservation = await tx.walletReservation.findUnique({ where: { id: reservationId } });
  if (!reservation) throw WalletErrors.reservationNotFound();
  return reservation;
};

/**
 * Turns the reservation into a debit: the reserved funds leave the wallet as a RIDE_PAYMENT.
 * Consuming twice returns the first payment.
 */
const consume = async (
  tx: TransactionClient,
  wallet: LockedWallet,
  reservationId: string,
  options: {
    idempotencyKey: string;
    rideId?: string | null;
    paymentReference?: string | null;
    description?: string | null;
    initiatedByUserId?: string | null;
    correlationId?: string | null;
  },
): Promise<{ reservation: WalletReservation; transactionId: string; applied: boolean }> => {
  const reservation = await loadActive(tx, reservationId);
  if (reservation.walletId !== wallet.id) throw WalletErrors.reservationNotFound();
  if (reservation.status === 'CONSUMED') {
    const payment = await tx.walletTransaction.findFirst({
      where: { reservationId, type: 'RIDE_PAYMENT', status: { in: ['COMPLETED', 'REVERSED'] } },
      select: { id: true },
    });
    if (payment) return { reservation, transactionId: payment.id, applied: false };
  }
  if (reservation.status !== 'ACTIVE') throw WalletErrors.reservationNotActive(reservation.status);

  const movement = await WalletService.applyMovement(tx, {
    wallet,
    kind: 'CUSTOMER_DEBIT',
    type: 'RIDE_PAYMENT',
    amount: reservation.amount,
    balanceDelta: reservation.amount.negated(),
    reservedDelta: reservation.amount.negated(),
    idempotencyKey: options.idempotencyKey,
    sourceType: 'WALLET_PAYMENT',
    sourceId: reservation.sourceId,
    description: options.description ?? `Wallet payment ${reservation.reservationReference}`,
    reservationId: reservation.id,
    rideId: options.rideId ?? null,
    paymentReference: options.paymentReference ?? null,
    initiatedByUserId: options.initiatedByUserId ?? null,
    counterAccountCode: LEDGER_ACCOUNT_CODES.RIDE_PAYMENT_CLEARING,
    correlationId: options.correlationId ?? null,
  });
  const updated = await tx.walletReservation.update({
    where: { id: reservation.id },
    data: { status: 'CONSUMED', consumedAt: new Date() },
  });
  return { reservation: updated, transactionId: movement.transaction.id, applied: movement.applied };
};

/** Gives the held funds back. Releasing twice is a no-op; releasing a consumed reservation is refused. */
const release = async (
  tx: TransactionClient,
  wallet: LockedWallet,
  reservationId: string,
  options: {
    reason: string;
    expired?: boolean;
    idempotencyKey?: string;
    initiatedByUserId?: string | null;
    correlationId?: string | null;
  },
): Promise<{ reservation: WalletReservation; applied: boolean }> => {
  const reservation = await loadActive(tx, reservationId);
  if (reservation.walletId !== wallet.id) throw WalletErrors.reservationNotFound();
  if (reservation.status === 'RELEASED' || reservation.status === 'EXPIRED') {
    return { reservation, applied: false };
  }
  if (reservation.status !== 'ACTIVE') throw WalletErrors.reservationNotActive(reservation.status);

  await WalletService.applyMovement(tx, {
    wallet,
    kind: 'RELEASE',
    type: 'RELEASE',
    amount: reservation.amount,
    balanceDelta: new Prisma.Decimal(0),
    reservedDelta: reservation.amount.negated(),
    idempotencyKey: options.idempotencyKey ?? `release:${reservation.id}`,
    sourceType: 'WALLET_RELEASE',
    sourceId: reservation.id,
    description: `Release ${reservation.reservationReference}: ${options.reason}`,
    reservationId: reservation.id,
    initiatedByUserId: options.initiatedByUserId ?? null,
    correlationId: options.correlationId ?? null,
  });
  const updated = await tx.walletReservation.update({
    where: { id: reservation.id },
    data: {
      status: options.expired ? 'EXPIRED' : 'RELEASED',
      releasedAt: new Date(),
      releaseReason: options.reason.slice(0, 200),
    },
  });
  return { reservation: updated, applied: true };
};

/**
 * Releases every ACTIVE reservation past its expiry. Safe to run on several workers and to repeat:
 * each reservation is re-read under its wallet lock, and a released one is skipped.
 */
const expireDue = async (batchSize = 100): Promise<number> => {
  const due = await prisma.walletReservation.findMany({
    where: { status: 'ACTIVE', expiresAt: { lte: new Date() } },
    orderBy: { expiresAt: 'asc' },
    take: batchSize,
    select: { id: true, walletId: true },
  });
  let expired = 0;
  for (const item of due) {
    try {
      await prisma.$transaction(async (tx) => {
        const wallet = await WalletService.lockWalletById(tx, item.walletId);
        if (!wallet) return;
        const fresh = await tx.walletReservation.findUnique({ where: { id: item.id } });
        if (!fresh || fresh.status !== 'ACTIVE' || fresh.expiresAt.getTime() > Date.now()) return;
        const result = await release(tx, wallet, item.id, { reason: 'RESERVATION_EXPIRED', expired: true });
        if (result.applied) expired += 1;
      });
    } catch (err) {
      console.warn('[wallet] reservation expiry failed', item.id, err instanceof Error ? err.message : err);
    }
  }
  return expired;
};

export const WalletReservationService = { reserve, consume, release, expireDue };
