/**
 * Referral qualification and reward payout (Step 3): the first-ride trigger, the idempotent payout
 * through the ledger, the off switch, the cap, the sweep, and the real ride-completion path.
 *
 * Needs a LOCAL database (name starting with "throwaway") and Redis, NODE_ENV=development and
 * `pnpm run seed:dev` (ride completion needs the pricing rows). Run with
 * `pnpm run test:referral-reward`. It removes everything it creates and puts the program config back.
 */
import './helpers/isolated-redis-db';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { Prisma, type ReferralStatus, type UserRole, type UserStatus } from '@prisma/client';
import prisma from '../src/config/db';
import { redis } from '../src/utils/redis';
import { ReferralService } from '../src/modules/referral/referral.service';
import { WalletService } from '../src/modules/wallet/wallet.service';
import { RideService } from '../src/modules/ride/ride.service';
import { purgeWalletData } from './helpers/purge-wallet-ledger';
import { recordPayment } from './helpers/prepay';

const RUN = crypto.randomBytes(3).toString('hex').toUpperCase();
const EMAIL_PREFIX = `rw.${RUN.toLowerCase()}.`;
const DAY_MS = 24 * 60 * 60 * 1000;

const createdUserIds = new Set<string>();
let counter = 0;
const newEmail = (tag: string): string => `${EMAIL_PREFIX}${tag}.${++counter}@deligo.test`;
const uniqueCode = (): string => `RW${RUN.slice(0, 3)}${(++counter).toString(36).toUpperCase()}`;
const D = (value: string | number): Prisma.Decimal => new Prisma.Decimal(value);

// ---------------------------------------------------------------------------- fixtures

interface TestUser {
  id: string;
}

const mkUser = async (
  role: UserRole = 'CUSTOMER',
  status: UserStatus = 'ACTIVE',
): Promise<TestUser> => {
  const user = await prisma.user.create({
    data: {
      email: newEmail(role.toLowerCase().replace(/_/g, '-')),
      role,
      status,
      isEmailVerified: true,
      referralCode: uniqueCode(),
    },
  });
  createdUserIds.add(user.id);
  return { id: user.id };
};

const mkCustomer = async (): Promise<TestUser & { profileId: string }> => {
  const user = await mkUser('CUSTOMER');
  const profile = await prisma.customerProfile.create({ data: { userId: user.id } });
  return { ...user, profileId: profile.id };
};

const mkDriver = async (): Promise<TestUser & { profileId: string }> => {
  const user = await mkUser('DRIVER');
  const profile = await prisma.driverProfile.create({
    data: { userId: user.id, kycStatus: 'APPROVED', isAvailable: false },
  });
  return { ...user, profileId: profile.id };
};

const mkRide = async (
  customer: { profileId: string },
  driver: { profileId: string },
  // A customer and a driver can each have only one open ride (a unique index), so the rides the
  // qualification tests only point at are already finished. Completion tests use IN_PROGRESS.
  status: 'COMPLETED' | 'IN_PROGRESS' = 'COMPLETED',
): Promise<string> => {
  const ride = await prisma.ride.create({
    data: {
      rideReference: `RIDE-TEST-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
      customerId: customer.profileId,
      driverProfileId: driver.profileId,
      status,
      pickupAddress: 'A',
      pickupLatitude: 38.7742,
      pickupLongitude: -9.1342,
      dropoffAddress: 'B',
      dropoffLatitude: 38.7678,
      dropoffLongitude: -9.099,
      estimatedFare: 10,
      startedAt: new Date(),
    },
  });
  await recordPayment(ride.id);
  return ride.id;
};

const mkReferral = async (
  referrerId: string,
  refereeId: string,
  options: { role?: UserRole; status?: ReferralStatus; expiresAt?: Date } = {},
) =>
  prisma.referral.create({
    data: {
      referrerId,
      refereeId,
      codeUsed: 'RWTESTCODE',
      refereeRole: options.role ?? 'CUSTOMER',
      status: options.status ?? 'PENDING',
      expiresAt: options.expiresAt ?? new Date(Date.now() + 30 * DAY_MS),
    },
  });

/** A referral already QUALIFIED with the given reward amounts, for the payout tests. */
const mkQualified = async (
  referrerId: string,
  refereeId: string,
  referrerAmount = '5.00',
  refereeAmount = '0.00',
) =>
  prisma.referral.create({
    data: {
      referrerId,
      refereeId,
      codeUsed: 'RWTESTCODE',
      refereeRole: 'CUSTOMER',
      status: 'QUALIFIED',
      expiresAt: new Date(Date.now() + 30 * DAY_MS),
      qualifiedAt: new Date(),
      referrerRewardAmount: referrerAmount,
      refereeRewardAmount: refereeAmount,
      rewardCurrency: 'EUR',
    },
  });

/** A referrer with `n` fresh customer referees, all QUALIFIED. */
const mkQualifiedFamily = async (n: number, referrerAmount = '5.00', refereeAmount = '0.00') => {
  const referrer = await mkUser();
  const referrals = [];
  for (let i = 0; i < n; i += 1) {
    const referee = await mkUser();
    referrals.push(await mkQualified(referrer.id, referee.id, referrerAmount, refereeAmount));
  }
  return { referrer, referrals };
};

const PAYING = {
  isEnabled: true,
  referrerRewardAmount: '5.00',
  refereeRewardAmount: '0.00',
  minQualifyingFare: '0.00',
  qualificationWindowDays: 30,
  maxRewardsPerReferrer: 20,
  rewardCapWindowDays: 30,
};

/** Runs `body` with the program config changed, and puts the original row back afterwards. */
const withConfig = async (
  data: Record<string, unknown>,
  body: () => Promise<void>,
): Promise<void> => {
  const original = await prisma.referralProgramConfig.findUniqueOrThrow({
    where: { id: 'default' },
  });
  await prisma.referralProgramConfig.update({ where: { id: 'default' }, data });
  try {
    await body();
  } finally {
    const { id, updatedAt, ...restore } = original;
    void id;
    void updatedAt;
    await prisma.referralProgramConfig.upsert({
      where: { id: 'default' },
      update: restore,
      create: { id: 'default', ...restore },
    });
  }
};

const paying = (overrides: Record<string, unknown>, body: () => Promise<void>): Promise<void> =>
  withConfig({ ...PAYING, ...overrides }, body);

const qualifyRide = (input: {
  rideId: string;
  customerUserId: string;
  driverUserId: string;
  finalFare: string | null;
  now?: Date;
}): Promise<string[]> =>
  prisma.$transaction((tx) =>
    ReferralService.qualifyOnRideCompleted(tx, {
      ...input,
      finalFare: input.finalFare === null ? null : D(input.finalFare),
    }),
  );

const statusOf = async (id: string): Promise<ReferralStatus> =>
  (await prisma.referral.findUniqueOrThrow({ where: { id } })).status;

const balanceOf = async (userId: string): Promise<string> => {
  const wallet = await prisma.wallet.findUnique({ where: { userId } });
  return wallet ? wallet.balance.toFixed(2) : 'no wallet';
};

const entriesOf = (referralId: string) =>
  prisma.walletTransaction.findMany({ where: { referralId }, orderBy: { createdAt: 'asc' } });

const errorText = (err: unknown): string => {
  const base = err instanceof Error ? err.message : String(err);
  const meta = (err as { meta?: unknown; cause?: unknown }) ?? {};
  return `${base} ${JSON.stringify(meta.meta ?? {})} ${String((meta.cause as Error | undefined)?.message ?? '')}`;
};
const rejects = async (
  fn: () => Promise<unknown>,
  pattern: RegExp,
  label: string,
): Promise<void> => {
  try {
    await fn();
  } catch (err) {
    assert.match(errorText(err), pattern, `${label}: wrong error: ${errorText(err).slice(0, 300)}`);
    return;
  }
  assert.fail(`${label}: expected a failure, but it succeeded`);
};
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Replaces `WalletService.postEntry` for one body; the original is always put back. */
const withPostEntry = async (
  replacement: typeof WalletService.postEntry,
  body: () => Promise<void>,
): Promise<void> => {
  const original = WalletService.postEntry;
  WalletService.postEntry = replacement;
  try {
    await body();
  } finally {
    WalletService.postEntry = original;
  }
};

// ---------------------------------------------------------------------------- runner

const failures: string[] = [];
let passed = 0;
const test = async (name: string, fn: () => Promise<void>): Promise<void> => {
  try {
    await fn();
    passed += 1;
    process.stdout.write(`✅ ${name}\n`);
  } catch (err) {
    failures.push(name);
    process.stdout.write(`❌ ${name}\n   ${errorText(err).slice(0, 600)}\n`);
  }
};

// ============================================================================ qualification

async function qualificationTests(): Promise<void> {
  process.stdout.write('\n— Qualification (stage 1)\n');

  await test('program off: no referral qualifies, whatever the ride', async () => {
    const customer = await mkCustomer();
    const driver = await mkDriver();
    const referrer = await mkUser();
    const referral = await mkReferral(referrer.id, customer.id);
    const rideId = await mkRide(customer, driver);
    await withConfig({ ...PAYING, isEnabled: false }, async () => {
      const ids = await qualifyRide({
        rideId,
        customerUserId: customer.id,
        driverUserId: driver.id,
        finalFare: '20.00',
      });
      assert.deepEqual(ids, []);
    });
    assert.equal(await statusOf(referral.id), 'PENDING');
  });

  await test('program on but paying 0.00 to both sides: nothing qualifies', async () => {
    const customer = await mkCustomer();
    const driver = await mkDriver();
    const referral = await mkReferral((await mkUser()).id, customer.id);
    const rideId = await mkRide(customer, driver);
    await paying({ referrerRewardAmount: '0.00', refereeRewardAmount: '0.00' }, async () => {
      assert.deepEqual(
        await qualifyRide({
          rideId,
          customerUserId: customer.id,
          driverUserId: driver.id,
          finalFare: '20.00',
        }),
        [],
      );
    });
    assert.equal(await statusOf(referral.id), 'PENDING');
  });

  await test("a customer referee's first ride qualifies: the facts are recorded, no money moves", async () => {
    const customer = await mkCustomer();
    const driver = await mkDriver();
    const referrer = await mkUser();
    const referral = await mkReferral(referrer.id, customer.id);
    const rideId = await mkRide(customer, driver);
    await paying({ refereeRewardAmount: '2.50' }, async () => {
      const ids = await qualifyRide({
        rideId,
        customerUserId: customer.id,
        driverUserId: driver.id,
        finalFare: '12.30',
      });
      assert.deepEqual(ids, [referral.id]);
    });
    const row = await prisma.referral.findUniqueOrThrow({ where: { id: referral.id } });
    assert.equal(row.status, 'QUALIFIED');
    assert.equal(row.qualifyingRideId, rideId);
    assert.ok(row.qualifiedAt);
    assert.equal(row.referrerRewardAmount?.toFixed(2), '5.00');
    assert.equal(row.refereeRewardAmount?.toFixed(2), '2.50');
    assert.equal(row.rewardCurrency, 'EUR');
    assert.equal((await entriesOf(referral.id)).length, 0, 'qualifying must not pay');
    assert.equal(await balanceOf(referrer.id), 'no wallet');
  });

  await test("a driver referee's first ride qualifies on the driver side", async () => {
    const customer = await mkCustomer();
    const driver = await mkDriver();
    const referral = await mkReferral((await mkUser()).id, driver.id, { role: 'DRIVER' });
    const rideId = await mkRide(customer, driver);
    await paying({}, async () => {
      assert.deepEqual(
        await qualifyRide({
          rideId,
          customerUserId: customer.id,
          driverUserId: driver.id,
          finalFare: '8.00',
        }),
        [referral.id],
      );
    });
  });

  await test('the side must match the referee role: a customer-role referral is not qualified by driving', async () => {
    const customer = await mkCustomer();
    const driver = await mkDriver();
    // A DRIVER-role referral on the rider, and a CUSTOMER-role referral on the driver: both wrong.
    const wrongOnRider = await mkReferral((await mkUser()).id, customer.id, { role: 'DRIVER' });
    const wrongOnDriver = await mkReferral((await mkUser()).id, driver.id, { role: 'CUSTOMER' });
    const rideId = await mkRide(customer, driver);
    await paying({}, async () => {
      assert.deepEqual(
        await qualifyRide({
          rideId,
          customerUserId: customer.id,
          driverUserId: driver.id,
          finalFare: '20.00',
        }),
        [],
      );
    });
    assert.equal(await statusOf(wrongOnRider.id), 'PENDING');
    assert.equal(await statusOf(wrongOnDriver.id), 'PENDING');
  });

  await test('one ride can qualify the rider and the driver, one referral on each side', async () => {
    const customer = await mkCustomer();
    const driver = await mkDriver();
    const a = await mkReferral((await mkUser()).id, customer.id);
    const b = await mkReferral((await mkUser()).id, driver.id, { role: 'DRIVER' });
    const rideId = await mkRide(customer, driver);
    await paying({}, async () => {
      const ids = await qualifyRide({
        rideId,
        customerUserId: customer.id,
        driverUserId: driver.id,
        finalFare: '15.00',
      });
      assert.deepEqual([...ids].sort(), [a.id, b.id].sort());
    });
    assert.equal(
      (await prisma.referral.findUniqueOrThrow({ where: { id: a.id } })).qualifyingRideId,
      rideId,
    );
    assert.equal(
      (await prisma.referral.findUniqueOrThrow({ where: { id: b.id } })).qualifyingRideId,
      rideId,
    );
  });

  await test('the minimum fare is inclusive, and a ride below it leaves the referral for the next', async () => {
    const customer = await mkCustomer();
    const driver = await mkDriver();
    const referral = await mkReferral((await mkUser()).id, customer.id);
    const small = await mkRide(customer, driver);
    const exact = await mkRide(customer, driver);
    await paying({ minQualifyingFare: '10.00' }, async () => {
      const first = { customerUserId: customer.id, driverUserId: driver.id };
      assert.deepEqual(await qualifyRide({ ...first, rideId: small, finalFare: '9.99' }), []);
      assert.equal(await statusOf(referral.id), 'PENDING');
      assert.deepEqual(await qualifyRide({ ...first, rideId: exact, finalFare: '10.00' }), [
        referral.id,
      ]);
    });
    assert.equal(
      (await prisma.referral.findUniqueOrThrow({ where: { id: referral.id } })).qualifyingRideId,
      exact,
    );
  });

  await test('a ride with no fare, or a zero fare, never qualifies, even with a 0.00 minimum', async () => {
    const customer = await mkCustomer();
    const driver = await mkDriver();
    const referral = await mkReferral((await mkUser()).id, customer.id);
    const rideId = await mkRide(customer, driver);
    await paying({ minQualifyingFare: '0.00' }, async () => {
      const base = { rideId, customerUserId: customer.id, driverUserId: driver.id };
      assert.deepEqual(await qualifyRide({ ...base, finalFare: null }), []);
      assert.deepEqual(await qualifyRide({ ...base, finalFare: '0.00' }), []);
    });
    assert.equal(await statusOf(referral.id), 'PENDING');
  });

  await test('after the window: no qualification, including at the exact expiry instant', async () => {
    const customer = await mkCustomer();
    const driver = await mkDriver();
    const at = new Date();
    const lapsed = await mkReferral((await mkUser()).id, customer.id, {
      expiresAt: new Date(at.getTime() - 1000),
    });
    const customer2 = await mkCustomer();
    const atInstant = await mkReferral((await mkUser()).id, customer2.id, { expiresAt: at });
    const ride1 = await mkRide(customer, driver);
    const ride2 = await mkRide(customer2, driver);
    await paying({}, async () => {
      assert.deepEqual(
        await qualifyRide({
          rideId: ride1,
          customerUserId: customer.id,
          driverUserId: driver.id,
          finalFare: '20.00',
          now: at,
        }),
        [],
      );
      assert.deepEqual(
        await qualifyRide({
          rideId: ride2,
          customerUserId: customer2.id,
          driverUserId: driver.id,
          finalFare: '20.00',
          now: at,
        }),
        [],
      );
    });
    assert.equal(await statusOf(lapsed.id), 'PENDING');
    assert.equal(await statusOf(atInstant.id), 'PENDING');
  });

  await test('a referrer who is on the other side of the ride does not qualify their own referee', async () => {
    const customer = await mkCustomer();
    const driver = await mkDriver();
    const driverReferredCustomer = await mkReferral(driver.id, customer.id);
    const rideId = await mkRide(customer, driver);
    await paying({}, async () => {
      assert.deepEqual(
        await qualifyRide({
          rideId,
          customerUserId: customer.id,
          driverUserId: driver.id,
          finalFare: '20.00',
        }),
        [],
      );
      assert.equal(await statusOf(driverReferredCustomer.id), 'PENDING');
      // The same referee, with another driver, does qualify.
      const otherDriver = await mkDriver();
      const ride2 = await mkRide(customer, otherDriver);
      assert.deepEqual(
        await qualifyRide({
          rideId: ride2,
          customerUserId: customer.id,
          driverUserId: otherDriver.id,
          finalFare: '20.00',
        }),
        [driverReferredCustomer.id],
      );
    });

    // And the other way round: a customer referrer riding with their own referred driver.
    const customer3 = await mkCustomer();
    const driver3 = await mkDriver();
    const customerReferredDriver = await mkReferral(customer3.id, driver3.id, { role: 'DRIVER' });
    const ride3 = await mkRide(customer3, driver3);
    await paying({}, async () => {
      assert.deepEqual(
        await qualifyRide({
          rideId: ride3,
          customerUserId: customer3.id,
          driverUserId: driver3.id,
          finalFare: '20.00',
        }),
        [],
      );
    });
    assert.equal(await statusOf(customerReferredDriver.id), 'PENDING');
  });

  await test('only the first qualifying ride counts: a second ride changes nothing', async () => {
    const customer = await mkCustomer();
    const driver = await mkDriver();
    const referral = await mkReferral((await mkUser()).id, customer.id);
    const first = await mkRide(customer, driver);
    const second = await mkRide(customer, driver);
    await paying({}, async () => {
      const common = { customerUserId: customer.id, driverUserId: driver.id, finalFare: '20.00' };
      assert.deepEqual(await qualifyRide({ ...common, rideId: first }), [referral.id]);
      const before = await prisma.referral.findUniqueOrThrow({ where: { id: referral.id } });
      assert.deepEqual(await qualifyRide({ ...common, rideId: second }), []);
      const after = await prisma.referral.findUniqueOrThrow({ where: { id: referral.id } });
      assert.equal(after.qualifyingRideId, first);
      assert.equal(after.qualifiedAt?.getTime(), before.qualifiedAt?.getTime());
    });
  });

  await test('referrals that are expired, voided, legacy or already paid are never qualified', async () => {
    const driver = await mkDriver();
    const cases: ReferralStatus[] = ['EXPIRED', 'VOIDED', 'LEGACY_NO_REWARD'];
    for (const status of cases) {
      const customer = await mkCustomer();
      const referral = await prisma.referral.create({
        data: {
          referrerId: (await mkUser()).id,
          refereeId: customer.id,
          codeUsed: 'RWTESTCODE',
          refereeRole: 'CUSTOMER',
          status,
          voidReason: status === 'VOIDED' ? 'TEST' : null,
          expiresAt: new Date(Date.now() + 30 * DAY_MS),
        },
      });
      const rideId = await mkRide(customer, driver);
      await paying({}, async () => {
        assert.deepEqual(
          await qualifyRide({
            rideId,
            customerUserId: customer.id,
            driverUserId: driver.id,
            finalFare: '20.00',
          }),
          [],
          status,
        );
      });
      assert.equal(await statusOf(referral.id), status);
    }
  });

  await test('two rides of one referee completing at the same instant qualify the referral once', async () => {
    const customer = await mkCustomer();
    const driver = await mkDriver();
    const referral = await mkReferral((await mkUser()).id, customer.id);
    const rideA = await mkRide(customer, driver);
    const rideB = await mkRide(customer, driver);
    await paying({}, async () => {
      const base = { customerUserId: customer.id, driverUserId: driver.id, finalFare: D('20.00') };
      // A qualifies and holds its transaction open; B starts meanwhile and has to wait for A.
      const a = prisma.$transaction(async (tx) => {
        const ids = await ReferralService.qualifyOnRideCompleted(tx, { ...base, rideId: rideA });
        await sleep(400);
        return ids;
      });
      await sleep(100);
      const b = prisma.$transaction((tx) =>
        ReferralService.qualifyOnRideCompleted(tx, { ...base, rideId: rideB }),
      );
      const [fromA, fromB] = await Promise.all([a, b]);
      assert.deepEqual(fromA, [referral.id]);
      assert.deepEqual(fromB, [], 'the second ride must find it already qualified');
    });
    assert.equal(
      (await prisma.referral.findUniqueOrThrow({ where: { id: referral.id } })).qualifyingRideId,
      rideA,
    );
  });

  await test('a ride that does not commit qualifies nothing', async () => {
    const customer = await mkCustomer();
    const driver = await mkDriver();
    const referral = await mkReferral((await mkUser()).id, customer.id);
    const rideId = await mkRide(customer, driver);
    await paying({}, async () => {
      await rejects(
        () =>
          prisma.$transaction(async (tx) => {
            const ids = await ReferralService.qualifyOnRideCompleted(tx, {
              rideId,
              customerUserId: customer.id,
              driverUserId: driver.id,
              finalFare: D('20.00'),
            });
            assert.equal(ids.length, 1);
            throw new Error('completion failed afterwards');
          }),
        /completion failed afterwards/,
        'rolled back',
      );
    });
    assert.equal(await statusOf(referral.id), 'PENDING');
  });

  await test('the reward amounts are fixed when it qualifies, not when it is paid', async () => {
    const customer = await mkCustomer();
    const driver = await mkDriver();
    const referrer = await mkUser();
    const referral = await mkReferral(referrer.id, customer.id);
    const rideId = await mkRide(customer, driver);
    await paying({ referrerRewardAmount: '5.00' }, async () => {
      await qualifyRide({
        rideId,
        customerUserId: customer.id,
        driverUserId: driver.id,
        finalFare: '20.00',
      });
    });
    await paying({ referrerRewardAmount: '99.00', refereeRewardAmount: '99.00' }, async () => {
      assert.equal((await ReferralService.reward(referral.id)).outcome, 'REWARDED');
    });
    assert.equal(await balanceOf(referrer.id), '5.00');
    assert.equal(await balanceOf(customer.id), 'no wallet');
  });
}

// ============================================================================ payout

async function payoutTests(): Promise<void> {
  process.stdout.write('\n— Payout (stage 2)\n');

  await test('referrer-only: the referrer is credited once, the referee is not', async () => {
    const referrer = await mkUser();
    const referee = await mkUser();
    const referral = await mkQualified(referrer.id, referee.id, '5.00', '0.00');
    await paying({}, async () => {
      const result = await ReferralService.reward(referral.id);
      assert.deepEqual(result, { outcome: 'REWARDED', creditedUserIds: [referrer.id] });
    });
    assert.equal(await balanceOf(referrer.id), '5.00');
    assert.equal(await balanceOf(referee.id), 'no wallet');
    const entries = await entriesOf(referral.id);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].type, 'REFERRAL_REWARD');
    assert.equal(entries[0].idempotencyKey, `referral:${referral.id}:referrer`);
    assert.equal(entries[0].amount.toFixed(2), '5.00');
    assert.equal(entries[0].balanceAfter?.toFixed(2), '5.00');
    assert.equal(entries[0].currency, 'EUR');
    const row = await prisma.referral.findUniqueOrThrow({ where: { id: referral.id } });
    assert.equal(row.status, 'REWARDED');
    assert.ok(row.rewardedAt);
  });

  await test('two-sided: both wallets are credited, each under its own key', async () => {
    const referrer = await mkUser();
    const referee = await mkUser();
    const referral = await mkQualified(referrer.id, referee.id, '5.00', '2.50');
    await paying({}, async () => {
      const result = await ReferralService.reward(referral.id);
      assert.equal(result.outcome, 'REWARDED');
    });
    assert.equal(await balanceOf(referrer.id), '5.00');
    assert.equal(await balanceOf(referee.id), '2.50');
    const keys = (await entriesOf(referral.id)).map((e) => e.idempotencyKey).sort();
    assert.deepEqual(
      keys,
      [`referral:${referral.id}:referee`, `referral:${referral.id}:referrer`].sort(),
    );
    for (const entry of await entriesOf(referral.id)) assert.equal(entry.referralId, referral.id);
  });

  await test('referee-only (referrer 0.00): only the referee is credited', async () => {
    const referrer = await mkUser();
    const referee = await mkUser();
    const referral = await mkQualified(referrer.id, referee.id, '0.00', '3.00');
    await paying({}, async () => {
      assert.deepEqual(await ReferralService.reward(referral.id), {
        outcome: 'REWARDED',
        creditedUserIds: [referee.id],
      });
    });
    assert.equal(await balanceOf(referrer.id), 'no wallet');
    assert.equal(await balanceOf(referee.id), '3.00');
  });

  await test('paying again changes nothing', async () => {
    const referrer = await mkUser();
    const referee = await mkUser();
    const referral = await mkQualified(referrer.id, referee.id, '5.00', '2.50');
    await paying({}, async () => {
      await ReferralService.reward(referral.id);
      assert.deepEqual(await ReferralService.reward(referral.id), { outcome: 'ALREADY_REWARDED' });
      assert.deepEqual(await ReferralService.reward(referral.id), { outcome: 'ALREADY_REWARDED' });
    });
    assert.equal(await balanceOf(referrer.id), '5.00');
    assert.equal(await balanceOf(referee.id), '2.50');
    assert.equal((await entriesOf(referral.id)).length, 2);
  });

  await test('12 simultaneous payouts of one referral pay it exactly once', async () => {
    const referrer = await mkUser();
    const referee = await mkUser();
    const referral = await mkQualified(referrer.id, referee.id, '5.00', '2.50');
    await paying({}, async () => {
      const results = await Promise.all(
        Array.from({ length: 12 }, () => ReferralService.reward(referral.id)),
      );
      const outcomes = results.map((r) => r.outcome);
      assert.equal(outcomes.filter((o) => o === 'REWARDED').length, 1, outcomes.join(','));
      assert.equal(outcomes.filter((o) => o === 'ALREADY_REWARDED').length, 11, outcomes.join(','));
    });
    assert.equal(await balanceOf(referrer.id), '5.00');
    assert.equal(await balanceOf(referee.id), '2.50');
    assert.equal((await entriesOf(referral.id)).length, 2);
  });

  await test('a failure part-way undoes the whole payout, and the retry pays it once', async () => {
    const referrer = await mkUser();
    const referee = await mkUser();
    const referral = await mkQualified(referrer.id, referee.id, '5.00', '2.50');
    const real = WalletService.postEntry;
    await paying({}, async () => {
      await withPostEntry(
        async (db, input) => {
          // The credit that is locked first goes through; the second one fails.
          if (input.userId !== firstUserOf(referrer.id, referee.id)) {
            throw new Error('simulated crash after the first credit');
          }
          return real(db, input);
        },
        async () => {
          await rejects(
            () => ReferralService.reward(referral.id),
            /simulated crash/,
            'first attempt',
          );
        },
      );
      assert.equal(
        await balanceOf(referrer.id),
        'no wallet',
        'the half payout must be rolled back',
      );
      assert.equal(await balanceOf(referee.id), 'no wallet');
      assert.equal((await entriesOf(referral.id)).length, 0);
      assert.equal(await statusOf(referral.id), 'QUALIFIED');

      assert.equal((await ReferralService.reward(referral.id)).outcome, 'REWARDED');
    });
    assert.equal(await balanceOf(referrer.id), '5.00');
    assert.equal(await balanceOf(referee.id), '2.50');
    assert.equal((await entriesOf(referral.id)).length, 2);
  });

  await test('a credit that outlived its status change is not paid twice', async () => {
    const referrer = await mkUser();
    const referee = await mkUser();
    const referral = await mkQualified(referrer.id, referee.id, '5.00', '2.50');
    // As if an earlier attempt had committed the referrer's credit but not the status.
    await prisma.$transaction((tx) =>
      WalletService.postEntry(tx, {
        userId: referrer.id,
        amount: '5.00',
        type: 'REFERRAL_REWARD',
        idempotencyKey: `referral:${referral.id}:referrer`,
        referralId: referral.id,
        reference: undefined,
        description: 'Referral reward',
      }),
    );
    await paying({}, async () => {
      assert.equal((await ReferralService.reward(referral.id)).outcome, 'REWARDED');
    });
    assert.equal(await balanceOf(referrer.id), '5.00', 'the referrer must not be credited twice');
    assert.equal(await balanceOf(referee.id), '2.50');
    assert.equal(await statusOf(referral.id), 'REWARDED');
  });

  await test('program switched off: nothing is paid and the referral keeps waiting; back on, it is paid', async () => {
    const referrer = await mkUser();
    const referee = await mkUser();
    const referral = await mkQualified(referrer.id, referee.id);
    await withConfig({ ...PAYING, isEnabled: false }, async () => {
      assert.deepEqual(await ReferralService.reward(referral.id), { outcome: 'PROGRAM_DISABLED' });
    });
    assert.equal(await statusOf(referral.id), 'QUALIFIED');
    assert.equal(await balanceOf(referrer.id), 'no wallet');
    await paying({}, async () => {
      assert.equal((await ReferralService.reward(referral.id)).outcome, 'REWARDED');
    });
    assert.equal(await balanceOf(referrer.id), '5.00');
  });

  await test('a referrer who is not ACTIVE (suspended, deactivated, deleted) voids the referral unpaid', async () => {
    const cases: { label: string; apply: (id: string) => Promise<unknown> }[] = [
      {
        label: 'suspended',
        apply: (id) => prisma.user.update({ where: { id }, data: { status: 'SUSPENDED' } }),
      },
      {
        label: 'deactivated',
        apply: (id) => prisma.user.update({ where: { id }, data: { status: 'DEACTIVATED' } }),
      },
      {
        label: 'pending verification',
        apply: (id) =>
          prisma.user.update({ where: { id }, data: { status: 'PENDING_VERIFICATION' } }),
      },
      {
        label: 'soft-deleted',
        apply: (id) =>
          prisma.user.update({ where: { id }, data: { isDeleted: true, deletedAt: new Date() } }),
      },
    ];
    for (const { label, apply } of cases) {
      const referrer = await mkUser();
      const referee = await mkUser();
      const referral = await mkQualified(referrer.id, referee.id, '5.00', '2.50');
      await apply(referrer.id);
      await paying({}, async () => {
        assert.deepEqual(
          await ReferralService.reward(referral.id),
          { outcome: 'VOIDED', reason: 'REFERRER_NOT_ACTIVE' },
          label,
        );
      });
      const row = await prisma.referral.findUniqueOrThrow({ where: { id: referral.id } });
      assert.equal(row.status, 'VOIDED', label);
      assert.equal(row.voidReason, 'REFERRER_NOT_ACTIVE', label);
      assert.equal((await entriesOf(referral.id)).length, 0, `${label}: nothing may be paid`);
    }
  });

  await test('a referee who is not ACTIVE voids a two-sided referral, but not a referrer-only one', async () => {
    const referrer = await mkUser();
    const gone = await mkUser('CUSTOMER', 'SUSPENDED');
    const twoSided = await mkQualified(referrer.id, gone.id, '5.00', '2.50');
    const referrer2 = await mkUser();
    const gone2 = await mkUser('CUSTOMER', 'SUSPENDED');
    const referrerOnly = await mkQualified(referrer2.id, gone2.id, '5.00', '0.00');
    await paying({}, async () => {
      assert.deepEqual(await ReferralService.reward(twoSided.id), {
        outcome: 'VOIDED',
        reason: 'REFEREE_NOT_ACTIVE',
      });
      assert.equal((await ReferralService.reward(referrerOnly.id)).outcome, 'REWARDED');
    });
    assert.equal(await balanceOf(referrer.id), 'no wallet');
    assert.equal(await balanceOf(referrer2.id), '5.00');
  });

  await test('only QUALIFIED referrals are paid: pending, expired, legacy and unknown ids are refused', async () => {
    const referee1 = await mkUser();
    const pending = await mkReferral((await mkUser()).id, referee1.id);
    const referee2 = await mkUser();
    const expired = await mkReferral((await mkUser()).id, referee2.id, { status: 'EXPIRED' });
    const referee3 = await mkUser();
    const legacy = await mkReferral((await mkUser()).id, referee3.id, {
      status: 'LEGACY_NO_REWARD',
    });
    await paying({}, async () => {
      for (const id of [pending.id, expired.id, legacy.id, 'no-such-referral']) {
        assert.deepEqual(await ReferralService.reward(id), { outcome: 'NOT_QUALIFIED' }, id);
      }
    });
    for (const id of [pending.id, expired.id, legacy.id])
      assert.equal((await entriesOf(id)).length, 0);
  });

  await test('the cap holds under load: 4 referrals paid at once with a cap of 2 pay exactly 2', async () => {
    const { referrer, referrals } = await mkQualifiedFamily(4);
    await paying({ maxRewardsPerReferrer: 2 }, async () => {
      const results = await Promise.all(referrals.map((r) => ReferralService.reward(r.id)));
      assert.equal(results.filter((r) => r.outcome === 'REWARDED').length, 2);
      const voided = results.filter((r) => r.outcome === 'VOIDED');
      assert.equal(voided.length, 2);
      for (const v of voided)
        assert.equal(v.outcome === 'VOIDED' && v.reason, 'REFERRER_CAP_REACHED');
    });
    assert.equal(await balanceOf(referrer.id), '10.00');
    const rows = await prisma.referral.findMany({ where: { referrerId: referrer.id } });
    assert.equal(rows.filter((r) => r.status === 'REWARDED').length, 2);
    assert.equal(rows.filter((r) => r.status === 'VOIDED').length, 2);
  });

  await test('rewards older than the cap window do not count against the cap', async () => {
    const referrer = await mkUser();
    for (let i = 0; i < 2; i += 1) {
      const referee = await mkUser();
      await prisma.referral.create({
        data: {
          referrerId: referrer.id,
          refereeId: referee.id,
          codeUsed: 'RWTESTCODE',
          refereeRole: 'CUSTOMER',
          status: 'REWARDED',
          expiresAt: new Date(Date.now() + DAY_MS),
          qualifiedAt: new Date(Date.now() - 40 * DAY_MS),
          rewardedAt: new Date(Date.now() - 31 * DAY_MS),
          referrerRewardAmount: '5.00',
          refereeRewardAmount: '0.00',
          rewardCurrency: 'EUR',
        },
      });
    }
    const referee = await mkUser();
    const fresh = await mkQualified(referrer.id, referee.id);
    await paying({ maxRewardsPerReferrer: 2, rewardCapWindowDays: 30 }, async () => {
      assert.equal((await ReferralService.reward(fresh.id)).outcome, 'REWARDED');
    });
    // Inside the window, the same two would have counted.
    const referee2 = await mkUser();
    const second = await mkQualified(referrer.id, referee2.id);
    const referee3 = await mkUser();
    const third = await mkQualified(referrer.id, referee3.id);
    await paying({ maxRewardsPerReferrer: 2, rewardCapWindowDays: 30 }, async () => {
      assert.equal((await ReferralService.reward(second.id)).outcome, 'REWARDED');
      assert.deepEqual(await ReferralService.reward(third.id), {
        outcome: 'VOIDED',
        reason: 'REFERRER_CAP_REACHED',
      });
    });
  });

  await test('one referrer with 10 referrals paid at once: exact balance, no lost update', async () => {
    const { referrer, referrals } = await mkQualifiedFamily(10, '5.00', '1.00');
    await paying({}, async () => {
      const results = await Promise.all(referrals.map((r) => ReferralService.reward(r.id)));
      assert.ok(
        results.every((r) => r.outcome === 'REWARDED'),
        JSON.stringify(results),
      );
    });
    assert.equal(await balanceOf(referrer.id), '50.00');
    for (const r of referrals) assert.equal(await balanceOf(r.refereeId), '1.00');
    assert.deepEqual(await WalletService.findLedgerMismatches(prisma), []);
  });

  await test('referrals that cross over (A refers B, B refers A) paid at once do not deadlock', async () => {
    const a = await mkUser();
    const b = await mkUser();
    const ab = await mkQualified(a.id, b.id, '5.00', '2.50');
    const ba = await mkQualified(b.id, a.id, '5.00', '2.50');
    await paying({}, async () => {
      const results = await Promise.all(
        Array.from({ length: 6 }, (_, i) => ReferralService.reward(i % 2 === 0 ? ab.id : ba.id)),
      );
      assert.equal(
        results.filter((r) => r.outcome === 'REWARDED').length,
        2,
        JSON.stringify(results),
      );
    });
    assert.equal(await balanceOf(a.id), '7.50');
    assert.equal(await balanceOf(b.id), '7.50');
  });

  await test('the ledger still reconciles with every wallet', async () => {
    assert.deepEqual(await WalletService.findLedgerMismatches(prisma), []);
  });
}

// ============================================================================ database rules

async function databaseRuleTests(): Promise<void> {
  process.stdout.write('\n— Database state rules\n');

  const fresh = async () => mkReferral((await mkUser()).id, (await mkUser()).id);

  await test('QUALIFIED or REWARDED without its facts is refused', async () => {
    const referral = await fresh();
    await rejects(
      () => prisma.referral.update({ where: { id: referral.id }, data: { status: 'QUALIFIED' } }),
      /referrals_qualified_has_details/,
      'qualified without details',
    );
    await rejects(
      () =>
        prisma.referral.update({
          where: { id: referral.id },
          data: {
            status: 'REWARDED',
            qualifiedAt: new Date(),
            referrerRewardAmount: '5.00',
            refereeRewardAmount: '0.00',
            rewardCurrency: 'EUR',
          },
        }),
      /referrals_rewarded_has_time/,
      'rewarded without rewardedAt',
    );
  });

  await test('a rewardedAt on a referral that was not paid, or a void without a reason, is refused', async () => {
    const referral = await fresh();
    await rejects(
      () =>
        prisma.referral.update({ where: { id: referral.id }, data: { rewardedAt: new Date() } }),
      /referrals_rewarded_has_time/,
      'rewardedAt while pending',
    );
    await rejects(
      () => prisma.referral.update({ where: { id: referral.id }, data: { status: 'VOIDED' } }),
      /referrals_voided_has_reason/,
      'void without reason',
    );
  });

  await test('negative reward amounts are refused', async () => {
    const referral = await fresh();
    await rejects(
      () =>
        prisma.referral.update({
          where: { id: referral.id },
          data: { referrerRewardAmount: '-1.00' },
        }),
      /referrals_reward_amounts_non_negative/,
      'negative',
    );
  });

  await test('a ride cannot qualify two referrals on the same side', async () => {
    const customer = await mkCustomer();
    const driver = await mkDriver();
    const rideId = await mkRide(customer, driver);
    const facts = {
      status: 'QUALIFIED' as const,
      qualifyingRideId: rideId,
      qualifiedAt: new Date(),
      referrerRewardAmount: '5.00',
      refereeRewardAmount: '0.00',
      rewardCurrency: 'EUR',
    };
    const a = await fresh();
    const b = await fresh();
    await prisma.referral.update({ where: { id: a.id }, data: facts });
    await rejects(
      () => prisma.referral.update({ where: { id: b.id }, data: facts }),
      /referrals_qualifyingRideId_refereeRole_key|Unique constraint/i,
      'same ride, same side',
    );
  });
}

// ============================================================================ sweep

async function sweepTests(): Promise<void> {
  process.stdout.write('\n— Sweep\n');

  await test('expires pending referrals past their window, even with the program off', async () => {
    const lapsed = await mkReferral((await mkUser()).id, (await mkUser()).id, {
      expiresAt: new Date(Date.now() - 1000),
    });
    const open = await mkReferral((await mkUser()).id, (await mkUser()).id);
    const legacy = await mkReferral((await mkUser()).id, (await mkUser()).id, {
      status: 'LEGACY_NO_REWARD',
      expiresAt: new Date(Date.now() - DAY_MS),
    });
    await withConfig({ ...PAYING, isEnabled: false }, async () => {
      const result = await ReferralService.sweep();
      assert.ok(result.expired >= 1);
      assert.equal(result.paymentsPaused, true);
    });
    assert.equal(await statusOf(lapsed.id), 'EXPIRED');
    assert.equal(await statusOf(open.id), 'PENDING');
    assert.equal(await statusOf(legacy.id), 'LEGACY_NO_REWARD');
  });

  await test('pays qualified referrals that were never paid, and a second sweep pays nothing more', async () => {
    const { referrer, referrals } = await mkQualifiedFamily(3);
    await paying({}, async () => {
      const first = await ReferralService.sweep();
      assert.ok(first.rewarded >= 3, JSON.stringify(first));
      assert.equal(first.paymentsPaused, false);
      const second = await ReferralService.sweep();
      assert.equal(second.rewarded, 0);
    });
    assert.equal(await balanceOf(referrer.id), '15.00');
    for (const r of referrals) assert.equal(await statusOf(r.id), 'REWARDED');
  });

  await test('with the program off it pays nothing and leaves them QUALIFIED', async () => {
    const { referrer, referrals } = await mkQualifiedFamily(2);
    await withConfig({ ...PAYING, isEnabled: false }, async () => {
      const result = await ReferralService.sweep();
      assert.equal(result.rewarded, 0);
      assert.equal(result.paymentsPaused, true);
    });
    assert.equal(await balanceOf(referrer.id), 'no wallet');
    for (const r of referrals) assert.equal(await statusOf(r.id), 'QUALIFIED');
  });

  await test('takes at most one batch per run, and the next run takes the rest', async () => {
    const { referrer, referrals } = await mkQualifiedFamily(3);
    await paying({}, async () => {
      // Other tests' leftovers are paid first only if older, so count what this family got.
      let guard = 0;
      while (
        (await prisma.referral.count({ where: { referrerId: referrer.id, status: 'QUALIFIED' } })) >
        0
      ) {
        const run = await ReferralService.sweep({ batchSize: 2 });
        assert.ok(run.rewarded + run.voided + run.failed <= 2, JSON.stringify(run));
        guard += 1;
        assert.ok(guard < 10, 'sweep did not make progress');
      }
    });
    for (const r of referrals) assert.equal(await statusOf(r.id), 'REWARDED');
    assert.equal(await balanceOf(referrer.id), '15.00');
  });

  await test('one referral that fails to pay does not stop the others, and is retried next time', async () => {
    const { referrer, referrals } = await mkQualifiedFamily(3);
    const poisoned = referrals[1];
    const real = WalletService.postEntry;
    await paying({}, async () => {
      await withPostEntry(
        async (db, input) => {
          if (input.referralId === poisoned.id) throw new Error('simulated ledger outage');
          return real(db, input);
        },
        async () => {
          const result = await ReferralService.sweep();
          assert.ok(result.failed >= 1, JSON.stringify(result));
        },
      );
      assert.equal(await statusOf(poisoned.id), 'QUALIFIED');
      assert.equal(await statusOf(referrals[0].id), 'REWARDED');
      assert.equal(await statusOf(referrals[2].id), 'REWARDED');
      await ReferralService.sweep();
    });
    assert.equal(await statusOf(poisoned.id), 'REWARDED');
    assert.equal(await balanceOf(referrer.id), '15.00');
  });

  await test('sweeps and payouts racing each other pay every referral exactly once', async () => {
    const { referrer, referrals } = await mkQualifiedFamily(6, '5.00', '1.00');
    await paying({}, async () => {
      await Promise.all([
        ReferralService.sweep(),
        ReferralService.sweep(),
        ReferralService.sweep(),
        ...referrals.map((r) => ReferralService.reward(r.id)),
        ...referrals.map((r) => ReferralService.reward(r.id)),
      ]);
    });
    assert.equal(await balanceOf(referrer.id), '30.00');
    for (const r of referrals) {
      assert.equal(await balanceOf(r.refereeId), '1.00');
      assert.equal((await entriesOf(r.id)).length, 2);
      assert.equal(await statusOf(r.id), 'REWARDED');
    }
    assert.deepEqual(await WalletService.findLedgerMismatches(prisma), []);
  });
}

// ============================================================================ ride completion

async function rideCompletionTests(): Promise<void> {
  process.stdout.write('\n— Through real ride completion\n');

  const TRIP = { status: 'COMPLETED' as const, actualDistanceKm: 10, actualDurationMinutes: 20 };

  await test("completing a referee's first ride pays the referrer, and only once", async () => {
    const customer = await mkCustomer();
    const driver = await mkDriver();
    const referrer = await mkUser();
    const referral = await mkReferral(referrer.id, customer.id);
    const rideId = await mkRide(customer, driver, 'IN_PROGRESS');
    await paying({ refereeRewardAmount: '2.50' }, async () => {
      const done = await RideService.updateRideStatus(driver.id, rideId, TRIP);
      assert.equal(done.ride.status, 'COMPLETED');
      assert.ok(Number(done.ride.finalFare) > 0);
    });
    const row = await prisma.referral.findUniqueOrThrow({ where: { id: referral.id } });
    assert.equal(row.status, 'REWARDED');
    assert.equal(row.qualifyingRideId, rideId);
    assert.equal(await balanceOf(referrer.id), '5.00');
    assert.equal(await balanceOf(customer.id), '2.50');
    assert.deepEqual(await WalletService.findLedgerMismatches(prisma), []);

    // Completion is idempotent (Part 13): a second call returns the completed ride, but it cannot
    // qualify or pay the referral twice.
    await paying({ refereeRewardAmount: '2.50' }, async () => {
      const again = await RideService.updateRideStatus(driver.id, rideId, TRIP);
      assert.equal(again.ride.status, 'COMPLETED');
    });
    assert.equal(await balanceOf(referrer.id), '5.00');
    assert.equal(await balanceOf(customer.id), '2.50');
  });

  await test("completing a referred driver's first ride pays the driver's referrer", async () => {
    const customer = await mkCustomer();
    const driver = await mkDriver();
    const referrer = await mkUser();
    const referral = await mkReferral(referrer.id, driver.id, { role: 'DRIVER' });
    const rideId = await mkRide(customer, driver, 'IN_PROGRESS');
    await paying({}, async () => {
      await RideService.updateRideStatus(driver.id, rideId, TRIP);
    });
    assert.equal(await statusOf(referral.id), 'REWARDED');
    assert.equal(await balanceOf(referrer.id), '5.00');
  });

  await test('program off: the ride completes normally and nothing qualifies; a later ride does, once it is on', async () => {
    const customer = await mkCustomer();
    const driver = await mkDriver();
    const referrer = await mkUser();
    const referral = await mkReferral(referrer.id, customer.id);
    const first = await mkRide(customer, driver, 'IN_PROGRESS');
    await withConfig({ ...PAYING, isEnabled: false }, async () => {
      const done = await RideService.updateRideStatus(driver.id, first, TRIP);
      assert.equal(done.ride.status, 'COMPLETED');
    });
    assert.equal(await statusOf(referral.id), 'PENDING');
    const second = await mkRide(customer, driver, 'IN_PROGRESS');
    await paying({}, async () => {
      await RideService.updateRideStatus(driver.id, second, TRIP);
    });
    const row = await prisma.referral.findUniqueOrThrow({ where: { id: referral.id } });
    assert.equal(row.status, 'REWARDED');
    assert.equal(row.qualifyingRideId, second);
  });

  await test('the same ride completed twice at once: one wins, the referrer is paid once', async () => {
    const customer = await mkCustomer();
    const driver = await mkDriver();
    const referrer = await mkUser();
    const referral = await mkReferral(referrer.id, customer.id);
    const rideId = await mkRide(customer, driver, 'IN_PROGRESS');
    await paying({}, async () => {
      const results = await Promise.allSettled([
        RideService.updateRideStatus(driver.id, rideId, TRIP),
        RideService.updateRideStatus(driver.id, rideId, TRIP),
      ]);
      // One call performs the transition; the other either returns the completed ride
      // (idempotent success) or loses the optimistic race. Either way the effects happen once.
      assert.ok(results.some((result) => result.status === 'fulfilled'));
    });
    assert.equal(await statusOf(referral.id), 'REWARDED');
    assert.equal(await balanceOf(referrer.id), '5.00');
    assert.equal((await entriesOf(referral.id)).length, 1);
  });

  await test('a payout failure after the ride committed does not fail the ride; the sweep pays it', async () => {
    const customer = await mkCustomer();
    const driver = await mkDriver();
    const referrer = await mkUser();
    const referral = await mkReferral(referrer.id, customer.id);
    const rideId = await mkRide(customer, driver, 'IN_PROGRESS');
    await paying({}, async () => {
      await withPostEntry(
        async () => {
          throw new Error('simulated ledger outage');
        },
        async () => {
          const done = await RideService.updateRideStatus(driver.id, rideId, TRIP);
          assert.equal(done.ride.status, 'COMPLETED', 'the driver must still complete the ride');
        },
      );
      const ride = await prisma.ride.findUniqueOrThrow({ where: { id: rideId } });
      assert.equal(ride.status, 'COMPLETED');
      assert.equal(await statusOf(referral.id), 'QUALIFIED');
      assert.equal(await balanceOf(referrer.id), 'no wallet');
      await ReferralService.sweep();
    });
    assert.equal(await statusOf(referral.id), 'REWARDED');
    assert.equal(await balanceOf(referrer.id), '5.00');
  });

  await test('a database error while qualifying does not fail the ride; the referral stays pending', async () => {
    const customer = await mkCustomer();
    const driver = await mkDriver();
    const referrer = await mkUser();
    const referral = await mkReferral(referrer.id, customer.id);
    const rideId = await mkRide(customer, driver, 'IN_PROGRESS');
    const trigger = `rw_block_${RUN.toLowerCase()}`;
    await prisma.$executeRawUnsafe(
      `CREATE FUNCTION ${trigger}() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'simulated referral outage'; END; $$ LANGUAGE plpgsql`,
    );
    await prisma.$executeRawUnsafe(
      `CREATE TRIGGER ${trigger} BEFORE UPDATE ON "referrals" FOR EACH ROW EXECUTE FUNCTION ${trigger}()`,
    );
    try {
      await paying({}, async () => {
        const done = await RideService.updateRideStatus(driver.id, rideId, TRIP);
        assert.equal(done.ride.status, 'COMPLETED');
      });
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER ${trigger} ON "referrals"`);
      await prisma.$executeRawUnsafe(`DROP FUNCTION ${trigger}()`);
    }
    const ride = await prisma.ride.findUniqueOrThrow({ where: { id: rideId } });
    assert.equal(ride.status, 'COMPLETED');
    assert.ok(ride.completedAt);
    assert.equal(await statusOf(referral.id), 'PENDING');
    assert.equal(await balanceOf(referrer.id), 'no wallet');
    // The rest of the completion went through: the customer's ride counter moved.
    const profile = await prisma.customerProfile.findUniqueOrThrow({
      where: { id: customer.profileId },
    });
    assert.equal(profile.totalRides, 1);
  });

  await test('the ledger reconciles with every wallet after all of it', async () => {
    assert.deepEqual(await WalletService.findLedgerMismatches(prisma), []);
  });
}

/** The user the ledger will lock (and so credit) first: the smaller id. */
const firstUserOf = (a: string, b: string): string => (a < b ? a : b);

// ============================================================================ run

async function cleanup(): Promise<void> {
  const users = await prisma.user.findMany({
    where: { OR: [{ email: { startsWith: EMAIL_PREFIX } }, { id: { in: [...createdUserIds] } }] },
    select: { id: true },
  });
  const all = [...new Set([...users.map((u) => u.id), ...createdUserIds])];
  await purgeWalletData(prisma, all);
  await prisma.walletTransaction.deleteMany({
    where: { referral: { OR: [{ referrerId: { in: all } }, { refereeId: { in: all } }] } },
  });
  await prisma.referral.deleteMany({
    where: { OR: [{ referrerId: { in: all } }, { refereeId: { in: all } }] },
  });
  await prisma.payment.deleteMany({
    where: { ride: { is: { customerProfile: { userId: { in: all } } } } },
  });
  await prisma.ride.deleteMany({ where: { customerProfile: { userId: { in: all } } } });
  await prisma.user.updateMany({ where: { id: { in: all } }, data: { referrerId: null } });
  await prisma.driverProfile.deleteMany({ where: { userId: { in: all } } });
  await prisma.user.deleteMany({ where: { id: { in: all } } });
}

async function run(): Promise<void> {
  try {
    await qualificationTests();
    await payoutTests();
    await databaseRuleTests();
    await sweepTests();
    await rideCompletionTests();
  } finally {
    await cleanup();
    await prisma.$disconnect();
    redis.disconnect();
  }
}

run()
  .then(() => {
    process.stdout.write(`\n${passed} passed, ${failures.length} failed\n`);
    process.exit(failures.length === 0 ? 0 : 1);
  })
  .catch((err: unknown) => {
    console.error('\n❌ Referral reward tests could not run:', err);
    process.exit(1);
  });
