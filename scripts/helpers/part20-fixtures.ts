import './part20-env';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { OperatorRevenue, Prisma } from '@prisma/client';
import { config } from '../../src/config';
import prisma from '../../src/config/db';
import { OperatorRevenueService } from '../../src/modules/operator-finance/revenue.service';
import {
  RUN,
  associate,
  makeDriver,
  makeOperator as makeBaseOperator,
  makeRide,
  runSuite,
  type RideOptions,
  type TestDriver,
  type TestOperator,
} from './part19-fixtures';

/** Shared by the Part 20 suites, on top of the accounts and Rides of the Part 19 fixtures. */

type Mutable<T> = { -readonly [K in keyof T]: T[K] };
export const financeFlags = config.operatorFinance as Mutable<typeof config.operatorFinance>;
export const settlementFlags = config.operatorSettlements as Mutable<
  typeof config.operatorSettlements
>;

/** Changes flags for one test and restores them, whatever happens in it. */
export const withFlags = async <T extends object>(
  flags: T,
  change: Partial<T>,
  body: () => Promise<void>,
): Promise<void> => {
  const before = { ...flags };
  Object.assign(flags, change);
  try {
    await body();
  } finally {
    Object.assign(flags, before);
  }
};

export const REASON = 'Checked against the signed documents';
export const DAY = 86_400_000;

const operatorIds: string[] = [];

export interface Fleet extends TestOperator {
  driver: TestDriver;
  /** What a completed Ride of this Operator needs. */
  ride: Pick<RideOptions, 'driverId' | 'operatorId'>;
}

export const makeOperator = async (label: string): Promise<TestOperator> => {
  const operator = await makeBaseOperator(label);
  operatorIds.push(operator.operatorId);
  return operator;
};

/** An active agreement that already applied when the test's Rides completed: 20 % commission. */
export const seedAgreement = (
  operatorId: string,
  data: Partial<Prisma.OperatorCommercialAgreementUncheckedCreateInput> = {},
) =>
  prisma.operatorCommercialAgreement.create({
    data: {
      agreementKey: crypto.randomUUID(),
      operatorId,
      agreementName: `Agreement ${RUN}`,
      agreementType: 'COMMISSION_BASED',
      revenueModel: 'ELIGIBLE_FARE',
      platformCommissionType: 'PERCENTAGE',
      platformCommissionValue: '20',
      operatorShareType: 'REMAINDER',
      eligibleFareComponents: ['BASE_FARE'],
      effectiveFrom: new Date(Date.now() - 25 * DAY),
      agreementStatus: 'ACTIVE',
      createdBy: 'fixture',
      updatedBy: 'fixture',
      ...data,
    },
  });

export const makeFleet = async (label: string, agreement: object | null = {}): Promise<Fleet> => {
  const operator = await makeOperator(label);
  const driver = await makeDriver(`${label}-driver`, operator.operatorId);
  if (agreement) await seedAgreement(operator.operatorId, agreement);
  return {
    ...operator,
    driver,
    ride: { driverId: driver.driverId, operatorId: operator.operatorId },
  };
};

export const addDriver = async (fleet: Fleet, label: string): Promise<TestDriver> => {
  const driver = await makeDriver(label);
  await associate(driver.driverId, fleet.operatorId);
  return driver;
};

export const revenueOf = (rideId: string): Promise<OperatorRevenue | null> =>
  prisma.operatorRevenue.findUnique({ where: { rideId } });

export const reloadRevenue = (id: string): Promise<OperatorRevenue> =>
  prisma.operatorRevenue.findUniqueOrThrow({ where: { id } });

/** Generates the revenue of a new Ride: confirmed and posted, because its payment succeeded. */
export const confirmedRevenue = async (
  fleet: Fleet,
  options: Partial<RideOptions> = {},
): Promise<OperatorRevenue> => {
  const rideId = await makeRide({ ...fleet.ride, ...options });
  await OperatorRevenueService.generateForRide(rideId);
  const revenue = await revenueOf(rideId);
  assert.ok(revenue, 'the revenue was generated');
  return revenue;
};

/** A Ride that already produced `net` of revenue the Operator can be settled. */
export const availableRevenue = async (
  fleet: Fleet,
  net: number,
  completedAt?: Date,
): Promise<OperatorRevenue> => {
  const revenue = await confirmedRevenue(fleet, { fare: net / 0.8, completedAt });
  assert.equal(await OperatorRevenueService.makeAvailable(revenue.id), true);
  return reloadRevenue(revenue.id);
};

export const seedConfiguration = (
  operatorId: string,
  data: Partial<Prisma.OperatorSettlementConfigurationUncheckedCreateInput> = {},
) =>
  prisma.operatorSettlementConfiguration.create({
    data: {
      operatorId,
      settlementFrequency: 'ON_DEMAND',
      minimumSettlementAmount: '1',
      effectiveFrom: new Date(Date.now() - 25 * DAY),
      createdBy: 'fixture',
      updatedBy: 'fixture',
      ...data,
    },
  });

/** A valid Portuguese IBAN for a made-up account number. */
export const iban = (): string => {
  const account = Array.from({ length: 21 }, () => crypto.randomInt(10)).join('');
  const rest = [...`${account}252900`].reduce(
    (value, digit) => (value * 10 + Number(digit)) % 97,
    0,
  );
  return `PT${String(98 - rest).padStart(2, '0')}${account}`;
};

export const eventsOf = async (aggregateId: string): Promise<string[]> =>
  (
    await prisma.outboxEvent.findMany({ where: { aggregateId }, orderBy: { occurredAt: 'asc' } })
  ).map((row) => row.eventName);

/** Notifications are sent after the commit without being awaited, so a test has to wait for them. */
export const notified = async (userId: string, title: string): Promise<boolean> => {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if ((await prisma.notification.count({ where: { userId, title } })) > 0) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return false;
};

/** `app.ledger_purge` is the switch the append-only triggers honour. */
export const removeFinance = async (): Promise<void> => {
  const where = { operatorId: { in: operatorIds } };
  await prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.ledger_purge', 'on', true)`;
      const sources = [
        ...(await tx.operatorRevenue.findMany({ where, select: { id: true } })),
        ...(await tx.operatorSettlementAdjustment.findMany({ where, select: { id: true } })),
        ...(await tx.operatorSettlement.findMany({ where, select: { id: true } })),
      ].map((row) => row.id);
      const settlement = { settlement: where };
      await tx.operatorSettlementPeriod.deleteMany({ where });
      await tx.operatorSettlementConfiguration.deleteMany({ where });
      await tx.operatorSettlementWebhookEvent.deleteMany({
        where: { OR: [{ settlementId: { in: sources } }, { eventId: { startsWith: RUN } }] },
      });
      await tx.operatorSettlementAttempt.deleteMany({ where: settlement });
      await tx.operatorSettlementHistory.deleteMany({ where: settlement });
      await tx.operatorSettlementAllocation.deleteMany({ where: settlement });
      await tx.operatorPayableTransaction.deleteMany({ where });
      await tx.operatorFinancialHold.deleteMany({ where });
      await tx.operatorChargebackCase.deleteMany({ where });
      await tx.operatorSettlementAdjustment.deleteMany({ where });
      await tx.operatorSettlement.deleteMany({ where });
      await tx.operatorSettlementDestination.deleteMany({ where });
      await tx.operatorRevenue.deleteMany({ where });
      await tx.operatorRevenueIssue.deleteMany({ where });
      await tx.operatorCommercialAgreement.deleteMany({ where });
      await tx.operatorFinanceHistory.deleteMany({ where });
      await tx.operatorFinanceReport.deleteMany({ where });
      await tx.operatorFinanceReconciliationRecord.deleteMany({ where });
      const posted = { sourceId: { in: sources } };
      await tx.ledgerEntry.deleteMany({ where: { ledgerTransaction: posted } });
      await tx.ledgerTransaction.deleteMany({ where: posted });
    },
    { timeout: 60_000 },
  );
};

export const runPart20Suite = (name: string, suite: () => Promise<void>): void =>
  runSuite(name, suite, removeFinance);
