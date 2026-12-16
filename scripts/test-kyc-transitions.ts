// Local-only guard first: a throwaway local database, a local Redis (DB 14), and no real e-mail,
// SMS, storage or push. Run it with `npm run test:kyc-transitions` against a throwaway database only.
import './helpers/isolated-redis-db';
import { network } from './helpers/local-only-env';
import assert from 'node:assert/strict';
import prisma from '../src/config/db';
import { redis } from '../src/utils/redis';
import { KycService } from '../src/modules/kyc/kyc.service';
import { KycValidation } from '../src/modules/kyc/kyc.validation';
import { BadRequestError, ConflictError } from '../src/utils/errors';
import {
  capturingLog,
  cleanup,
  expectStanding,
  holdingUserLock,
  liveSessions,
  mkAdmin,
  mkDriver,
  mkOperator,
  mkSession,
  readDriver,
  runner,
  sleep,
  validDocuments,
} from './helpers/kyc-fixtures';
import { REQUIRED_ONBOARDING_DOCUMENT_TYPES } from '../src/modules/operator/operator.constant';
import { asAdmin } from './helpers/admin-actor';

/**
 * The canonical Driver KYC transition, reached through every existing route. Each route keeps its
 * own contract (response shape, messages) and shares one set of rules.
 */

const { section, test, finish } = runner();

const notificationCount = (userId: string): Promise<number> =>
  prisma.notification.count({ where: { userId } });

async function main(): Promise<void> {
  const admin = await mkAdmin();

  section('Valid approval, through every route');

  await test('accept-user approves a pending driver: ACTIVE, APPROVED, APPROVED, reviewed', async () => {
    const d = await mkDriver();
    const before = new Date();
    const result = await KycService.acceptUser(asAdmin(admin.id), d.user.id, { reason: 'Test review' });
    assert.deepEqual(result, {
      message: 'Driver KYC approved successfully',
      userId: d.user.id,
      role: 'DRIVER',
      status: 'ACTIVE',
    });
    await expectStanding(d.user.id, 'ACTIVE/APPROVED/APPROVED');
    const state = await readDriver(d.user.id);
    assert.ok(state.reviewedAt && state.reviewedAt >= before, 'reviewedAt is stamped');
    assert.equal(state.rejectionReason, null);
    assert.deepEqual(
      [state.previousUser, state.previousKyc, state.previousDocument],
      [null, null, null],
    );
  });

  await test('PATCH /kyc/documents/:id/review approves and returns the document', async () => {
    const d = await mkDriver();
    const doc = await KycService.reviewDocument(
      d.documentId!,
      { verificationStatus: 'APPROVED' },
      asAdmin(admin.id),
    );
    assert.equal(doc.id, d.documentId);
    assert.equal(doc.verificationStatus, 'APPROVED');
    await expectStanding(d.user.id, 'ACTIVE/APPROVED/APPROVED');
  });

  await test('PATCH /kyc/profiles/:id/review approves and returns document and profile', async () => {
    const d = await mkDriver();
    const result = await KycService.reviewDriverKyc(
      d.profileId,
      { kycStatus: 'APPROVED' },
      asAdmin(admin.id),
    );
    assert.equal(result.document.verificationStatus, 'APPROVED');
    assert.equal(result.profile.kycStatus, 'APPROVED');
    assert.equal(result.profile.user!.status, 'ACTIVE');
    await expectStanding(d.user.id, 'ACTIVE/APPROVED/APPROVED');
  });

  section('Valid rejection, through every route');

  await test('reject-user rejects: PENDING_VERIFICATION, REJECTED, REJECTED, reason stored, offline', async () => {
    const d = await mkDriver({ isAvailable: true });
    const result = await KycService.rejectUser(asAdmin(admin.id), d.user.id, {
      rejectionReason: 'The licence photo is unreadable',
    });
    assert.deepEqual(result, {
      message: 'Driver KYC rejected successfully',
      userId: d.user.id,
      role: 'DRIVER',
      status: 'PENDING_VERIFICATION',
    });
    await expectStanding(d.user.id, 'PENDING_VERIFICATION/REJECTED/REJECTED');
    const state = await readDriver(d.user.id);
    assert.equal(state.rejectionReason, 'The licence photo is unreadable');
    assert.equal(state.isAvailable, false);
    assert.ok(state.reviewedAt);
  });

  await test('the document review route rejects the same way', async () => {
    const d = await mkDriver({ isAvailable: true });
    await KycService.reviewDocument(
      d.documentId!,
      { verificationStatus: 'REJECTED', rejectionReason: 'The licence photo is unreadable' },
      asAdmin(admin.id),
    );
    await expectStanding(d.user.id, 'PENDING_VERIFICATION/REJECTED/REJECTED');
    assert.equal((await readDriver(d.user.id)).isAvailable, false);
  });

  await test('every route revokes sessions on rejection, and none on approval', async () => {
    for (const reject of [
      (d: Awaited<ReturnType<typeof mkDriver>>) =>
        KycService.rejectUser(asAdmin(admin.id), d.user.id, { rejectionReason: 'Not acceptable' }),
      (d: Awaited<ReturnType<typeof mkDriver>>) =>
        KycService.reviewDocument(
          d.documentId!,
          { verificationStatus: 'REJECTED', rejectionReason: 'Not acceptable' },
          asAdmin(admin.id),
        ),
      (d: Awaited<ReturnType<typeof mkDriver>>) =>
        KycService.reviewDriverKyc(
          d.profileId,
          { kycStatus: 'REJECTED', rejectionReason: 'Not acceptable' },
          asAdmin(admin.id),
        ),
    ]) {
      const d = await mkDriver();
      await mkSession(d.user.id);
      assert.equal(await liveSessions(d.user.id), 1);
      await reject(d);
      assert.equal(await liveSessions(d.user.id), 0, 'rejection revokes the sessions');
    }
    for (const approve of [
      (d: Awaited<ReturnType<typeof mkDriver>>) => KycService.acceptUser(asAdmin(admin.id), d.user.id, { reason: 'Test review' }),
      (d: Awaited<ReturnType<typeof mkDriver>>) =>
        KycService.reviewDocument(d.documentId!, { verificationStatus: 'APPROVED' }, asAdmin(admin.id)),
    ]) {
      const d = await mkDriver();
      await mkSession(d.user.id);
      await approve(d);
      assert.equal(await liveSessions(d.user.id), 1, 'approval leaves the sessions alone');
    }
  });

  section('A rejected driver cannot be approved by an overwrite');

  await test('no route approves a rejected submission, and nothing is changed', async () => {
    const d = await mkDriver({
      kycStatus: 'REJECTED',
      documentStatus: 'REJECTED',
      rejectionReason: 'Not acceptable',
    });
    await assert.rejects(KycService.acceptUser(asAdmin(admin.id), d.user.id, { reason: 'Test review' }), ConflictError);
    await assert.rejects(
      KycService.reviewDocument(d.documentId!, { verificationStatus: 'APPROVED' }, asAdmin(admin.id)),
      ConflictError,
    );
    await assert.rejects(
      KycService.reviewDriverKyc(d.profileId, { kycStatus: 'APPROVED' }, asAdmin(admin.id)),
      ConflictError,
    );
    await assert.rejects(
      KycService.applyKycDecision({
        driverProfileId: d.profileId,
        userId: d.user.id,
        decision: 'APPROVED',
        actor: asAdmin(admin.id),
      }),
      ConflictError,
    );
    await expectStanding(d.user.id, 'PENDING_VERIFICATION/REJECTED/REJECTED');
    assert.equal((await readDriver(d.user.id)).rejectionReason, 'Not acceptable');
  });

  await test('after the driver submits corrected documents it can be approved', async () => {
    const d = await mkDriver({ kycStatus: 'REJECTED', documentStatus: 'REJECTED' });
    await KycService.submitAllDocuments(d.user.id, validDocuments('resubmit'));
    await expectStanding(d.user.id, 'PENDING_VERIFICATION/UNDER_REVIEW/PENDING');
    await KycService.acceptUser(asAdmin(admin.id), d.user.id, { reason: 'Test review' });
    await expectStanding(d.user.id, 'ACTIVE/APPROVED/APPROVED');
  });

  section('Re-approval does not take an approved driver offline');

  await test('approving an approved, online driver again keeps it online, with no new notice or logout', async () => {
    const d = await mkDriver({
      userStatus: 'ACTIVE',
      kycStatus: 'APPROVED',
      documentStatus: 'APPROVED',
      isAvailable: true,
      resumeOnlineAfterRide: true,
    });
    await mkSession(d.user.id);
    const notices = await notificationCount(d.user.id);

    const viaAccept = await KycService.acceptUser(asAdmin(admin.id), d.user.id, { reason: 'Test review' });
    assert.equal(viaAccept.status, 'ACTIVE');
    const viaProfile = await KycService.reviewDriverKyc(
      d.profileId,
      { kycStatus: 'APPROVED' },
      asAdmin(admin.id),
    );
    assert.equal(viaProfile.profile.isAvailable, true);

    const state = await readDriver(d.user.id);
    assert.equal(state.isAvailable, true, 'still online');
    assert.equal(state.resumeOnlineAfterRide, true);
    assert.equal(await liveSessions(d.user.id), 1, 'still signed in');
    await sleep(300);
    assert.equal(await notificationCount(d.user.id), notices, 'no repeat notification');
  });

  await test('the document review route keeps its contract: approving an approved set is a 400', async () => {
    const d = await mkDriver({
      userStatus: 'ACTIVE',
      kycStatus: 'APPROVED',
      documentStatus: 'APPROVED',
    });
    await assert.rejects(
      KycService.reviewDocument(d.documentId!, { verificationStatus: 'APPROVED' }, asAdmin(admin.id)),
      (err: unknown) => err instanceof BadRequestError && /already APPROVED/.test(err.message),
    );
  });

  section('Invalid or stale transitions fail safely');

  await test('a driver with no documents cannot be approved or rejected', async () => {
    const d = await mkDriver({ documentStatus: null });
    await assert.rejects(KycService.acceptUser(asAdmin(admin.id), d.user.id, { reason: 'Test review' }), BadRequestError);
    await assert.rejects(
      KycService.rejectUser(asAdmin(admin.id), d.user.id, { rejectionReason: 'Not acceptable' }),
      BadRequestError,
    );
    await assert.rejects(
      KycService.reviewDriverKyc(d.profileId, { kycStatus: 'APPROVED' }, asAdmin(admin.id)),
      BadRequestError,
    );
    await expectStanding(d.user.id, 'PENDING_VERIFICATION/NOT_SUBMITTED/none');
  });

  await test('a suspended or deactivated driver is not changed by any review route', async () => {
    for (const userStatus of ['SUSPENDED', 'DEACTIVATED'] as const) {
      const d = await mkDriver({ userStatus, previousStatus: 'ACTIVE' });
      await assert.rejects(KycService.acceptUser(asAdmin(admin.id), d.user.id, { reason: 'Test review' }), /Cannot approve/);
      await assert.rejects(
        KycService.rejectUser(asAdmin(admin.id), d.user.id, { rejectionReason: 'Not acceptable' }),
        /Cannot reject/,
      );
      await assert.rejects(
        KycService.reviewDocument(
          d.documentId!,
          { verificationStatus: 'REJECTED', rejectionReason: 'Not acceptable' },
          asAdmin(admin.id),
        ),
        ConflictError,
      );
      assert.equal((await readDriver(d.user.id)).user, userStatus);
    }
  });

  await test('an unknown document or profile is a 404', async () => {
    await assert.rejects(
      KycService.reviewDocument('00000000-0000-4000-8000-000000000000', {
        verificationStatus: 'APPROVED',
      }, asAdmin(admin.id)),
      /not found/i,
    );
    await assert.rejects(
      KycService.reviewDriverKyc('00000000-0000-4000-8000-000000000000', { kycStatus: 'APPROVED' }, asAdmin(admin.id)),
      /not found/i,
    );
  });

  await test('a decision on a document set that changed while the admin waited is judged on the new state', async () => {
    const d = await mkDriver();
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
        // Another administrator's rejection commits first.
        await tx.driverDocument.update({
          where: { id: d.documentId! },
          data: { verificationStatus: 'REJECTED', rejectionReason: 'Rejected meanwhile' },
        });
        await tx.driverProfile.update({
          where: { id: d.profileId },
          data: { kycStatus: 'REJECTED' },
        });
      },
    );
    const outcome = (await accept) as { ok?: unknown; error?: unknown };
    assert.ok(outcome.error instanceof ConflictError, 'the approval is refused, not applied');
    await expectStanding(d.user.id, 'PENDING_VERIFICATION/REJECTED/REJECTED');
    assert.equal((await readDriver(d.user.id)).rejectionReason, 'Rejected meanwhile');
  });

  section('Reviewer and timestamp');

  await test('every route records when, and logs who decided', async () => {
    const actions: Array<[string, (d: Awaited<ReturnType<typeof mkDriver>>) => Promise<unknown>]> =
      [
        ['accept-user', (d) => KycService.acceptUser(asAdmin(admin.id), d.user.id, { reason: 'Test review' })],
        [
          'reject-user',
          (d) => KycService.rejectUser(asAdmin(admin.id), d.user.id, { rejectionReason: 'Not acceptable' }),
        ],
        [
          'review',
          (d) =>
            KycService.reviewDocument(d.documentId!, { verificationStatus: 'APPROVED' }, asAdmin(admin.id)),
        ],
        [
          'review',
          (d) => KycService.reviewDriverKyc(d.profileId, { kycStatus: 'APPROVED' }, asAdmin(admin.id)),
        ],
      ];
    for (const [source, act] of actions) {
      const d = await mkDriver();
      const before = new Date();
      const { lines } = await capturingLog(() => act(d));
      const line = lines.find((l) => l.startsWith('[kyc] driver'));
      assert.ok(line, `${source}: no audit line`);
      assert.ok(line.includes(`reviewer=${admin.id}`), `${source}: reviewer missing: ${line}`);
      assert.ok(line.includes(`user=${d.user.id}`), `${source}: user missing`);
      assert.ok(line.includes(`source=${source}`), `${source}: source missing: ${line}`);
      const state = await readDriver(d.user.id);
      assert.ok(
        state.reviewedAt && state.reviewedAt >= before,
        `${source}: reviewedAt not stamped`,
      );
    }
  });

  await test('the audit line carries ids only: no reason text or address', async () => {
    const d = await mkDriver();
    const { lines } = await capturingLog(() =>
      KycService.rejectUser(asAdmin(admin.id), d.user.id, { rejectionReason: 'Secret reason text' }),
    );
    const line = lines.find((l) => l.startsWith('[kyc] driver'))!;
    assert.ok(!line.includes('Secret reason text'));
    assert.ok(!line.includes('@'));
  });

  section('Rejection reasons are validated the same way on every route');

  await test('one reason rule: trimmed, 5 to 500 characters, on all three routes', async () => {
    const reject = (reason: string) => [
      KycValidation.reviewDocument.body.safeParse({
        verificationStatus: 'REJECTED',
        rejectionReason: reason,
      }).success,
      KycValidation.reviewProfile.body.safeParse({ kycStatus: 'REJECTED', rejectionReason: reason })
        .success,
      KycValidation.rejectUser.body.safeParse({ rejectionReason: reason }).success,
    ];
    assert.deepEqual(reject('too'), [false, false, false]);
    assert.deepEqual(reject('      '), [false, false, false]);
    assert.deepEqual(reject(' bad '), [false, false, false], 'trimmed to 3 characters');
    assert.deepEqual(reject('Unreadable photo'), [true, true, true]);
    assert.deepEqual(reject('x'.repeat(501)), [false, false, false]);
    assert.deepEqual(reject('x'.repeat(500)), [true, true, true]);
  });

  await test('a reason is required to reject, suspend or block, and a note is capped the same', async () => {
    assert.equal(
      KycValidation.reviewDocument.body.safeParse({ verificationStatus: 'REJECTED' }).success,
      false,
    );
    assert.equal(
      KycValidation.reviewDocument.body.safeParse({ verificationStatus: 'SUSPENDED' }).success,
      false,
    );
    assert.equal(
      KycValidation.reviewDocument.body.safeParse({ verificationStatus: 'TEMPORARILY_BLOCKED' })
        .success,
      false,
    );
    assert.equal(
      KycValidation.reviewProfile.body.safeParse({ kycStatus: 'REJECTED' }).success,
      false,
    );
    assert.equal(
      KycValidation.reviewDocument.body.safeParse({ verificationStatus: 'APPROVED' }).success,
      true,
    );
    assert.equal(
      KycValidation.reviewProfile.body.safeParse({ kycStatus: 'APPROVED' }).success,
      true,
    );
    const longNote = 'n'.repeat(501);
    assert.equal(
      KycValidation.reviewDocument.body.safeParse({
        verificationStatus: 'APPROVED',
        reviewNote: longNote,
      }).success,
      false,
    );
    assert.equal(
      KycValidation.reviewProfile.body.safeParse({ kycStatus: 'APPROVED', reviewNote: longNote })
        .success,
      false,
    );
  });

  section('Concurrent submissions');

  await test('two submissions at once leave one coherent document set, and delete no files', async () => {
    const d = await mkDriver({ documentStatus: null });
    const storageCallsBefore = network.blockedStorageCalls;
    const [a, b] = await Promise.all([
      KycService.submitAllDocuments(d.user.id, validDocuments('first')),
      KycService.submitAllDocuments(d.user.id, validDocuments('second')),
    ]);
    assert.ok(a.id === b.id, 'one document row');

    const stored = await prisma.driverDocument.findUniqueOrThrow({
      where: { driverProfileId: d.profileId },
    });
    const urls = [
      stored.drivingLicenseUrl,
      stored.nationalIdUrl,
      stored.driverSelfieUrl,
      stored.proofOfAddressUrl,
      stored.taxIdUrl,
    ];
    const tags = new Set(urls.map((u) => /\/(first|second)-/.exec(u ?? '')?.[1]));
    assert.equal(tags.size, 1, `the set is one submission, not a mix: ${[...tags].join(', ')}`);

    await sleep(500);
    // The first one's files are retained: no submission ever calls storage.
    assert.equal(network.blockedStorageCalls - storageCallsBefore, 0);
    await expectStanding(d.user.id, 'PENDING_VERIFICATION/UNDER_REVIEW/PENDING');
  });

  await test('a submission clears stale suspension records and review fields', async () => {
    const d = await mkDriver({
      kycStatus: 'REJECTED',
      previousKycStatus: 'APPROVED',
      documentStatus: 'REJECTED',
      previousDocumentStatus: 'APPROVED',
      rejectionReason: 'Old reason',
    });
    await KycService.submitAllDocuments(d.user.id, validDocuments('clean'));
    const state = await readDriver(d.user.id);
    assert.deepEqual([state.previousKyc, state.previousDocument], [null, null]);
    assert.equal(state.rejectionReason, null);
    assert.equal(state.reviewedAt, null);
  });

  section('Operator KYC is unchanged');

  await test('accept-user approves an Operator exactly as before', async () => {
    const op = await mkOperator('SUBMITTED');
    // Approval needs an unexpired licence and every required document.
    await prisma.tvdeOperator.update({
      where: { id: op.operatorId },
      data: {
        imtLicenceNumber: `KT-${op.operatorId}`,
        licenceExpiresAt: new Date(Date.now() + 365 * 86_400_000),
        documents: {
          create: REQUIRED_ONBOARDING_DOCUMENT_TYPES.map((type) => ({
            type,
            fileUrl: `operator-documents/${op.operatorId}/${type}`,
            uploadedById: op.user.id,
          })),
        },
      },
    });
    const result = await KycService.acceptUser(asAdmin(admin.id), op.user.id, { reason: 'Test review' });
    assert.deepEqual(result, {
      message: 'Operator KYC approved successfully',
      userId: op.user.id,
      role: 'TVDE_OPERATOR',
      status: 'ACTIVE',
    });
    const row = await prisma.tvdeOperator.findUniqueOrThrow({ where: { id: op.operatorId } });
    assert.equal(row.status, 'APPROVED');
    assert.equal(row.reviewedById, admin.id);
    assert.ok(row.reviewedAt && row.lastVerifiedAt);
    assert.equal(
      (await prisma.user.findUniqueOrThrow({ where: { id: op.user.id } })).status,
      'ACTIVE',
    );
  });

  await test('reject-user rejects an Operator exactly as before', async () => {
    const op = await mkOperator('SUBMITTED');
    const result = await KycService.rejectUser(asAdmin(admin.id), op.user.id, {
      rejectionReason: 'Licence missing',
    });
    assert.deepEqual(result, {
      message: 'Operator KYC rejected successfully',
      userId: op.user.id,
      role: 'TVDE_OPERATOR',
      status: 'PENDING_VERIFICATION',
    });
    const row = await prisma.tvdeOperator.findUniqueOrThrow({ where: { id: op.operatorId } });
    assert.equal(row.status, 'REJECTED');
    assert.equal(row.rejectionReason, 'Licence missing');
    assert.equal(row.reviewedById, admin.id);
  });

  await test('an Operator who has not submitted cannot be approved or rejected', async () => {
    const op = await mkOperator('DRAFT');
    await assert.rejects(KycService.acceptUser(asAdmin(admin.id), op.user.id, { reason: 'Test review' }), /not submitted/);
    await assert.rejects(
      KycService.rejectUser(asAdmin(admin.id), op.user.id, { rejectionReason: 'Licence missing' }),
      /not submitted/,
    );
  });

  await test('block-user and unblock-user round-trip an Operator exactly as before', async () => {
    const op = await mkOperator('APPROVED', 'ACTIVE');
    await mkSession(op.user.id);
    const blocked = await KycService.blockUser(asAdmin(admin.id), op.user.id, { reason: 'Test review' });
    assert.deepEqual(blocked, {
      message: 'Operator blocked successfully',
      userId: op.user.id,
      role: 'TVDE_OPERATOR',
      status: 'SUSPENDED',
    });
    const suspended = await prisma.tvdeOperator.findUniqueOrThrow({ where: { id: op.operatorId } });
    assert.deepEqual([suspended.status, suspended.previousStatus], ['SUSPENDED', 'APPROVED']);
    assert.equal(await liveSessions(op.user.id), 0);
    await assert.rejects(KycService.blockUser(asAdmin(admin.id), op.user.id, { reason: 'Test review' }), /already blocked/);

    const unblocked = await KycService.unblockUser(asAdmin(admin.id), op.user.id, { reason: 'Test review' });
    assert.deepEqual(unblocked, {
      message: 'Operator unblocked successfully',
      userId: op.user.id,
      role: 'TVDE_OPERATOR',
      status: 'ACTIVE',
    });
    const restored = await prisma.tvdeOperator.findUniqueOrThrow({ where: { id: op.operatorId } });
    assert.deepEqual([restored.status, restored.previousStatus], ['APPROVED', null]);
    await assert.rejects(KycService.unblockUser(asAdmin(admin.id), op.user.id, { reason: 'Test review' }), /not currently blocked/);
  });

  assert.equal(network.blockedRequests, 0, 'no outgoing HTTP call was attempted');
  assert.equal(network.blockedPushes, 0, 'no push was attempted');
}

main()
  .catch((err) => {
    console.error('❌ KYC transition tests could not run:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await cleanup();
    await prisma.$disconnect();
    redis.disconnect();
    process.exit(process.exitCode ?? finish());
  });
