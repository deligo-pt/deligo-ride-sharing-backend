import './helpers/local-only-env';
import './helpers/isolated-redis-db';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import prisma from '../src/config/db';
import {
  redis,
  ACTIVE_DRIVERS_GEO_KEY,
  DispatchKeys,
  DispatchRedis,
  LegacyDispatchKeys,
  LocationService,
  driverAvailabilityKey,
  driverHeartbeatKey,
  driverLocationKey,
} from '../src/utils/redis';
import {
  clearDriverDispatchState,
  findDispatchCandidateUserIds,
  hasDriverDispatchState,
  hasFreshDriverLocation,
  isDriverMarkedAvailable,
  markDriverAvailable,
  searchDispatchCandidates,
} from '../src/modules/dispatch/dispatch.redis';
import { CustomerIdentity, DriverIdentity } from '../src/modules/driver/driver.identity';
import { RideService } from '../src/modules/ride/ride.service';
import { asDriverId } from '../src/types/identity';

/**
 * M1 — Identity contract. Needs a throwaway local database with every migration applied, and a
 * local Redis. Covers:
 *   1. UserRoleBinding: kept in step with users.role, admin isolation, revocation rules.
 *   2. User status columns: stamp, version, DELETED_ANONYMIZED, cleared actor on system changes.
 *   3. DriverIdentity / CustomerIdentity resolution.
 *   4. Redis dispatch keys use DriverProfile.id, with read/clear compatibility for the pre-M1 keys.
 */

const RUN = crypto.randomBytes(3).toString('hex');
const PICKUP = { lat: 38.7223, lng: -9.1393 };
let codeCounter = 0;
let emailCounter = 0;
const userIds: string[] = [];
const driverIds: string[] = [];

const mkUser = async (role: 'CUSTOMER' | 'DRIVER' | 'ADMIN' | 'SUPER_ADMIN' | 'FLEET_MANAGER') => {
  const user = await prisma.user.create({
    data: {
      email: `id.${RUN}.${++emailCounter}@deligo.test`,
      role,
      isEmailVerified: true,
      referralCode: `ID${RUN.toUpperCase()}${(++codeCounter).toString(36).toUpperCase().padStart(3, '0')}`,
    },
  });
  userIds.push(user.id);
  return user;
};

const mkDriver = async () => {
  const user = await mkUser('DRIVER');
  const profile = await prisma.driverProfile.create({ data: { userId: user.id } });
  driverIds.push(profile.id);
  return { user, profile, driverId: asDriverId(profile.id) };
};

const activeRoles = async (userId: string): Promise<string[]> =>
  (
    await prisma.userRoleBinding.findMany({
      where: { userId, revokedAt: null },
      select: { role: true },
    })
  )
    .map((b) => b.role)
    .sort();

const rejects = async (promise: Promise<unknown>, pattern: RegExp): Promise<void> =>
  assert.rejects(promise, (err: unknown) =>
    pattern.test(err instanceof Error ? err.message : String(err)),
  );

const failures: string[] = [];
let passed = 0;
const section = (title: string): void => {
  process.stdout.write(`\n── ${title}\n`);
};
const test = async (name: string, body: () => Promise<void>): Promise<void> => {
  try {
    await body();
    passed += 1;
    process.stdout.write(`✅ ${name}\n`);
  } catch (err) {
    failures.push(name);
    const reason = (err instanceof Error ? err.message : String(err))
      .split('\n')
      .filter(Boolean)
      .slice(0, 3)
      .join(' | ');
    process.stdout.write(`❌ ${name}\n   ${reason}\n`);
  }
};

const cleanup = async (): Promise<void> => {
  if (driverIds.length > 0) {
    await redis.zrem(ACTIVE_DRIVERS_GEO_KEY, ...driverIds);
    await redis.del(
      ...driverIds.flatMap((id) => [
        driverHeartbeatKey(asDriverId(id)),
        driverAvailabilityKey(asDriverId(id)),
        driverLocationKey(asDriverId(id)),
        DispatchKeys.driverActiveRide(asDriverId(id)),
        DispatchKeys.driverOffer(id),
      ]),
    );
  }
  if (userIds.length > 0) {
    await redis.zrem(LegacyDispatchKeys.geoKey, ...userIds);
    await redis.del(
      ...userIds.flatMap((id) => [
        LegacyDispatchKeys.heartbeatKey(id),
        LegacyDispatchKeys.availabilityKey(id),
        LegacyDispatchKeys.locationKey(id),
        LegacyDispatchKeys.activeRideKey(id),
      ]),
    );
    await prisma.driverProfile.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.customerProfile.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  }
};

async function roleBindingTests(): Promise<void> {
  section('UserRoleBinding');

  await test('a new User gets a live binding for users.role', async () => {
    const user = await mkUser('CUSTOMER');
    assert.deepEqual(await activeRoles(user.id), ['CUSTOMER']);
    const binding = await prisma.userRoleBinding.findFirstOrThrow({ where: { userId: user.id } });
    assert.equal(binding.grantSource, 'SYSTEM_BOOTSTRAP');
  });

  await test('changing users.role adds the new binding and keeps the old one', async () => {
    const user = await mkUser('CUSTOMER');
    await prisma.user.update({ where: { id: user.id }, data: { role: 'DRIVER' } });
    assert.deepEqual(await activeRoles(user.id), ['CUSTOMER', 'DRIVER']);
  });

  await test('moving a User off an administrator role revokes that binding', async () => {
    const admin = await mkUser('ADMIN');
    await prisma.user.update({ where: { id: admin.id }, data: { role: 'CUSTOMER' } });
    assert.deepEqual(await activeRoles(admin.id), ['CUSTOMER']);
    const revoked = await prisma.userRoleBinding.findUniqueOrThrow({
      where: { userId_role: { userId: admin.id, role: 'ADMIN' } },
    });
    assert.ok(revoked.revokedAt);
    assert.equal(revoked.revokeReason, 'LEGACY_ROLE_CHANGED');
  });

  await test('rewriting the same role changes nothing', async () => {
    const user = await mkUser('DRIVER');
    await prisma.user.update({ where: { id: user.id }, data: { role: 'DRIVER' } });
    assert.equal(await prisma.userRoleBinding.count({ where: { userId: user.id } }), 1);
  });

  await test('a binding is unique per (userId, role)', async () => {
    const user = await mkUser('CUSTOMER');
    await rejects(
      prisma.userRoleBinding.create({
        data: { userId: user.id, role: 'CUSTOMER', grantSource: 'ADMIN_ASSIGNMENT' },
      }),
      /Unique constraint|user_role_bindings_userId_role_key/,
    );
  });

  await test('multi-role: a Customer may also hold DRIVER and FLEET_MANAGER', async () => {
    const user = await mkUser('CUSTOMER');
    await prisma.userRoleBinding.create({
      data: { userId: user.id, role: 'DRIVER', grantSource: 'SELF_SIGNUP' },
    });
    await prisma.userRoleBinding.create({
      data: { userId: user.id, role: 'FLEET_MANAGER', grantSource: 'INVITATION' },
    });
    assert.deepEqual(await activeRoles(user.id), ['CUSTOMER', 'DRIVER', 'FLEET_MANAGER']);
  });

  await test('admin isolation: a Customer cannot be granted ADMIN or SUPER_ADMIN', async () => {
    const user = await mkUser('CUSTOMER');
    for (const role of ['ADMIN', 'SUPER_ADMIN'] as const) {
      await rejects(
        prisma.userRoleBinding.create({
          data: { userId: user.id, role, grantSource: 'ADMIN_ASSIGNMENT' },
        }),
        /USER_ROLE_CONFLICT_ADMIN_ISOLATION/,
      );
    }
    await rejects(
      prisma.user.update({ where: { id: user.id }, data: { role: 'ADMIN' } }),
      /USER_ROLE_CONFLICT_ADMIN_ISOLATION/,
    );
  });

  await test('admin isolation: an admin cannot take a non-admin role or the other admin role', async () => {
    const admin = await mkUser('ADMIN');
    for (const role of ['CUSTOMER', 'DRIVER', 'SUPER_ADMIN'] as const) {
      await rejects(
        prisma.userRoleBinding.create({
          data: { userId: admin.id, role, grantSource: 'ADMIN_ASSIGNMENT' },
        }),
        /USER_ROLE_CONFLICT_ADMIN_ISOLATION/,
      );
    }
  });

  await test('a revoked role no longer blocks the isolated grant, and can be re-granted', async () => {
    const user = await mkUser('CUSTOMER');
    await prisma.userRoleBinding.update({
      where: { userId_role: { userId: user.id, role: 'CUSTOMER' } },
      data: { revokedAt: new Date(), revokeReason: 'test' },
    });
    await prisma.userRoleBinding.create({
      data: { userId: user.id, role: 'ADMIN', grantSource: 'ADMIN_ASSIGNMENT' },
    });
    assert.deepEqual(await activeRoles(user.id), ['ADMIN']);
    // Re-granting the revoked role is refused while ADMIN is live.
    await rejects(
      prisma.userRoleBinding.update({
        where: { userId_role: { userId: user.id, role: 'CUSTOMER' } },
        data: { revokedAt: null, revokeReason: null },
      }),
      /USER_ROLE_CONFLICT_ADMIN_ISOLATION/,
    );
  });

  await test('revocation data needs revokedAt', async () => {
    const user = await mkUser('CUSTOMER');
    await rejects(
      prisma.userRoleBinding.update({
        where: { userId_role: { userId: user.id, role: 'CUSTOMER' } },
        data: { revokeReason: 'no timestamp' },
      }),
      /user_role_bindings_revocation_chk/,
    );
  });

  await test('every existing User has a binding for users.role (backfill invariant)', async () => {
    const [row] = await prisma.$queryRaw<{ missing: bigint }[]>`
      SELECT count(*) AS missing FROM users u
       WHERE NOT EXISTS (SELECT 1 FROM user_role_bindings b WHERE b."userId" = u.id AND b.role = u.role)`;
    assert.equal(Number(row.missing), 0);
  });
}

async function statusTests(): Promise<void> {
  section('User status columns');

  await test('a status change stamps statusChangedAt and bumps version', async () => {
    const user = await mkUser('CUSTOMER');
    const before = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    assert.equal(before.version, 0);
    await new Promise((r) => setTimeout(r, 15));
    const after = await prisma.user.update({
      where: { id: user.id },
      data: { status: 'SUSPENDED' },
    });
    assert.equal(after.version, 1);
    assert.ok(after.statusChangedAt > before.statusChangedAt);
  });

  await test('a non-status update leaves version alone', async () => {
    const user = await mkUser('CUSTOMER');
    const updated = await prisma.user.update({
      where: { id: user.id },
      data: { firstName: 'Ana' },
    });
    assert.equal(updated.version, 0);
  });

  await test('actor and reason are kept when supplied, cleared when a system writer omits them', async () => {
    const admin = await mkUser('ADMIN');
    const user = await mkUser('CUSTOMER');
    const suspended = await prisma.user.update({
      where: { id: user.id },
      data: { status: 'SUSPENDED', statusReason: 'fraud review', statusChangedByUserId: admin.id },
    });
    assert.equal(suspended.statusReason, 'fraud review');
    assert.equal(suspended.statusChangedByUserId, admin.id);
    const system = await prisma.user.update({ where: { id: user.id }, data: { status: 'ACTIVE' } });
    assert.equal(system.statusReason, null);
    assert.equal(system.statusChangedByUserId, null);
    assert.equal(system.version, 2);
  });

  await test('DELETED_ANONYMIZED is a valid terminal status', async () => {
    const user = await mkUser('CUSTOMER');
    const done = await prisma.user.update({
      where: { id: user.id },
      data: { status: 'DELETED_ANONYMIZED', anonymizedAt: new Date() },
    });
    assert.equal(done.status, 'DELETED_ANONYMIZED');
  });
}

async function identityTests(): Promise<void> {
  section('DriverIdentity / CustomerIdentity');

  await test('driver and customer ids resolve from the account, both ways', async () => {
    const a = await mkDriver();
    const b = await mkDriver();
    assert.equal(await DriverIdentity.driverIdForUser(a.user.id), a.profile.id);
    assert.equal(
      await DriverIdentity.driverIdForUser('00000000-0000-0000-0000-000000000000'),
      null,
    );

    const byUser = await DriverIdentity.driverIdsForUsers([a.user.id, b.user.id, a.user.id]);
    assert.equal(byUser.size, 2);
    const byDriver = await DriverIdentity.userIdsForDrivers([a.driverId, b.driverId, 'nope']);
    assert.equal(byDriver.get(a.driverId), a.user.id);
    assert.equal(byDriver.size, 2);

    const customer = await mkUser('CUSTOMER');
    assert.equal(await CustomerIdentity.customerIdForUser(customer.id), null);
    const cp = await prisma.customerProfile.create({ data: { userId: customer.id } });
    assert.equal(await CustomerIdentity.customerIdForUser(customer.id), cp.id);
  });
}

/** What a pre-M1 instance wrote for a Driver: geo entry keyed by User.id plus heartbeat and location. */
const seedLegacyPresence = async (
  userId: string,
  options: { heartbeat?: boolean; location?: boolean } = {},
): Promise<void> => {
  const { heartbeat = true, location = true } = options;
  if (heartbeat) await redis.set(LegacyDispatchKeys.heartbeatKey(userId), '1', 'EX', 60);
  if (location) await redis.set(LegacyDispatchKeys.locationKey(userId), '{}', 'EX', 60);
  await redis.geoadd(LegacyDispatchKeys.geoKey, PICKUP.lng, PICKUP.lat, userId);
};

async function redisTests(): Promise<void> {
  section('Redis dispatch keys');

  await test('a location update writes DriverProfile.id keys and never the User.id', async () => {
    const d = await mkDriver();
    await RideService.updateDriverLocation(d.user.id, { lat: PICKUP.lat, lng: PICKUP.lng });
    assert.notEqual(await redis.zscore(ACTIVE_DRIVERS_GEO_KEY, d.profile.id), null);
    assert.equal(await redis.zscore(ACTIVE_DRIVERS_GEO_KEY, d.user.id), null);
    assert.equal(await redis.zscore(LegacyDispatchKeys.geoKey, d.user.id), null);
    assert.equal(await redis.exists(LegacyDispatchKeys.heartbeatKey(d.user.id)), 0);
    assert.equal(await redis.exists(driverHeartbeatKey(d.driverId)), 1);
  });

  await test('a location update for an account without a Driver profile writes nothing', async () => {
    const user = await mkUser('CUSTOMER');
    const before = await redis.zcard(ACTIVE_DRIVERS_GEO_KEY);
    await assert.rejects(
      RideService.updateDriverLocation(user.id, { lat: PICKUP.lat, lng: PICKUP.lng }),
    );
    assert.equal(await redis.zcard(ACTIVE_DRIVERS_GEO_KEY), before);
  });

  await test('discovery returns account ids for the eligibility service', async () => {
    const d = await mkDriver();
    await LocationService.updateDriverLocation(d.driverId, PICKUP.lng, PICKUP.lat);
    const candidates = await findDispatchCandidateUserIds(PICKUP.lng, PICKUP.lat, 5);
    assert.ok(candidates.includes(d.user.id));
    assert.ok(
      !candidates.includes(d.profile.id),
      'a DriverProfile.id is never handed on as an account id',
    );
  });

  await test('rollout: a pre-M1 entry (keyed by User.id) is still discovered, without duplicates', async () => {
    const legacy = await mkDriver();
    await seedLegacyPresence(legacy.user.id);

    const both = await mkDriver();
    await LocationService.updateDriverLocation(both.driverId, PICKUP.lng, PICKUP.lat);
    await seedLegacyPresence(both.user.id);

    const candidates = await findDispatchCandidateUserIds(PICKUP.lng, PICKUP.lat, 5);
    assert.ok(candidates.includes(legacy.user.id), 'legacy entry is discovered');
    assert.equal(candidates.filter((id) => id === both.user.id).length, 1, 'listed once');
    assert.equal(await hasDriverDispatchState(legacy.user.id), true);
  });

  await test('a legacy entry without a fresh heartbeat and location is pruned, not offered', async () => {
    const noBeat = await mkDriver();
    await seedLegacyPresence(noBeat.user.id, { heartbeat: false });
    const noLocation = await mkDriver();
    await seedLegacyPresence(noLocation.user.id, { location: false });
    const candidates = await findDispatchCandidateUserIds(PICKUP.lng, PICKUP.lat, 5);
    for (const d of [noBeat, noLocation]) {
      assert.ok(!candidates.includes(d.user.id));
      assert.equal(await redis.zscore(LegacyDispatchKeys.geoKey, d.user.id), null);
    }
  });

  await test('Part 14 discovery: candidates are DriverIds with distance, legacy entries are translated', async () => {
    const current = await mkDriver();
    await LocationService.updateDriverLocation(current.driverId, PICKUP.lng, PICKUP.lat);
    const legacy = await mkDriver();
    await seedLegacyPresence(legacy.user.id);
    const both = await mkDriver();
    await LocationService.updateDriverLocation(both.driverId, PICKUP.lng, PICKUP.lat);
    await seedLegacyPresence(both.user.id);
    const accountOnly = await mkUser('CUSTOMER');
    await seedLegacyPresence(accountOnly.id);

    const found = await searchDispatchCandidates(PICKUP.lng, PICKUP.lat, 5);
    const ids = found.map((entry) => entry.driverId as string);
    assert.ok(ids.includes(current.profile.id), 'current entry');
    assert.ok(ids.includes(legacy.profile.id), 'legacy entry translated to its DriverId');
    assert.equal(ids.filter((id) => id === both.profile.id).length, 1, 'listed once');
    assert.ok(
      !ids.includes(legacy.user.id) && !ids.includes(accountOnly.id),
      'no account ids leak out',
    );
    assert.ok(
      found.every(
        (entry) => Number.isFinite(entry.distanceKm) && entry.lat !== null && entry.lng !== null,
      ),
      'distance and coordinates are carried for ranking',
    );
  });

  await test('freshness and availability fall back to the pre-M1 keys during the rollout', async () => {
    const d = await mkDriver();
    assert.equal(await hasFreshDriverLocation(d.driverId, d.user.id), false);
    assert.equal(await isDriverMarkedAvailable(d.driverId, d.user.id), false);
    await seedLegacyPresence(d.user.id);
    await redis.set(LegacyDispatchKeys.availabilityKey(d.user.id), '1', 'EX', 60);
    assert.equal(await hasFreshDriverLocation(d.driverId, d.user.id), true);
    assert.equal(await isDriverMarkedAvailable(d.driverId, d.user.id), true);
    await clearDriverDispatchState(d.user.id);
    assert.equal(await hasFreshDriverLocation(d.driverId, d.user.id), false);
    assert.equal(await isDriverMarkedAvailable(d.driverId, d.user.id), false);
  });

  await test('clearing a Driver also drops the offer markers Part 14 keys by DriverProfile.id', async () => {
    const d = await mkDriver();
    await LocationService.updateDriverLocation(d.driverId, PICKUP.lng, PICKUP.lat);
    await DispatchRedis.setOffer(
      'offer-m1',
      d.profile.id,
      { rideId: 'ride-m1', expiresAt: 'x' },
      60,
    );
    assert.equal(await redis.exists(DispatchKeys.offer('offer-m1')), 1);
    // The account id (not the DriverProfile.id) is what the eligibility paths hold.
    const removed = await clearDriverDispatchState(d.user.id);
    assert.equal(removed.removedOfferCount, 1);
    assert.equal(await redis.exists(DispatchKeys.offer('offer-m1')), 0);
    assert.equal(await redis.exists(DispatchKeys.driverOffer(d.profile.id)), 0);
    assert.equal(await redis.exists(driverLocationKey(d.driverId)), 0);
  });

  await test('clearing a Driver removes the new and the pre-M1 keys, and is idempotent', async () => {
    const d = await mkDriver();
    await LocationService.updateDriverLocation(d.driverId, PICKUP.lng, PICKUP.lat);
    await markDriverAvailable(d.user.id);
    await redis.set(LegacyDispatchKeys.availabilityKey(d.user.id), '1', 'EX', 60);
    await redis.geoadd(LegacyDispatchKeys.geoKey, PICKUP.lng, PICKUP.lat, d.user.id);
    assert.equal(await redis.exists(driverAvailabilityKey(d.driverId)), 1);

    const first = await clearDriverDispatchState(d.user.id);
    assert.equal(first.removedLocation, true);
    assert.equal(first.removedAvailability, true);
    assert.equal(await hasDriverDispatchState(d.user.id), false);
    assert.equal(await redis.exists(driverAvailabilityKey(d.driverId)), 0);
    assert.equal(await redis.zscore(ACTIVE_DRIVERS_GEO_KEY, d.profile.id), null);

    const second = await clearDriverDispatchState(d.user.id);
    assert.equal(second.removedLocation, false);
    assert.equal(second.removedAvailability, false);
  });

  await test('an account without a Driver profile can be cleared and marked without error', async () => {
    const user = await mkUser('CUSTOMER');
    await markDriverAvailable(user.id);
    const result = await clearDriverDispatchState(user.id);
    assert.equal(result.removedLocation, false);
    assert.equal(await hasDriverDispatchState(user.id), false);
  });
}

async function run(): Promise<void> {
  try {
    await roleBindingTests();
    await statusTests();
    await identityTests();
    await redisTests();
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
    console.error('\n❌ Identity contract tests could not run:', err);
    process.exit(1);
  });
