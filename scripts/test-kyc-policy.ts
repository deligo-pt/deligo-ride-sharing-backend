/**
 * The Driver KYC transition policy (src/modules/kyc/kyc.policy.ts). Pure: no database, no Redis, no
 * network, no .env. The same rules run, under the user-row lock, in every KYC route; the integration
 * tests (test-kyc-transitions, test-kyc-suspension) prove the routes use them.
 *
 *   npm run test:kyc-policy
 */
import assert from 'node:assert/strict';
import {
  mayBeActive,
  planDriverReactivation,
  planDriverTransition,
  type DriverKycState,
} from '../src/modules/kyc/kyc.policy';
import { BadRequestError, ConflictError } from '../src/utils/errors';

let passed = 0;
let failed = 0;
const test = (name: string, fn: () => void): void => {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  ✗ ${name}\n    ${(err as Error).message.split('\n').join('\n    ')}`);
  }
};

const base: DriverKycState = {
  userStatus: 'PENDING_VERIFICATION',
  previousUserStatus: null,
  kycStatus: 'UNDER_REVIEW',
  previousKycStatus: null,
  documentStatus: 'PENDING',
  previousDocumentStatus: null,
};
const approved: DriverKycState = {
  ...base,
  userStatus: 'ACTIVE',
  kycStatus: 'APPROVED',
  documentStatus: 'APPROVED',
};
const rejected: DriverKycState = { ...base, kycStatus: 'REJECTED', documentStatus: 'REJECTED' };
const label = { actionLabel: 'review this' };

const plan = (state: DriverKycState, type: 'APPROVE' | 'REJECT' | 'UNBLOCK') =>
  planDriverTransition(state, { type }, label);
const suspend = (state: DriverKycState, failIfSuspended = false) =>
  planDriverTransition(state, { type: 'SUSPEND', decision: 'SUSPENDED', failIfSuspended }, label);

console.log('\nApprove');
test('a pending submission is approved: ACTIVE, APPROVED, APPROVED, reviewed, availability untouched', () => {
  const p = plan(base, 'APPROVE');
  assert.equal(p.outcome, 'APPLIED');
  assert.deepEqual(
    [p.target.userStatus, p.target.kycStatus, p.target.documentStatus],
    ['ACTIVE', 'APPROVED', 'APPROVED'],
  );
  assert.equal(p.target.stampReview, true);
  assert.equal(p.target.takeOffline, false, 'approval must never take a driver offline');
});

test('approving an approved driver changes nothing (so it cannot take them offline)', () => {
  const p = plan(approved, 'APPROVE');
  assert.equal(p.outcome, 'UNCHANGED');
  assert.equal(p.target.takeOffline, false);
});

test('a rejected submission cannot be approved by an overwrite', () => {
  assert.throws(() => plan(rejected, 'APPROVE'), ConflictError);
  assert.throws(() => plan(rejected, 'APPROVE'), /rejected/);
});

test('approving needs a document', () => {
  assert.throws(
    () => plan({ ...base, kycStatus: 'NOT_SUBMITTED', documentStatus: null }, 'APPROVE'),
    BadRequestError,
  );
});

test('approving an approved document whose account or KYC drifted repairs it, without going offline', () => {
  const p = plan({ ...approved, userStatus: 'PENDING_VERIFICATION' }, 'APPROVE');
  assert.equal(p.outcome, 'APPLIED');
  assert.equal(p.target.userStatus, 'ACTIVE');
  assert.equal(p.target.takeOffline, false);
});

console.log('\nReject');
test('a pending submission is rejected: PENDING_VERIFICATION, REJECTED, REJECTED, offline', () => {
  const p = plan(base, 'REJECT');
  assert.equal(p.outcome, 'APPLIED');
  assert.deepEqual(
    [p.target.userStatus, p.target.kycStatus, p.target.documentStatus],
    ['PENDING_VERIFICATION', 'REJECTED', 'REJECTED'],
  );
  assert.equal(p.target.takeOffline, true);
  assert.equal(p.target.stampReview, true);
});

test('an approved submission cannot be rejected: suspension is the way to stop a driver', () => {
  assert.throws(() => plan(approved, 'REJECT'), ConflictError);
  assert.throws(() => plan(approved, 'REJECT'), /suspend the account/);
  assert.equal(suspend(approved).target.userStatus, 'SUSPENDED');
});

test('documents verified one by one do not stop a driver awaiting the decision being rejected', () => {
  for (const kycStatus of ['UNDER_REVIEW', 'PENDING_DOCS'] as const) {
    const p = plan({ ...base, kycStatus, documentStatus: 'APPROVED' }, 'REJECT');
    assert.deepEqual([p.target.kycStatus, p.target.documentStatus], ['REJECTED', 'REJECTED']);
  }
});

test('rejecting a rejected submission changes nothing', () => {
  assert.equal(plan(rejected, 'REJECT').outcome, 'UNCHANGED');
});

console.log('\nA barred account is never changed by a review');
for (const userStatus of ['SUSPENDED', 'DEACTIVATED'] as const) {
  for (const type of ['APPROVE', 'REJECT'] as const) {
    test(`${type} on a ${userStatus} account is refused`, () => {
      assert.throws(
        () => plan({ ...base, userStatus }, type),
        (err: unknown) =>
          err instanceof ConflictError && /Cannot review this: the account is /.test(err.message),
      );
    });
  }
}

test('a review of documents that are suspended while the account is not is refused', () => {
  assert.throws(
    () => plan({ ...base, documentStatus: 'TEMPORARILY_BLOCKED' }, 'APPROVE'),
    ConflictError,
  );
});

console.log('\nSuspend');
test('suspending records the standing read under the lock', () => {
  const p = suspend(approved);
  assert.equal(p.outcome, 'APPLIED');
  assert.deepEqual(
    [p.target.userStatus, p.target.kycStatus, p.target.documentStatus],
    ['SUSPENDED', 'SUSPENDED', 'SUSPENDED'],
  );
  assert.deepEqual(
    [p.target.previousUserStatus, p.target.previousKycStatus, p.target.previousDocumentStatus],
    ['ACTIVE', 'APPROVED', 'APPROVED'],
  );
  assert.equal(p.target.takeOffline, true);
  assert.equal(p.reconciliationRequired, false);
});

test('a pending and a rejected driver record their own state', () => {
  assert.deepEqual(
    [suspend(base).target.previousKycStatus, suspend(base).target.previousDocumentStatus],
    ['UNDER_REVIEW', 'PENDING'],
  );
  assert.deepEqual(
    [suspend(rejected).target.previousKycStatus, suspend(rejected).target.previousDocumentStatus],
    ['REJECTED', 'REJECTED'],
  );
});

test('a driver with no document can be suspended', () => {
  const p = suspend({ ...base, kycStatus: 'NOT_SUBMITTED', documentStatus: null });
  assert.equal(p.target.documentStatus, null);
  assert.equal(p.target.previousDocumentStatus, null);
});

test('a status that was already a suspension is recorded as unknown, never guessed', () => {
  const p = suspend({ ...approved, kycStatus: 'SUSPENDED', documentStatus: 'TEMPORARILY_BLOCKED' });
  assert.equal(p.target.previousKycStatus, null);
  assert.equal(p.target.previousDocumentStatus, null);
  assert.equal(p.reconciliationRequired, true);
});

test('blocking an already suspended account is refused when asked to', () => {
  assert.throws(() => suspend({ ...approved, userStatus: 'SUSPENDED' }, true), /already blocked/);
});

test('a KYC suspension layered on an admin suspension records the fresh KYC state', () => {
  const p = suspend({ ...approved, userStatus: 'SUSPENDED', previousUserStatus: 'ACTIVE' });
  assert.equal(p.outcome, 'APPLIED');
  assert.equal(p.target.previousUserStatus, 'ACTIVE', 'the account standing is kept');
  assert.equal(p.target.previousKycStatus, 'APPROVED');
  assert.equal(p.target.previousDocumentStatus, 'APPROVED');
});

test('repeating a suspension changes nothing', () => {
  const already: DriverKycState = {
    ...approved,
    userStatus: 'SUSPENDED',
    previousUserStatus: 'ACTIVE',
    kycStatus: 'SUSPENDED',
    previousKycStatus: 'APPROVED',
    documentStatus: 'SUSPENDED',
    previousDocumentStatus: 'APPROVED',
  };
  assert.equal(suspend(already).outcome, 'UNCHANGED');
});

console.log('\nUnblock');
const suspended = (from: DriverKycState): DriverKycState => {
  const p = suspend(from);
  return { ...p.target };
};

test('suspend then unblock restores an approved driver exactly', () => {
  const p = plan(suspended(approved), 'UNBLOCK');
  assert.deepEqual(
    [p.target.userStatus, p.target.kycStatus, p.target.documentStatus],
    ['ACTIVE', 'APPROVED', 'APPROVED'],
  );
  assert.deepEqual(
    [p.target.previousUserStatus, p.target.previousKycStatus, p.target.previousDocumentStatus],
    [null, null, null],
  );
  assert.equal(p.reconciliationRequired, false);
});

test('suspend then unblock restores a rejected driver as rejected, not approved', () => {
  const p = plan(suspended(rejected), 'UNBLOCK');
  assert.deepEqual(
    [p.target.userStatus, p.target.kycStatus, p.target.documentStatus],
    ['PENDING_VERIFICATION', 'REJECTED', 'REJECTED'],
  );
});

test('suspend then unblock restores a pending driver as pending', () => {
  const p = plan(suspended(base), 'UNBLOCK');
  assert.deepEqual(
    [p.target.userStatus, p.target.kycStatus, p.target.documentStatus],
    ['PENDING_VERIFICATION', 'UNDER_REVIEW', 'PENDING'],
  );
});

test('unblock requires a suspended account', () => {
  assert.throws(() => plan(approved, 'UNBLOCK'), /not currently blocked/);
});

test('a missing snapshot is not restored as approved: back to review, flagged', () => {
  const noSnapshot: DriverKycState = {
    userStatus: 'SUSPENDED',
    previousUserStatus: null,
    kycStatus: 'SUSPENDED',
    previousKycStatus: null,
    documentStatus: 'SUSPENDED',
    previousDocumentStatus: null,
  };
  const p = plan(noSnapshot, 'UNBLOCK');
  assert.equal(p.reconciliationRequired, true);
  assert.deepEqual(
    [p.target.userStatus, p.target.kycStatus, p.target.documentStatus],
    ['PENDING_VERIFICATION', 'UNDER_REVIEW', 'PENDING'],
  );
  assert.ok(p.note && /approved again/.test(p.note));
});

test('a partial snapshot (account known, KYC and document unknown) is also flagged', () => {
  const p = plan(
    {
      userStatus: 'SUSPENDED',
      previousUserStatus: 'ACTIVE',
      kycStatus: 'SUSPENDED',
      previousKycStatus: null,
      documentStatus: 'TEMPORARILY_BLOCKED',
      previousDocumentStatus: null,
    },
    'UNBLOCK',
  );
  assert.equal(p.reconciliationRequired, true);
  assert.notEqual(p.target.userStatus, 'ACTIVE');
  assert.notEqual(p.target.kycStatus, 'APPROVED');
});

test('a snapshot that is itself a suspension is treated as missing', () => {
  const p = plan(
    {
      userStatus: 'SUSPENDED',
      previousUserStatus: 'ACTIVE',
      kycStatus: 'SUSPENDED',
      previousKycStatus: 'SUSPENDED',
      documentStatus: 'SUSPENDED',
      previousDocumentStatus: 'TEMPORARILY_BLOCKED',
    },
    'UNBLOCK',
  );
  assert.equal(p.reconciliationRequired, true);
  assert.notEqual(p.target.userStatus, 'ACTIVE');
});

test('a driver with no document and no snapshot goes back to NOT_SUBMITTED', () => {
  const p = plan(
    {
      userStatus: 'SUSPENDED',
      previousUserStatus: null,
      kycStatus: 'SUSPENDED',
      previousKycStatus: null,
      documentStatus: null,
      previousDocumentStatus: null,
    },
    'UNBLOCK',
  );
  assert.deepEqual(
    [p.target.userStatus, p.target.kycStatus, p.target.documentStatus],
    ['PENDING_VERIFICATION', 'NOT_SUBMITTED', null],
  );
});

test('ACTIVE is withheld unless KYC and the document are both APPROVED', () => {
  // A snapshot that says ACTIVE but whose KYC state never was approved (the old dangling data).
  const p = plan(
    {
      userStatus: 'SUSPENDED',
      previousUserStatus: 'ACTIVE',
      kycStatus: 'SUSPENDED',
      previousKycStatus: 'PENDING_DOCS',
      documentStatus: 'SUSPENDED',
      previousDocumentStatus: 'PENDING',
    },
    'UNBLOCK',
  );
  assert.equal(p.target.userStatus, 'PENDING_VERIFICATION');
  assert.equal(p.target.kycStatus, 'PENDING_DOCS');
  assert.ok(p.note && /not restored to ACTIVE/.test(p.note));
  assert.equal(p.reconciliationRequired, false);
});

test('ACTIVE is withheld when the driver has no document, even if KYC says APPROVED', () => {
  const p = plan(
    {
      userStatus: 'SUSPENDED',
      previousUserStatus: 'ACTIVE',
      kycStatus: 'SUSPENDED',
      previousKycStatus: 'APPROVED',
      documentStatus: null,
      previousDocumentStatus: null,
    },
    'UNBLOCK',
  );
  assert.equal(p.target.userStatus, 'PENDING_VERIFICATION');
});

test('an account suspended through the admin status route keeps its KYC on unblock', () => {
  // The status route changes only User.status: KYC and document stay APPROVED, with no snapshot.
  const p = plan({ ...approved, userStatus: 'SUSPENDED', previousUserStatus: 'ACTIVE' }, 'UNBLOCK');
  assert.deepEqual(
    [p.target.userStatus, p.target.kycStatus, p.target.documentStatus],
    ['ACTIVE', 'APPROVED', 'APPROVED'],
  );
  assert.equal(p.reconciliationRequired, false);
});

test('the same, but KYC was never approved: the account is not made ACTIVE', () => {
  const p = plan({ ...base, userStatus: 'SUSPENDED', previousUserStatus: 'ACTIVE' }, 'UNBLOCK');
  assert.equal(p.target.userStatus, 'PENDING_VERIFICATION');
  assert.equal(p.target.kycStatus, 'UNDER_REVIEW');
});

console.log('\nReactivation through the admin status route');
test('a deactivated approved driver is reactivated to ACTIVE', () => {
  const p = planDriverReactivation({
    ...approved,
    userStatus: 'DEACTIVATED',
    previousUserStatus: 'ACTIVE',
  });
  assert.equal(p.target.userStatus, 'ACTIVE');
});

test('a deactivated driver whose KYC is not approved is not made ACTIVE', () => {
  const p = planDriverReactivation({
    ...rejected,
    userStatus: 'DEACTIVATED',
    previousUserStatus: 'ACTIVE',
  });
  assert.equal(p.target.userStatus, 'PENDING_VERIFICATION');
  assert.equal(p.target.kycStatus, 'REJECTED');
});

test('a KYC-blocked driver reactivated through the status route restores KYC and document', () => {
  const p = planDriverReactivation(suspended(approved));
  assert.deepEqual(
    [p.target.userStatus, p.target.kycStatus, p.target.documentStatus],
    ['ACTIVE', 'APPROVED', 'APPROVED'],
  );
});

test('a KYC-blocked driver with no record goes back to review through the status route too', () => {
  const p = planDriverReactivation({
    userStatus: 'SUSPENDED',
    previousUserStatus: null,
    kycStatus: 'SUSPENDED',
    previousKycStatus: null,
    documentStatus: 'SUSPENDED',
    previousDocumentStatus: null,
  });
  assert.equal(p.reconciliationRequired, true);
  assert.equal(p.target.userStatus, 'PENDING_VERIFICATION');
});

test('an account that is neither suspended nor deactivated cannot be reactivated', () => {
  assert.throws(() => planDriverReactivation(approved), BadRequestError);
});

test('mayBeActive needs both KYC and document approved', () => {
  assert.equal(mayBeActive('APPROVED', 'APPROVED'), true);
  assert.equal(mayBeActive('APPROVED', 'PENDING'), false);
  assert.equal(mayBeActive('APPROVED', null), false);
  assert.equal(mayBeActive('UNDER_REVIEW', 'APPROVED'), false);
});

console.log(`\n${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);
