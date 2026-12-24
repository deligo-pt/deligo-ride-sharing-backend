import './part21-env';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { Prisma, RideStatus } from '@prisma/client';
import { config } from '../../src/config';
import prisma from '../../src/config/db';
import { CANCELLATION_EVENTS } from '../../src/modules/cancellation-refund/cancellation-refund.constant';
import { relayOutboxEvents } from '../../src/modules/events/outbox.relay';
import { registerDomainEventSubscribers } from '../../src/modules/events/subscribers';
import { mockPaymentGateway } from '../../src/modules/payment/gateway/mock-payment.gateway';
import { WalletIntegrationService } from '../../src/modules/wallet/wallet.integration.service';
import { WalletService } from '../../src/modules/wallet/wallet.service';
import {
  RUN,
  call,
  expectStatus,
  key,
  makeAdmin,
  makeCustomer,
  makeDriver,
  makeSuperAdmin,
  runSuite,
  type Account,
  type ApiResult,
  type TestDriver,
} from './part19-fixtures';
import { DAY, makeFleet, removeFinance, withFlags, type Fleet } from './part20-fixtures';
import { purgeCancellations } from './purge-cancellations';
import { purgeWalletData } from './purge-wallet-ledger';

/** Shared by the Part 21 suites: paid bookings in any stage, policies and administrators. */

type Mutable<T> = { -readonly [K in keyof T]: T[K] };
export const refundFlags = config.cancellationRefund as Mutable<typeof config.cancellationRefund>;
export const withRefundFlags = (
  change: Partial<typeof refundFlags>,
  body: () => Promise<void>,
): Promise<void> => withFlags(refundFlags, change, body);

export const REASON = 'Checked with both parties by support';
export const gateway = mockPaymentGateway;

export interface Rider extends Account {
  customerId: string;
}

const riderUserIds: string[] = [];
const customerIds: string[] = [];
const policyIds: string[] = [];

export const makeRider = async (label = 'rider'): Promise<Rider> => {
  const account = await makeCustomer(label);
  const profile = await prisma.customerProfile.create({
    data: { userId: account.user.id, accountStatus: 'ACTIVE' },
  });
  await prisma.wallet.create({ data: { userId: account.user.id } });
  riderUserIds.push(account.user.id);
  customerIds.push(profile.id);
  return { ...account, customerId: profile.id };
};

export const fundWallet = (userId: string, amount: string): Promise<unknown> =>
  prisma.$transaction((tx) =>
    WalletService.postEntry(tx, {
      userId,
      amount,
      type: 'ADJUSTMENT',
      idempotencyKey: `fund:${crypto.randomUUID()}`,
      description: 'Test funding',
    }),
  );
export const walletBalance = async (userId: string): Promise<string> =>
  (await prisma.wallet.findUnique({ where: { userId } }))?.balance.toFixed(2) ?? '0.00';

export type PaidBy = 'CARD' | 'AUTHORIZED' | 'WALLET' | 'SPLIT' | null;

/** A real payment through the API. SPLIT pays 5.00 from the wallet and the rest by card. */
const pay = async (rider: Rider, rideId: string, fare: number, by: PaidBy): Promise<void> => {
  if (by === null) return;
  if (by === 'CARD' || by === 'AUTHORIZED') {
    const paymentType = by === 'CARD' ? 'IMMEDIATE' : 'AUTHORIZATION';
    const body = { rideId, method: 'CARD', paymentType };
    return expectStatus(await call('POST', '/payments', rider.token, body, key()), 201);
  }
  const walletAmount = by === 'WALLET' ? fare.toFixed(2) : '5.00';
  await fundWallet(rider.user.id, walletAmount);
  const body = by === 'WALLET' ? { rideId } : { rideId, walletAmount };
  expectStatus(await call('POST', '/wallet/payments', rider.token, body, key()), 201);
  if (by !== 'SPLIT') return;
  const payment = await prisma.payment.findUniqueOrThrow({ where: { rideId } });
  await WalletIntegrationService.onPaymentConfirmed({
    paymentId: payment.id,
    rideId,
    provider: payment.provider,
  });
};

const DRIVER_STATUSES: RideStatus[] = [
  'DRIVER_ASSIGNED',
  'DRIVER_ARRIVING',
  'DRIVER_ARRIVED',
  'IN_PROGRESS',
  'COMPLETED',
];

export interface Booking {
  rideId: string;
  rider: Rider;
  /** Set once a Driver has the Ride. */
  driver: TestDriver | null;
}

export interface BookingOptions {
  status?: RideStatus;
  fare?: number;
  by?: PaidBy;
  fleet?: Fleet;
  rider?: Rider;
  data?: Partial<Prisma.RideUncheckedCreateInput>;
}

/** A paid booking moved to `status`. With a Driver it also has the active assignment. */
export const book = async (options: BookingOptions = {}): Promise<Booking> => {
  const { status = 'REQUESTED', fare = 20, by = 'CARD', data } = options;
  const rider = options.rider ?? (await makeRider());
  const ride = await prisma.ride.create({
    data: {
      rideReference: `RIDE-P21-${RUN}-${crypto.randomBytes(4).toString('hex')}`.toUpperCase(),
      customerId: rider.customerId,
      rideType: 'STANDARD',
      pickupAddress: 'Aeroporto de Lisboa',
      pickupLatitude: 38.7742,
      pickupLongitude: -9.1342,
      dropoffAddress: 'Gare do Oriente',
      dropoffLatitude: 38.7678,
      dropoffLongitude: -9.099,
      estimatedFare: fare,
      estimatedDistance: 8,
      paymentMethod: 'CARD',
      status: 'REQUESTED',
    },
  });
  await pay(rider, ride.id, fare, by);

  const withDriver = DRIVER_STATUSES.includes(status);
  const operatorId = options.fleet?.operatorId ?? null;
  const driver = withDriver ? await makeDriver('p21-driver', operatorId ?? undefined) : null;
  const now = Date.now();
  const at = (minutes: number, statuses: RideStatus[]): Date | undefined =>
    statuses.includes(status) ? new Date(now - minutes * 60_000) : undefined;
  if (driver) {
    // The fixture Driver has no documents: its first account event would take the Ride away.
    await prisma.outboxEvent.deleteMany({
      where: { aggregateType: 'DRIVER', aggregateId: driver.driverId },
    });
    await prisma.rideAssignment.create({
      data: { rideId: ride.id, driverProfileId: driver.driverId, operatorId, status: 'ACTIVE' },
    });
  }
  await prisma.ride.update({
    where: { id: ride.id },
    data: {
      status,
      driverProfileId: driver?.driverId,
      operatorId,
      assignedAt: at(30, DRIVER_STATUSES),
      arrivedAt: at(20, ['DRIVER_ARRIVED', 'IN_PROGRESS', 'COMPLETED']),
      startedAt: at(15, ['IN_PROGRESS', 'COMPLETED']),
      completedAt: at(1, ['COMPLETED']),
      ...data,
    },
  });
  return { rideId: ride.id, rider, driver };
};

/** Where Part 15 last saw the Driver. The default is the pickup point. */
export const locateDriver = (driverId: string, latitude = 38.7742): Promise<unknown> => {
  const position = {
    latitude,
    longitude: -9.1342,
    accuracy: 8,
    freshness: 'FRESH' as const,
    receivedAt: new Date(),
  };
  return prisma.driverLocationState.upsert({
    where: { driverProfileId: driverId },
    create: { driverProfileId: driverId, ...position },
    update: position,
  });
};

/** The real arrival, verified by Part 15, moved back in time by `minutesAgo`. */
export const arrive = async (
  booking: Booking,
  minutesAgo: number,
  tracked = true,
): Promise<void> => {
  const { driverId, token } = booking.driver!;
  if (tracked) await locateDriver(driverId);
  // The point the app sends is a claim: only what Part 15 tracked is evidence.
  const claimed = { lat: 38.7742, lng: -9.1342 };
  expectStatus(await call('POST', `/driver/rides/${booking.rideId}/arrived`, token, claimed), 200);
  await prisma.ride.update({
    where: { id: booking.rideId },
    data: { arrivedAt: new Date(Date.now() - minutesAgo * 60_000) },
  });
};

export const cancelAs = (
  account: Account,
  rideId: string,
  body: object = { reasonCode: 'CHANGE_OF_PLANS' },
): Promise<ApiResult> => {
  const path: Partial<Record<string, string>> = {
    CUSTOMER: `/rides/${rideId}/cancel`,
    DRIVER: `/driver/rides/${rideId}/cancel`,
  };
  return call(
    'POST',
    path[account.user.role] ?? `/admin/rides/${rideId}/cancel`,
    account.token,
    body,
  );
};

export const cancellationOf = (rideId: string) =>
  prisma.rideCancellation.findFirstOrThrow({
    where: { rideId, status: { not: 'REJECTED' } },
    include: { fee: true, history: true, adjustments: true },
  });
export const refundsOf = (rideId: string) =>
  prisma.refund.findMany({
    where: { rideId },
    orderBy: { createdAt: 'asc' },
    include: { attempts: true, history: { orderBy: { createdAt: 'asc' } } },
  });
/** `STATUS amount METHOD` per refund. */
export const refundLines = async (rideId: string): Promise<string[]> =>
  (await refundsOf(rideId))
    .map(
      (refund) => `${refund.refundStatus} ${refund.refundAmount.toFixed(2)} ${refund.refundMethod}`,
    )
    .sort();
export const paymentStatus = async (rideId: string): Promise<string | null> =>
  (await prisma.payment.findUnique({ where: { rideId } }))?.status ?? null;
export const providerRefunds = (): number => gateway.getCalls('refundPayment').length;

export const errorCode =
  (code: string) =>
  (err: unknown): boolean =>
    (err as { code?: string }).code === code;

/** Delivers everything the outbox holds, including what the consumers publish. */
export const deliverEvents = async (): Promise<void> => {
  registerDomainEventSubscribers();
  for (let round = 0; round < 4; round += 1) await relayOutboxEvents(1_000);
};

export const recordedEvents = (rideId: string): Promise<number> =>
  prisma.outboxEvent.count({
    where: {
      eventName: CANCELLATION_EVENTS.RECORDED,
      payload: { path: ['rideId'], equals: rideId },
    },
  });

// ------------------------------------------------------------------------------ administrators

const CODES = [
  'admin:cancellation:view',
  'admin:cancellation:review',
  'admin:cancellation-fee:adjust',
  'admin:no-show:review',
  'admin:refund:view',
  'admin:refund:initiate',
  'admin:refund:approve',
  'admin:refund:reject',
  'admin:refund-dispute:resolve',
  'admin:financial-adjustment:create',
  'admin:approval:view',
  'admin:ride:view',
  'admin:ride:cancel',
  'admin:ride:terminate',
  'admin:ride:terminate-approve',
];
export interface Staff {
  maker: Account;
  checker: Account;
  powerless: Account;
  superAdmin: Account;
}
export const makeStaff = async (): Promise<Staff> => ({
  maker: await makeAdmin('p21-maker', CODES),
  checker: await makeAdmin('p21-checker', CODES),
  powerless: await makeAdmin('p21-powerless', []),
  superAdmin: await makeSuperAdmin('p21-super'),
});

/** Approves a refund through the Part 21 route. The payload hash comes from its approval request. */
export const decideRefund = async (
  refundId: string,
  account: Account,
  decision: 'approve' | 'reject' = 'approve',
): Promise<ApiResult> => {
  const refund = await prisma.refund.findUniqueOrThrow({ where: { id: refundId } });
  const request = await prisma.makerCheckerRequest.findUnique({
    where: { id: refund.approvalRequestId ?? '' },
  });
  const body =
    decision === 'approve' ? { expectedPayloadHash: request?.payloadHash } : { note: REASON };
  return call('POST', `/admin/refunds/${refundId}/${decision}`, account.token, body);
};

// ------------------------------------------------------------------------------------- policies

export const policyBody = (overrides: object = {}): object => ({
  name: `Policy ${RUN}`,
  applicableActor: 'CUSTOMER',
  effectiveFrom: new Date(Date.now() - DAY).toISOString(),
  reason: REASON,
  ...overrides,
});

export const createPolicy = async (superAdmin: Account, overrides: object): Promise<string> => {
  const body = policyBody(overrides);
  const created = await call('POST', '/admin/cancellation-policies', superAdmin.token, body);
  expectStatus(created, 201);
  const { id } = created.body.data.policy;
  policyIds.push(id);
  return id;
};

export const changePolicy = (
  superAdmin: Account,
  policyId: string,
  action: 'activate' | 'deactivate',
): Promise<ApiResult> =>
  call('POST', `/admin/cancellation-policies/${policyId}/${action}`, superAdmin.token, {
    reason: REASON,
  });

/** An approved policy that is in force only while `body` runs. */
export const withPolicy = async (
  superAdmin: Account,
  overrides: object,
  body: (policyId: string) => Promise<void>,
): Promise<void> => {
  const id = await createPolicy(superAdmin, overrides);
  expectStatus(await changePolicy(superAdmin, id, 'activate'), 200);
  try {
    await body(id);
  } finally {
    await prisma.cancellationPolicy.updateMany({ where: { id }, data: { isActive: false } });
  }
};

export const fixedFee = (feeAmount: string, extra: object = {}): object => ({
  feeCalculationType: 'FIXED_AMOUNT',
  feeAmount,
  ...extra,
});

// -------------------------------------------------------------------------------------- cleanup

export const removeCancellations = async (): Promise<void> => {
  const ride = { customerId: { in: customerIds } };
  const rideIds = (await prisma.ride.findMany({ where: ride, select: { id: true } })).map(
    (row) => row.id,
  );
  await purgeCancellations(prisma, rideIds);
  const where = { rideId: { in: rideIds } };
  await prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.ledger_purge', 'on', true)`;
      await tx.cancellationPolicy.deleteMany({
        where: { OR: [{ id: { in: policyIds } }, { name: { contains: RUN } }] },
      });
      const earnings = await tx.driverEarning.findMany({ where, select: { id: true } });
      const posted = { sourceId: { in: earnings.map((earning) => earning.id) } };
      await tx.driverEarningAdjustment.deleteMany({ where: { earning: where } });
      await tx.driverEarningHistory.deleteMany({ where: { earning: where } });
      await tx.driverEarning.deleteMany({ where });
      await tx.ledgerEntry.deleteMany({ where: { ledgerTransaction: posted } });
      await tx.ledgerTransaction.deleteMany({ where: posted });
    },
    { timeout: 60_000 },
  );
  await prisma.fareAdjustment.deleteMany({ where: { ride } });
  await prisma.paymentRefund.deleteMany({ where: { payment: { ride } } });
  await removeFinance();
  await prisma.payment.deleteMany({ where: { ride } });
  await purgeWalletData(prisma, riderUserIds);
  await prisma.rideFare.deleteMany({ where: { ride } });
  await prisma.ride.deleteMany({ where: ride });
  await prisma.customerProfile.deleteMany({ where: { id: { in: customerIds } } });
};

export const runPart21Suite = (name: string, suite: () => Promise<void>): void =>
  runSuite(name, suite, removeCancellations);

export { assert, call, expectStatus, key, makeFleet, prisma };
