// Local-only guard first: a throwaway local database, a local Redis (DB 14), and no real e-mail,
// SMS, storage or push. Run it with `npm run test:kyc-suspension` against a throwaway database only.
import './helpers/isolated-redis-db';
import { network } from './helpers/local-only-env';
import assert from 'node:assert/strict';
import prisma from '../src/config/db';
import { redis } from '../src/utils/redis';
import { KycService } from '../src/modules/kyc/kyc.service';
import { UserService } from '../src/modules/user/user.service';
import { EligibilityService } from '../src/modules/driver/eligibility.service';
import { BadRequestError, ConflictError } from '../src/utils/errors';
import {
  cleanup,
  expectStanding,
  holdingUserLock,
  liveSessions,
  mkDriver,
  mkSession,
  mkUser,
  readDriver,
  runner,
  sleep,
  type DriverFixtureOptions,
} from './helpers/kyc-fixtures';
import { asAdmin } from './helpers/admin-actor';

/**
 * Suspend, block, unblock and reactivate a Driver. A suspension records the standing it found, under
 * the lock; an unblock restores exactly that; a Driver is never restored to ACTIVE unless KYC and the
 * document are both APPROVED; and a record that is missing or ambiguous is reported, not guessed.
 */

const { section, test, finish } = runner();

const APPROVED: DriverFixtureOptions = {
  userStatus: 'ACTIVE',
  kycStatus: 'APPROVED',
  documentStatus: 'APPROVED',
  isAvailable: true,
};
const REJECTED: DriverFixtureOptions = {
  userStatus: 'PENDING_VERIFICATION',
  kycStatus: 'REJECTED',
  documentStatus: 'REJECTED',
  rejectionReason: 'Not acceptable',
};
const PENDING: DriverFixtureOptions = {
  userStatus: 'PENDING_VERIFICATION',
  kycStatus: 'UNDER_REVIEW',
  documentStatus: 'PENDING',
};
/** A suspension recorded by the code before this change: nothing remembered about KYC or document. */
const LEGACY_SUSPENDED: DriverFixtureOptions = {
  userStatus: 'SUSPENDED',
  previousStatus: null,
  kycStatus: 'SUSPENDED',
  previousKycStatus: null,
  documentStatus: 'SUSPENDED',
  previousDocumentStatus: null,
};

async function main(): Promise<void> {
  const admin = await mkUser('ADMIN');

  const setStatus = (userId: string, status: 'ACTIVE' | 'SUSPENDED' | 'DEACTIVATED') =>
    UserService.updateUserStatus(asAdmin(admin.id), userId, { status, reason: 'Test status change' });

  section('Block then unblock restores exactly what the driver was');

  for (const [label, options, expected] of [
    ['approved', APPROVED, 'ACTIVE/APPROVED/APPROVED'],
    ['rejected', REJECTED, 'PENDING_VERIFICATION/REJECTED/REJECTED'],
    ['pending', PENDING, 'PENDING_VERIFICATION/UNDER_REVIEW/PENDING'],
  ] as const) {
    await test(`${label}: block records the standing, unblock restores it and clears the record`, async () => {
      const d = await mkDriver(options);
      await mkSession(d.user.id);
      const blocked = await KycService.blockUser(asAdmin(admin.id), d.user.id, { reason: 'Test review' });
      assert.equal(blocked.status, 'SUSPENDED');
      const suspended = await readDriver(d.user.id);
      assert.deepEqual(
        [suspended.user, suspended.kyc, suspended.document],
        ['SUSPENDED', 'SUSPENDED', 'SUSPENDED'],
      );
      assert.equal(suspended.previousUser, options.userStatus);
      assert.equal(suspended.previousKyc, options.kycStatus);
      assert.equal(suspended.previousDocument, options.documentStatus);
      assert.equal(suspended.isAvailable, false);
      assert.equal(await liveSessions(d.user.id), 0, 'blocking revokes sessions');

      const unblocked = await KycService.unblockUser(asAdmin(admin.id), d.user.id, { reason: 'Test review' });
      assert.equal(unblocked.status, expected.split('/')[0]);
      assert.equal('reconciliationRequired' in unblocked, false, 'a clean restore is not flagged');
      await expectStanding(d.user.id, expected);
      const restored = await readDriver(d.user.id);
      assert.deepEqual(
        [restored.previousUser, restored.previousKyc, restored.previousDocument],
        [null, null, null],
      );
    });
  }

  await test('a restored approved driver stays offline until they choose to go online', async () => {
    const d = await mkDriver(APPROVED);
    await KycService.blockUser(asAdmin(admin.id), d.user.id, { reason: 'Test review' });
    await KycService.unblockUser(asAdmin(admin.id), d.user.id, { reason: 'Test review' });
    assert.equal((await readDriver(d.user.id)).isAvailable, false);
  });

  await test('a driver with no documents can be blocked and unblocked', async () => {
    const d = await mkDriver({ documentStatus: null });
    await KycService.blockUser(asAdmin(admin.id), d.user.id, { reason: 'Test review' });
    await KycService.unblockUser(asAdmin(admin.id), d.user.id, { reason: 'Test review' });
    await expectStanding(d.user.id, 'PENDING_VERIFICATION/NOT_SUBMITTED/none');
  });

  await test('block refuses an account that is already blocked, and unblock one that is not', async () => {
    const d = await mkDriver(APPROVED);
    await assert.rejects(KycService.unblockUser(asAdmin(admin.id), d.user.id, { reason: 'Test review' }), /not currently blocked/);
    await KycService.blockUser(asAdmin(admin.id), d.user.id, { reason: 'Test review' });
    await assert.rejects(KycService.blockUser(asAdmin(admin.id), d.user.id, { reason: 'Test review' }), /already blocked/);
  });

  section('Suspension through the document review route records the same standing');

  for (const decision of ['SUSPENDED', 'TEMPORARILY_BLOCKED'] as const) {
    await test(`reviewing ${decision} and then unblocking restores an approved driver (no more PENDING_DOCS downgrade)`, async () => {
      const d = await mkDriver(APPROVED);
      await mkSession(d.user.id);
      await KycService.reviewDocument(
        d.documentId!,
        { verificationStatus: decision, rejectionReason: 'Under investigation' },
        asAdmin(admin.id),
      );
      const suspended = await readDriver(d.user.id);
      assert.deepEqual(
        [suspended.user, suspended.kyc, suspended.document],
        ['SUSPENDED', 'SUSPENDED', decision],
      );
      assert.deepEqual(
        [suspended.previousUser, suspended.previousKyc, suspended.previousDocument],
        ['ACTIVE', 'APPROVED', 'APPROVED'],
      );
      assert.equal(await liveSessions(d.user.id), 0);

      await KycService.unblockUser(asAdmin(admin.id), d.user.id, { reason: 'Test review' });
      await expectStanding(d.user.id, 'ACTIVE/APPROVED/APPROVED');
      assert.equal(
        (await readDriver(d.user.id)).rejectionReason,
        null,
        'a restored approval does not keep the suspension reason',
      );
    });
  }

  await test('the snapshot comes from a read under the lock, not from before it', async () => {
    const d = await mkDriver(APPROVED);
    let block!: Promise<unknown>;
    await holdingUserLock(
      d.user.id,
      async () => {
        block = KycService.blockUser(asAdmin(admin.id), d.user.id, { reason: 'Test review' });
        await sleep(600);
      },
      async (tx) => {
        // The driver is rejected while the block waits for the lock.
        await tx.driverProfile.update({
          where: { id: d.profileId },
          data: { kycStatus: 'REJECTED' },
        });
        await tx.driverDocument.update({
          where: { id: d.documentId! },
          data: { verificationStatus: 'REJECTED' },
        });
        await tx.user.update({
          where: { id: d.user.id },
          data: { status: 'PENDING_VERIFICATION' },
        });
      },
    );
    await block;
    const suspended = await readDriver(d.user.id);
    assert.deepEqual(
      [suspended.previousUser, suspended.previousKyc, suspended.previousDocument],
      ['PENDING_VERIFICATION', 'REJECTED', 'REJECTED'],
      'the stale APPROVED state must not be recorded',
    );
    await KycService.unblockUser(asAdmin(admin.id), d.user.id, { reason: 'Test review' });
    await expectStanding(d.user.id, 'PENDING_VERIFICATION/REJECTED/REJECTED');
  });

  await test('two administrators blocking at once: one block, one refusal, a correct record', async () => {
    const d = await mkDriver(APPROVED);
    const results = await Promise.allSettled([
      KycService.blockUser(asAdmin(admin.id), d.user.id, { reason: 'Test review' }),
      KycService.blockUser(asAdmin(admin.id), d.user.id, { reason: 'Test review' }),
    ]);
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    const refused = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    assert.ok(
      refused.reason instanceof BadRequestError && /already blocked/.test(refused.reason.message),
    );
    const suspended = await readDriver(d.user.id);
    assert.equal(
      suspended.previousUser,
      'ACTIVE',
      'the suspended state is never recorded as the one to restore',
    );
    assert.equal(suspended.previousKyc, 'APPROVED');
    await KycService.unblockUser(asAdmin(admin.id), d.user.id, { reason: 'Test review' });
    await expectStanding(d.user.id, 'ACTIVE/APPROVED/APPROVED');
  });

  await test('a review racing with a suspension never lifts it', async () => {
    const d = await mkDriver(PENDING);
    let accept!: Promise<unknown>;
    await holdingUserLock(
      d.user.id,
      async () => {
        accept = KycService.acceptUser(asAdmin(admin.id), d.user.id, { reason: 'Test review' }).then(
          (value) => ({ ok: value }),
          (error: unknown) => ({ error }),
        );
        await sleep(600);
      },
      async (tx) => {
        await tx.user.update({
          where: { id: d.user.id },
          data: { status: 'SUSPENDED', previousStatus: 'PENDING_VERIFICATION' },
        });
      },
    );
    const outcome = (await accept) as { ok?: unknown; error?: unknown };
    assert.ok(outcome.error instanceof ConflictError, 'the approval is refused');
    assert.equal((await readDriver(d.user.id)).user, 'SUSPENDED');
    assert.equal((await readDriver(d.user.id)).document, 'PENDING');
  });

  section('A missing or ambiguous record is reported, never guessed');

  await test('a legacy suspension with no record returns to review, flagged, never approved', async () => {
    const d = await mkDriver(LEGACY_SUSPENDED);
    const result = await KycService.unblockUser(asAdmin(admin.id), d.user.id, { reason: 'Test review' });
    assert.equal(result.status, 'PENDING_VERIFICATION');
    assert.equal(result.reconciliationRequired, true);
    assert.match(result.note ?? '', /approved again/);
    await expectStanding(d.user.id, 'PENDING_VERIFICATION/UNDER_REVIEW/PENDING');
  });

  await test('an ambiguous TEMPORARILY_BLOCKED document with no record is flagged the same way', async () => {
    const d = await mkDriver({ ...LEGACY_SUSPENDED, documentStatus: 'TEMPORARILY_BLOCKED' });
    const result = await KycService.unblockUser(asAdmin(admin.id), d.user.id, { reason: 'Test review' });
    assert.equal(result.reconciliationRequired, true);
    await expectStanding(d.user.id, 'PENDING_VERIFICATION/UNDER_REVIEW/PENDING');
  });

  await test('an account standing alone is not enough: it is not restored to ACTIVE', async () => {
    const d = await mkDriver({ ...LEGACY_SUSPENDED, previousStatus: 'ACTIVE' });
    const result = await KycService.unblockUser(asAdmin(admin.id), d.user.id, { reason: 'Test review' });
    assert.equal(result.reconciliationRequired, true);
    assert.notEqual(result.status, 'ACTIVE');
    assert.notEqual((await readDriver(d.user.id)).kyc, 'APPROVED');
  });

  await test('a flagged driver still cannot be dispatched: the eligibility service is unchanged', async () => {
    const d = await mkDriver(LEGACY_SUSPENDED);
    await KycService.unblockUser(asAdmin(admin.id), d.user.id, { reason: 'Test review' });
    const eligibility = await EligibilityService.evaluateOne(prisma, d.user.id);
    assert.equal(eligibility.eligible, false);
    const codes = eligibility.reasons.map((r) => r.code);
    assert.ok(codes.includes('KYC_NOT_APPROVED'), `reasons: ${codes.join(', ')}`);
  });

  await test('a document suspended while the account is not is not changed by a review', async () => {
    const d = await mkDriver({ ...PENDING, documentStatus: 'TEMPORARILY_BLOCKED' });
    await assert.rejects(KycService.acceptUser(asAdmin(admin.id), d.user.id, { reason: 'Test review' }), ConflictError);
    await expectStanding(d.user.id, 'PENDING_VERIFICATION/UNDER_REVIEW/TEMPORARILY_BLOCKED');
  });

  section('The admin status route and the KYC routes share one restore rule');

  await test('status-route suspension then KYC unblock keeps an approved driver approved (no downgrade)', async () => {
    const d = await mkDriver(APPROVED);
    await setStatus(d.user.id, 'SUSPENDED');
    const suspended = await readDriver(d.user.id);
    assert.deepEqual(
      [suspended.user, suspended.kyc, suspended.document],
      ['SUSPENDED', 'APPROVED', 'APPROVED'],
    );
    assert.equal(suspended.isAvailable, false);
    await KycService.unblockUser(asAdmin(admin.id), d.user.id, { reason: 'Test review' });
    await expectStanding(d.user.id, 'ACTIVE/APPROVED/APPROVED');
  });

  await test('KYC block then status-route reactivation restores KYC and document too', async () => {
    const d = await mkDriver(APPROVED);
    await KycService.blockUser(asAdmin(admin.id), d.user.id, { reason: 'Test review' });
    const result = await setStatus(d.user.id, 'ACTIVE');
    assert.equal(result.status, 'ACTIVE');
    const state = await readDriver(d.user.id);
    assert.deepEqual([state.user, state.kyc, state.document], ['ACTIVE', 'APPROVED', 'APPROVED']);
    assert.deepEqual(
      [state.previousUser, state.previousKyc, state.previousDocument],
      [null, null, null],
    );
  });

  await test('status-route suspend and reactivate of an approved driver round-trips', async () => {
    const d = await mkDriver(APPROVED);
    await mkSession(d.user.id);
    await setStatus(d.user.id, 'SUSPENDED');
    assert.equal(await liveSessions(d.user.id), 0);
    await setStatus(d.user.id, 'ACTIVE');
    await expectStanding(d.user.id, 'ACTIVE/APPROVED/APPROVED');
  });

  await test('reactivating a deactivated driver whose KYC is not approved does not make it ACTIVE', async () => {
    const d = await mkDriver({ ...REJECTED, userStatus: 'DEACTIVATED', previousStatus: 'ACTIVE' });
    const result = await setStatus(d.user.id, 'ACTIVE');
    assert.equal(result.status, 'PENDING_VERIFICATION');
    await expectStanding(d.user.id, 'PENDING_VERIFICATION/REJECTED/REJECTED');
  });

  await test('the invariant also holds when a stale record says ACTIVE but KYC never was approved', async () => {
    const d = await mkDriver({
      userStatus: 'SUSPENDED',
      previousStatus: 'ACTIVE',
      kycStatus: 'SUSPENDED',
      previousKycStatus: 'PENDING_DOCS',
      documentStatus: 'SUSPENDED',
      previousDocumentStatus: 'PENDING',
    });
    const viaStatusRoute = await setStatus(d.user.id, 'ACTIVE');
    assert.equal(viaStatusRoute.status, 'PENDING_VERIFICATION');
    await expectStanding(d.user.id, 'PENDING_VERIFICATION/PENDING_DOCS/PENDING');
  });

  await test('status-route reactivation of a legacy suspension with no record goes back to review', async () => {
    const d = await mkDriver(LEGACY_SUSPENDED);
    const result = await setStatus(d.user.id, 'ACTIVE');
    assert.equal(result.status, 'PENDING_VERIFICATION');
    await expectStanding(d.user.id, 'PENDING_VERIFICATION/UNDER_REVIEW/PENDING');
  });

  await test('deactivation after a KYC block keeps the record, and reactivation restores from it', async () => {
    const d = await mkDriver(APPROVED);
    await KycService.blockUser(asAdmin(admin.id), d.user.id, { reason: 'Test review' });
    await setStatus(d.user.id, 'DEACTIVATED');
    const deactivated = await readDriver(d.user.id);
    assert.equal(deactivated.user, 'DEACTIVATED');
    assert.equal(deactivated.previousUser, 'ACTIVE', 'the record survives the deactivation');
    await setStatus(d.user.id, 'ACTIVE');
    await expectStanding(d.user.id, 'ACTIVE/APPROVED/APPROVED');
  });

  await test('a KYC suspension layered on a status-route suspension is restored by unblock', async () => {
    const d = await mkDriver(APPROVED);
    await setStatus(d.user.id, 'SUSPENDED');
    await KycService.reviewDocument(
      d.documentId!,
      { verificationStatus: 'SUSPENDED', rejectionReason: 'Under investigation' },
      asAdmin(admin.id),
    );
    const layered = await readDriver(d.user.id);
    assert.deepEqual([layered.kyc, layered.document], ['SUSPENDED', 'SUSPENDED']);
    assert.equal(layered.previousUser, 'ACTIVE');
    assert.equal(layered.previousKyc, 'APPROVED');
    await KycService.unblockUser(asAdmin(admin.id), d.user.id, { reason: 'Test review' });
    await expectStanding(d.user.id, 'ACTIVE/APPROVED/APPROVED');
  });

  await test('only a suspended or deactivated account can be reactivated', async () => {
    const d = await mkDriver(APPROVED);
    await assert.rejects(setStatus(d.user.id, 'ACTIVE'), /already ACTIVE/);
  });

  section('Operator account restoration is unchanged by the admin status route');

  await test('an Operator is suspended and reactivated by the status route exactly as before', async () => {
    const operator = await mkUser('TVDE_OPERATOR', 'ACTIVE');
    await setStatus(operator.id, 'SUSPENDED');
    const suspended = await prisma.user.findUniqueOrThrow({ where: { id: operator.id } });
    assert.deepEqual([suspended.status, suspended.previousStatus], ['SUSPENDED', 'ACTIVE']);
    const result = await setStatus(operator.id, 'ACTIVE');
    assert.equal(result.status, 'ACTIVE');
    const restored = await prisma.user.findUniqueOrThrow({ where: { id: operator.id } });
    assert.deepEqual([restored.status, restored.previousStatus], ['ACTIVE', null]);
  });

  assert.equal(network.blockedRequests, 0, 'no outgoing HTTP call was attempted');
  assert.equal(network.blockedPushes, 0, 'no push was attempted');
}

main()
  .catch((err) => {
    console.error('❌ KYC suspension tests could not run:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await cleanup();
    await prisma.$disconnect();
    redis.disconnect();
    process.exit(process.exitCode ?? finish());
  });
