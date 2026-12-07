/**
 * The Driver document version and legacy projection policies. Pure: no database, no Redis, no
 * storage, no network, no .env.
 *
 *   npm run test:driver-document-policy
 */
import assert from 'node:assert/strict';
import {
  MANDATORY_DOCUMENT_TYPES,
  assertValidHistory,
  assessMandatoryDocuments,
  currentBlocker,
  effectiveVerifiedDocument,
  evaluateValidity,
  expiryInstant,
  isExpired,
  latestVersion,
  nextDocumentVersion,
  planApproval,
  planRejection,
  planSubmission,
  type DocumentChange,
  type DocumentVersion,
} from '../src/modules/driver-document/driver-document.policy';
import {
  LEGACY_COLUMNS,
  projectLegacyDocument,
  type LegacyDocumentProjection,
  type ProjectionProblemCode,
} from '../src/modules/driver-document/driver-document.projection';
import {
  planLegacyReview,
  planLegacySubmission,
} from '../src/modules/driver-document/driver-document.legacy';
import { BadRequestError, ConflictError, NotFoundError } from '../src/utils/errors';

type Type = DocumentVersion['type'];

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

const NOW = new Date('2030-06-01T12:00:00Z');
const FUTURE = new Date('2032-01-01T00:00:00Z');
const PAST = new Date('2030-01-01T00:00:00Z');
const REVIEWED = new Date('2030-05-01T09:00:00Z');
const reviewer = { reviewedById: 'admin-1', now: NOW };

const url = (name: string): string => `https://files.example.test/kyc-documents/${name}.pdf`;

const record = (
  type: Type,
  version: number,
  over: Partial<DocumentVersion> = {},
): DocumentVersion => ({
  id: `${type}-v${version}`,
  driverProfileId: 'driver-1',
  type,
  version,
  isCurrent: false,
  status: 'SUBMITTED',
  expiresAt: type === 'DRIVING_LICENCE' ? FUTURE : null,
  reviewedAt: null,
  rejectionReason: null,
  reconciliationRequired: false,
  files: [{ role: 'SINGLE', storageKey: null, legacyUrl: url(`${type}-v${version}`) }],
  ...over,
});
const verified = (type: Type, version = 1, over: Partial<DocumentVersion> = {}) =>
  record(type, version, { status: 'VERIFIED', isCurrent: true, reviewedAt: REVIEWED, ...over });
const privateFile = (role: 'FRONT' | 'BACK' | 'SINGLE' = 'SINGLE') => ({
  role,
  storageKey: `driver-documents/driver-1/TAX_ID/secret-${role}.pdf`,
  legacyUrl: null,
});

const BOTH_SIDES = [
  { role: 'FRONT' as const, storageKey: null, legacyUrl: url('front') },
  { role: 'BACK' as const, storageKey: null, legacyUrl: url('back') },
];
const allVerified = (): DocumentVersion[] => MANDATORY_DOCUMENT_TYPES.map((type) => verified(type));
/** The history with one record added, or replaced when it has the same id. */
const withRecord = (history: DocumentVersion[], next: DocumentVersion): DocumentVersion[] => [
  ...history.filter((r) => r.id !== next.id),
  next,
];

const apply = (history: DocumentVersion[], changes: DocumentChange[]): DocumentVersion[] =>
  changes.reduce(
    (rows, change) =>
      rows.map((r) =>
        r.id === change.id
          ? { ...r, status: change.status, isCurrent: change.isCurrent, ...change.review }
          : r,
      ),
    history,
  );
const find = (history: DocumentVersion[], id: string): DocumentVersion =>
  history.find((r) => r.id === id)!;

const project = (
  history: DocumentVersion[],
  existing: LegacyDocumentProjection | null = null,
): LegacyDocumentProjection => {
  const result = projectLegacyDocument({ history, existing, now: NOW });
  assert.equal(result.outcome, 'PROJECTED', JSON.stringify(result));
  return (result as { projection: LegacyDocumentProjection }).projection;
};
const needsReconciliation = (
  history: DocumentVersion[],
  code: ProjectionProblemCode,
  type: Type | null,
  existing: LegacyDocumentProjection | null = null,
): void => {
  const result = projectLegacyDocument({ history, existing, now: NOW });
  assert.deepEqual(result, { outcome: 'RECONCILIATION_REQUIRED', problems: [{ type, code }] });
};

const deepFreeze = <T>(value: T): T => {
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
};

console.log('\nVersioning');
test('the first version is 1, SUBMITTED and not current', () => {
  const plan = planSubmission([], {
    driverProfileId: 'driver-1',
    type: 'TAX_ID',
    expiresAt: null,
  });
  assert.deepEqual(plan, {
    create: {
      driverProfileId: 'driver-1',
      type: 'TAX_ID',
      version: 1,
      status: 'SUBMITTED',
      isCurrent: false,
      expiresAt: null,
    },
    supersede: [],
  });
});
test('the next version follows the highest one, per type', () => {
  const history = [
    record('TAX_ID', 1, { status: 'REJECTED' }),
    verified('TAX_ID', 4),
    verified('DRIVER_SELFIE', 9),
  ];
  assert.equal(nextDocumentVersion(history, 'TAX_ID'), 5);
  assert.equal(nextDocumentVersion(history, 'DRIVER_SELFIE'), 10);
  assert.equal(nextDocumentVersion(history, 'PROOF_OF_ADDRESS'), 1);
});
test('a new submission supersedes only an unreviewed version of the same type', () => {
  const history = [
    verified('TAX_ID', 1),
    record('TAX_ID', 2, { status: 'REJECTED' }),
    record('TAX_ID', 3, { status: 'UNDER_REVIEW' }),
    record('DRIVER_SELFIE', 1),
  ];
  const plan = planSubmission(history, {
    driverProfileId: 'driver-1',
    type: 'TAX_ID',
    expiresAt: null,
  });
  assert.equal(plan.create.version, 4);
  assert.deepEqual(plan.supersede, [{ id: 'TAX_ID-v3', status: 'SUPERSEDED', isCurrent: false }]);
});
test('invalid and duplicate versions are refused', () => {
  for (const version of [0, -1, 1.5, Number.NaN]) {
    assert.throws(() => nextDocumentVersion([record('TAX_ID', version)], 'TAX_ID'), ConflictError);
  }
  const duplicate = [record('TAX_ID', 1), record('TAX_ID', 1, { id: 'other' })];
  assert.throws(() => nextDocumentVersion(duplicate, 'TAX_ID'), ConflictError);
});
test('impossible histories are refused', () => {
  const bad: DocumentVersion[][] = [
    [verified('TAX_ID', 1), verified('TAX_ID', 2)],
    [record('TAX_ID', 1, { isCurrent: true })],
    [record('TAX_ID', 1, { isCurrent: true, status: 'REJECTED' })],
    [record('TAX_ID', 1, { isCurrent: true, status: 'SUPERSEDED' })],
    [record('TAX_ID', 1), record('DRIVER_SELFIE', 1, { driverProfileId: 'driver-2' })],
    [record('TAX_ID', 1), record('DRIVER_SELFIE', 1, { id: 'TAX_ID-v1' })],
    [record('TAX_ID', 1, { files: [{ role: 'SINGLE', storageKey: 'a', legacyUrl: 'b' }] })],
    [record('TAX_ID', 1, { files: [{ role: 'SINGLE', storageKey: null, legacyUrl: null }] })],
    [record('TAX_ID', 1, { files: [privateFile(), privateFile()] })],
  ];
  for (const history of bad) assert.throws(() => assertValidHistory(history), ConflictError);
  assert.throws(
    () =>
      planSubmission([record('TAX_ID', 1)], {
        driverProfileId: 'driver-2',
        type: 'TAX_ID',
        expiresAt: null,
      }),
    ConflictError,
  );
});
test('a licence cannot be submitted without an expiry date, or with an impossible one', () => {
  const submit = (expiresAt: Date | string | null) => () =>
    planSubmission([], { driverProfileId: 'driver-1', type: 'DRIVING_LICENCE', expiresAt });
  assert.throws(submit(null), BadRequestError);
  assert.throws(submit('2030-02-30'), BadRequestError);
  assert.throws(submit(new Date('nonsense')), BadRequestError);
});

console.log('\nRenewal and verification');
const renewal = [
  verified('DRIVING_LICENCE', 1),
  record('DRIVING_LICENCE', 2, { files: BOTH_SIDES }),
];
test('the verified version stays current and valid while its replacement is pending', () => {
  assert.equal(
    effectiveVerifiedDocument(renewal, 'DRIVING_LICENCE', NOW)?.id,
    'DRIVING_LICENCE-v1',
  );
});
test('approving the replacement makes it current; the old one stays VERIFIED', () => {
  const plan = planApproval(renewal, 'DRIVING_LICENCE-v2', reviewer);
  assert.equal(plan.outcome, 'APPLIED');
  // The old version is demoted first, so the one-current index is never violated.
  assert.deepEqual(
    plan.changes.map((c) => [c.id, c.status, c.isCurrent]),
    [
      ['DRIVING_LICENCE-v1', 'VERIFIED', false],
      ['DRIVING_LICENCE-v2', 'VERIFIED', true],
    ],
  );
  assert.deepEqual(plan.changes[1].review, {
    reviewedById: 'admin-1',
    reviewedAt: NOW,
    rejectionReason: null,
  });
  const after = apply(renewal, plan.changes);
  assertValidHistory(after);
  assert.equal(effectiveVerifiedDocument(after, 'DRIVING_LICENCE', NOW)?.id, 'DRIVING_LICENCE-v2');
  assert.equal(planApproval(after, 'DRIVING_LICENCE-v2', reviewer).outcome, 'UNCHANGED');
});
test('a first version becomes current only on approval', () => {
  const history = [record('TAX_ID', 1)];
  assert.equal(effectiveVerifiedDocument(history, 'TAX_ID', NOW), null);
  const plan = planApproval(history, 'TAX_ID-v1', reviewer);
  assert.deepEqual(
    plan.changes.map((c) => [c.id, c.isCurrent]),
    [['TAX_ID-v1', true]],
  );
});
test('rejecting the replacement changes that record only', () => {
  const history = [...renewal, record('TAX_ID', 1)];
  const plan = planRejection(history, 'DRIVING_LICENCE-v2', { ...reviewer, reason: ' Blurred ' });
  assert.deepEqual(
    plan.changes.map((c) => [c.id, c.status, c.isCurrent, c.review?.rejectionReason]),
    [['DRIVING_LICENCE-v2', 'REJECTED', false, 'Blurred']],
  );
  const after = apply(history, plan.changes);
  assert.equal(after.length, history.length);
  assert.equal(find(after, 'DRIVING_LICENCE-v1'), find(history, 'DRIVING_LICENCE-v1'));
  assert.equal(find(after, 'TAX_ID-v1'), find(history, 'TAX_ID-v1'));
  assert.equal(
    planRejection(after, 'DRIVING_LICENCE-v2', { ...reviewer, reason: 'Again' }).outcome,
    'UNCHANGED',
  );
});
test('only a version awaiting review can be approved or rejected', () => {
  for (const status of [
    'REJECTED',
    'RESUBMISSION_REQUIRED',
    'EXPIRED',
    'SUPERSEDED',
    'VERIFIED',
  ] as const) {
    const history = [record('TAX_ID', 1, { status })];
    assert.equal(currentBlocker(history, 'TAX_ID-v1', NOW), 'NOT_AWAITING_REVIEW', status);
    assert.throws(() => planApproval(history, 'TAX_ID-v1', reviewer), ConflictError, status);
  }
  // A verified current document is not withdrawn by rejecting it.
  assert.throws(
    () => planRejection([verified('TAX_ID')], 'TAX_ID-v1', { ...reviewer, reason: 'No' }),
    ConflictError,
  );
});
test('a pending version is never current or effective', () => {
  for (const status of ['SUBMITTED', 'UNDER_REVIEW'] as const) {
    const pending = record('TAX_ID', 1, { status });
    assert.deepEqual(evaluateValidity(pending, NOW), { valid: false, reason: 'NOT_VERIFIED' });
    assert.equal(effectiveVerifiedDocument([pending], 'TAX_ID', NOW), null);
  }
});
test('approval is blocked by a newer version, no files, a flag or a bad expiry', () => {
  const blocker = (history: DocumentVersion[]) => currentBlocker(history, history[0].id, NOW);
  assert.equal(blocker([record('TAX_ID', 1), record('TAX_ID', 2)]), 'NEWER_VERSION_EXISTS');
  assert.equal(blocker([record('TAX_ID', 1, { files: [] })]), 'MISSING_REQUIRED_FILES');
  assert.equal(
    blocker([record('TAX_ID', 1, { reconciliationRequired: true })]),
    'RECONCILIATION_REQUIRED',
  );
  const licence = (over: Partial<DocumentVersion>) => [
    record('DRIVING_LICENCE', 1, { files: BOTH_SIDES, ...over }),
  ];
  assert.equal(blocker(licence({ expiresAt: null })), 'EXPIRY_MISSING');
  assert.equal(blocker(licence({ expiresAt: PAST })), 'EXPIRED');
  assert.equal(blocker([record('TAX_ID', 1)]), null);
  // An expired replacement cannot displace a document that is still good.
  const history = [
    verified('DRIVING_LICENCE', 1),
    record('DRIVING_LICENCE', 2, { expiresAt: PAST, files: BOTH_SIDES }),
  ];
  assert.throws(() => planApproval(history, 'DRIVING_LICENCE-v2', reviewer), ConflictError);
});
test('licence and identity need FRONT and BACK; the others need SINGLE', () => {
  const file = (role: 'FRONT' | 'BACK' | 'SINGLE') => privateFile(role);
  for (const type of MANDATORY_DOCUMENT_TYPES) {
    const sided = type === 'DRIVING_LICENCE' || type === 'IDENTITY_DOCUMENT';
    const blocker = (...roles: ('FRONT' | 'BACK' | 'SINGLE')[]) =>
      currentBlocker([record(type, 1, { files: roles.map(file) })], `${type}-v1`, NOW);
    assert.equal(blocker('SINGLE'), sided ? 'MISSING_REQUIRED_FILES' : null, type);
    assert.equal(blocker('FRONT', 'BACK'), sided ? null : 'MISSING_REQUIRED_FILES', type);
    assert.equal(blocker('FRONT'), 'MISSING_REQUIRED_FILES', type);
    assert.equal(blocker('BACK'), 'MISSING_REQUIRED_FILES', type);
  }
});
test('a version already reviewed is not superseded by a newer one', () => {
  const plan = planSubmission([record('TAX_ID', 1, { reviewedAt: REVIEWED })], {
    driverProfileId: 'driver-1',
    type: 'TAX_ID',
    expiresAt: null,
  });
  assert.deepEqual(plan.supersede, []);
});
test('a reviewer, a reason and an existing record are required', () => {
  const history = [record('TAX_ID', 1)];
  assert.throws(
    () => planApproval(history, 'TAX_ID-v1', { ...reviewer, reviewedById: ' ' }),
    BadRequestError,
  );
  assert.throws(
    () => planRejection(history, 'TAX_ID-v1', { ...reviewer, reason: '  ' }),
    BadRequestError,
  );
  assert.throws(() => planApproval(history, 'missing', reviewer), NotFoundError);
});

console.log('\nExpiry');
test('a current verified document with a future expiry is valid', () => {
  assert.deepEqual(evaluateValidity(verified('DRIVING_LICENCE'), NOW), { valid: true });
  assert.deepEqual(evaluateValidity(verified('TAX_ID'), NOW), { valid: true });
});
test('an expired current document is not valid, whatever its status says', () => {
  const lapsed = verified('DRIVING_LICENCE', 1, { expiresAt: PAST });
  assert.deepEqual(evaluateValidity(lapsed, NOW), { valid: false, reason: 'EXPIRED' });
  assert.equal(effectiveVerifiedDocument([lapsed], 'DRIVING_LICENCE', NOW), null);
  assert.deepEqual(evaluateValidity(verified('TAX_ID', 1, { status: 'EXPIRED' }), NOW), {
    valid: false,
    reason: 'EXPIRED',
  });
});
test('a pending replacement does not keep an expired document valid', () => {
  const history = [
    ...allVerified().filter((r) => r.type !== 'DRIVING_LICENCE'),
    verified('DRIVING_LICENCE', 1, { expiresAt: PAST }),
    record('DRIVING_LICENCE', 2),
  ];
  assert.equal(effectiveVerifiedDocument(history, 'DRIVING_LICENCE', NOW), null);
  const assessment = assessMandatoryDocuments(history, NOW);
  assert.deepEqual(assessment.documents[0], {
    type: 'DRIVING_LICENCE',
    state: 'EXPIRED',
    awaitingReview: true,
  });
  assert.equal(assessment.verificationComplete, false);
  assert.equal(assessment.submissionComplete, true);
});
test('a licence with no expiry is not valid; an optional document is', () => {
  const noDate = verified('DRIVING_LICENCE', 1, { expiresAt: null });
  assert.deepEqual(evaluateValidity(noDate, NOW), { valid: false, reason: 'EXPIRY_MISSING' });
  for (const type of ['IDENTITY_DOCUMENT', 'PROOF_OF_ADDRESS', 'TAX_ID'] as const) {
    assert.equal(evaluateValidity(verified(type), NOW).valid, true, type);
    assert.equal(evaluateValidity(verified(type, 1, { expiresAt: PAST }), NOW).valid, false, type);
  }
});
test('a stored instant expires at that instant, as eligibility reads it', () => {
  const at = new Date('2030-12-31T00:00:00Z');
  assert.equal(isExpired(at, new Date(at.getTime() - 1)), false);
  assert.equal(isExpired(at, at), true);
});
test('a date without a time is good through that day in Lisbon, winter and summer', () => {
  const cases = [
    ['2030-12-31', '2031-01-01T00:00:00.000Z'], // UTC+0
    ['2030-07-15', '2030-07-15T23:00:00.000Z'], // UTC+1
    ['2030-03-30', '2030-03-31T00:00:00.000Z'], // the clocks go forward on the 31st
    ['2030-03-31', '2030-03-31T23:00:00.000Z'],
    ['2030-10-27', '2030-10-28T00:00:00.000Z'], // the clocks go back on the 27th
  ];
  for (const [date, lapses] of cases) {
    assert.equal(expiryInstant(date).toISOString(), lapses, date);
    assert.equal(isExpired(date, new Date(Date.parse(lapses) - 1)), false, date);
    assert.equal(isExpired(date, new Date(lapses)), true, date);
  }
});

console.log('\nMandatory set');
test('the mandatory set is the five existing KYC documents', () => {
  assert.deepEqual(MANDATORY_DOCUMENT_TYPES, [
    'DRIVING_LICENCE',
    'IDENTITY_DOCUMENT',
    'DRIVER_SELFIE',
    'PROOF_OF_ADDRESS',
    'TAX_ID',
  ]);
});
test('complete only when every document is there; verified only when every one is valid', () => {
  const full = assessMandatoryDocuments(allVerified(), NOW);
  assert.deepEqual([full.submissionComplete, full.verificationComplete], [true, true]);

  const states = assessMandatoryDocuments(
    [
      verified('DRIVING_LICENCE'),
      record('IDENTITY_DOCUMENT', 1),
      record('DRIVER_SELFIE', 1, { status: 'REJECTED' }),
      record('TAX_ID', 1, { status: 'SUPERSEDED' }),
    ],
    NOW,
  );
  assert.deepEqual(
    states.documents.map((d) => d.state),
    ['VALID', 'PENDING', 'REJECTED', 'MISSING', 'RECONCILIATION_REQUIRED'],
  );
  assert.deepEqual([states.submissionComplete, states.verificationComplete], [false, false]);
});

console.log('\nLegacy projection');
test('all five URLs, the expiry dates and an approval are projected', () => {
  const row = project(allVerified());
  assert.deepEqual(row, {
    drivingLicenseUrl: url('DRIVING_LICENCE-v1'),
    drivingLicenseExpiresAt: FUTURE,
    nationalIdUrl: url('IDENTITY_DOCUMENT-v1'),
    nationalIdExpiresAt: null,
    driverSelfieUrl: url('DRIVER_SELFIE-v1'),
    proofOfAddressUrl: url('PROOF_OF_ADDRESS-v1'),
    proofOfAddressExpiresAt: null,
    taxIdUrl: url('TAX_ID-v1'),
    taxIdExpiresAt: null,
    verificationStatus: 'APPROVED',
    previousVerificationStatus: null,
    rejectionReason: null,
    reviewedAt: REVIEWED,
  });
  assert.deepEqual(
    Object.values(LEGACY_COLUMNS).map((c) => c.url),
    Object.keys(row).filter((key) => key.endsWith('Url')),
  );
});
test('a pending or rejected replacement leaves the approved row on the verified version', () => {
  for (const status of ['SUBMITTED', 'REJECTED'] as const) {
    const history = withRecord(allVerified(), record('DRIVING_LICENCE', 2, { status }));
    const row = project(history);
    assert.equal(row.verificationStatus, 'APPROVED', status);
    assert.equal(row.drivingLicenseUrl, url('DRIVING_LICENCE-v1'), status);
  }
});
test('with nothing verified yet the row is PENDING, or REJECTED with the reason', () => {
  const pending = MANDATORY_DOCUMENT_TYPES.map((type) => record(type, 1));
  assert.equal(project(pending).verificationStatus, 'PENDING');
  assert.equal(project(pending).reviewedAt, null);

  const rejected = withRecord(
    pending,
    record('TAX_ID', 1, { status: 'REJECTED', rejectionReason: 'Blurred', reviewedAt: REVIEWED }),
  );
  const row = project(rejected);
  assert.equal(row.verificationStatus, 'REJECTED');
  assert.equal(row.rejectionReason, 'Blurred');
  assert.deepEqual(row.reviewedAt, REVIEWED);
});
test('an expired licence is projected with its past date, so eligibility refuses it', () => {
  const history = withRecord(
    allVerified(),
    verified('DRIVING_LICENCE', 1, { status: 'EXPIRED', expiresAt: PAST }),
  );
  assert.deepEqual(project(history).drivingLicenseExpiresAt, PAST);
});
test('a calendar-date expiry is stored as the instant it lapses', () => {
  const history = withRecord(
    allVerified(),
    verified('DRIVING_LICENCE', 1, { expiresAt: '2031-07-15' }),
  );
  assert.equal(project(history).drivingLicenseExpiresAt?.toISOString(), '2031-07-15T23:00:00.000Z');
});
const privateVersion = (type: Type, version = 2, over: Partial<DocumentVersion> = {}) =>
  record(type, version, {
    files: [{ id: `${type}-file-v${version}`, ...privateFile() }],
    ...over,
  });
const privateVerified = (type: Type, version = 2, over: Partial<DocumentVersion> = {}) =>
  privateVersion(type, version, {
    status: 'VERIFIED',
    isCurrent: true,
    reviewedAt: REVIEWED,
    ...over,
  });

test('a private file is projected as a reference to the file, never a key or URL', () => {
  const history = MANDATORY_DOCUMENT_TYPES.map((type) => privateVerified(type, 1));
  const row = project(history);
  assert.equal(row.taxIdUrl, 'private-document:TAX_ID-file-v1');
  assert.equal(row.verificationStatus, 'APPROVED');
  assert.doesNotMatch(JSON.stringify(row), /driver-documents|secret|https:/);
});
test('a private file with no row id cannot be projected', () => {
  const history = withRecord(allVerified(), verified('TAX_ID', 1, { files: [privateFile()] }));
  needsReconciliation(history, 'PRIVATE_FILE_HAS_NO_REFERENCE', 'TAX_ID');
});
test('an approved row keeps a slot until its private replacement is verified', () => {
  const stored = project(allVerified());
  // Records the old flow cannot verify (flagged) or never made at all are kept from the row.
  const flagged = record('DRIVING_LICENCE', 1, {
    reconciliationRequired: true,
    reviewedAt: REVIEWED,
  });
  for (const status of ['SUBMITTED', 'REJECTED'] as const) {
    const row = project([flagged, privateVersion('DRIVING_LICENCE', 2, { status })], stored);
    assert.deepEqual(row, stored, status);
  }
  const row = project([flagged, privateVerified('DRIVING_LICENCE')], stored);
  assert.equal(row.drivingLicenseUrl, 'private-document:DRIVING_LICENCE-file-v2');
  assert.equal(row.taxIdUrl, stored.taxIdUrl);
  assert.equal(row.verificationStatus, 'APPROVED');
});
test('a rejected row stays rejected until a document it shows changes', () => {
  const history = MANDATORY_DOCUMENT_TYPES.map((type) => privateVerified(type, 1));
  const rejectedRow: LegacyDocumentProjection = {
    ...project(history),
    verificationStatus: 'REJECTED',
    rejectionReason: 'Profile refused',
  };
  const pendingToo = [...history, privateVersion('TAX_ID')];
  assert.deepEqual(project(pendingToo, rejectedRow), rejectedRow);

  const renewed = [
    ...history.filter((r) => r.type !== 'TAX_ID'),
    privateVersion('TAX_ID', 1, { status: 'VERIFIED' }),
    privateVerified('TAX_ID'),
  ];
  const row = project(renewed, rejectedRow);
  assert.deepEqual([row.verificationStatus, row.rejectionReason], ['APPROVED', null]);
});
test('front and back files are not guessed between', () => {
  const files = [
    { role: 'FRONT' as const, storageKey: null, legacyUrl: url('front') },
    { role: 'BACK' as const, storageKey: null, legacyUrl: url('back') },
  ];
  needsReconciliation(
    withRecord(allVerified(), verified('IDENTITY_DOCUMENT', 1, { files })),
    'SEVERAL_FILES',
    'IDENTITY_DOCUMENT',
  );
});
test('missing, flagged or inconsistent information needs reconciliation', () => {
  needsReconciliation(
    allVerified().filter((r) => r.type !== 'TAX_ID'),
    'NO_DOCUMENT',
    'TAX_ID',
  );
  const cases: [DocumentVersion, ProjectionProblemCode][] = [
    [verified('TAX_ID', 1, { files: [] }), 'NO_FILE'],
    [verified('TAX_ID', 1, { reconciliationRequired: true }), 'RECORD_FLAGGED'],
    [verified('TAX_ID', 1, { isCurrent: false }), 'INCONSISTENT_STATUS'],
    [record('TAX_ID', 1, { status: 'SUPERSEDED' }), 'INCONSISTENT_STATUS'],
    [verified('TAX_ID', 1, { status: 'EXPIRED' }), 'INCONSISTENT_STATUS'],
    [verified('DRIVING_LICENCE', 1, { expiresAt: null }), 'EXPIRY_MISSING'],
    [verified('DRIVER_SELFIE', 1, { expiresAt: PAST }), 'EXPIRY_NOT_REPRESENTABLE'],
  ];
  for (const [replacement, code] of cases) {
    needsReconciliation(withRecord(allVerified(), replacement), code, replacement.type);
  }
});
test('a stored expiry date is never silently dropped or moved for the same file', () => {
  const existing = { ...project(allVerified()), nationalIdExpiresAt: PAST };
  needsReconciliation(allVerified(), 'EXPIRY_CONFLICT', 'IDENTITY_DOCUMENT', existing);
  const moved = { ...project(allVerified()), drivingLicenseExpiresAt: PAST };
  needsReconciliation(allVerified(), 'EXPIRY_CONFLICT', 'DRIVING_LICENCE', moved);
  // A new file brings its own date, or none.
  const renewed = withRecord(
    allVerified().filter((r) => r.type !== 'IDENTITY_DOCUMENT'),
    verified('IDENTITY_DOCUMENT', 2),
  );
  assert.equal(project(renewed, existing).nationalIdExpiresAt, null);
});
test('SUSPENDED and TEMPORARILY_BLOCKED rows keep their status, restore value and reason', () => {
  for (const status of ['SUSPENDED', 'TEMPORARILY_BLOCKED'] as const) {
    const existing: LegacyDocumentProjection = {
      ...project(allVerified()),
      verificationStatus: status,
      previousVerificationStatus: 'APPROVED',
      rejectionReason: 'Safety report',
      reviewedAt: PAST,
    };
    const row = project(allVerified(), existing);
    assert.equal(row.verificationStatus, status);
    assert.equal(row.previousVerificationStatus, 'APPROVED');
    assert.equal(row.rejectionReason, 'Safety report');
    assert.deepEqual(row.reviewedAt, PAST);

    // Records that are no longer approved must not be unblocked back into an approval.
    const unreviewed = MANDATORY_DOCUMENT_TYPES.map((type) => record(type, 1));
    needsReconciliation(unreviewed, 'SUSPENSION_WOULD_RESTORE_APPROVAL', null, existing);
    const row2 = project(unreviewed, { ...existing, previousVerificationStatus: 'PENDING' });
    assert.equal(row2.verificationStatus, status);
  }
});

console.log('\nOld URL-based flow');
const submitted = (version = 1) =>
  MANDATORY_DOCUMENT_TYPES.map((type) => ({
    type,
    url: url(`${type}-v${version}`),
    expiresAt: type === 'DRIVING_LICENCE' ? FUTURE : null,
  }));
const legacyHistory = (): DocumentVersion[] =>
  MANDATORY_DOCUMENT_TYPES.map((type) =>
    record(type, 1, {
      reconciliationRequired: type === 'DRIVING_LICENCE' || type === 'IDENTITY_DOCUMENT',
    }),
  );
const legacyRow = (history: DocumentVersion[]) =>
  Object.fromEntries(
    MANDATORY_DOCUMENT_TYPES.map((type) => [
      LEGACY_COLUMNS[type].url,
      latestVersion(history, type)?.files[0].legacyUrl ?? null,
    ]),
  ) as unknown as Parameters<typeof planLegacyReview>[1];

test('each URL becomes a version; licence and identity are flagged', () => {
  const plan = planLegacySubmission([], 'driver-1', submitted());
  assert.deepEqual(
    plan.create.map((c) => [c.type, c.version, c.isCurrent, c.reconciliationReason !== null]),
    [
      ['DRIVING_LICENCE', 1, false, true],
      ['IDENTITY_DOCUMENT', 1, false, true],
      ['DRIVER_SELFIE', 1, false, false],
      ['PROOF_OF_ADDRESS', 1, false, false],
      ['TAX_ID', 1, false, false],
    ],
  );
});
test('only the documents that changed get a new version', () => {
  const documents = submitted().map((d) =>
    d.type === 'TAX_ID' ? { ...d, url: url('new-tax') } : d,
  );
  const plan = planLegacySubmission(legacyHistory(), 'driver-1', documents);
  assert.deepEqual(
    plan.create.map((c) => [c.type, c.version]),
    [['TAX_ID', 2]],
  );
  assert.deepEqual(
    plan.supersede.map((c) => c.id),
    ['TAX_ID-v1'],
  );
});
test('approval verifies the single-file documents; licence and ID are accepted, not VERIFIED', () => {
  const history = legacyHistory();
  const changes = planLegacyReview(history, legacyRow(history), 'APPROVE', reviewer);
  const after = apply(history, changes);
  assertValidHistory(after);
  assert.deepEqual(
    after.map((r) => [r.type, r.status, r.isCurrent, r.reviewedAt !== null]),
    [
      ['DRIVING_LICENCE', 'SUBMITTED', false, true],
      ['IDENTITY_DOCUMENT', 'SUBMITTED', false, true],
      ['DRIVER_SELFIE', 'VERIFIED', true, true],
      ['PROOF_OF_ADDRESS', 'VERIFIED', true, true],
      ['TAX_ID', 'VERIFIED', true, true],
    ],
  );
});
test('rejection rejects the pending versions and never a verified one', () => {
  const history = [...legacyHistory().filter((r) => r.type !== 'TAX_ID'), verified('TAX_ID', 1)];
  const changes = planLegacyReview(history, legacyRow(history), 'REJECT', {
    ...reviewer,
    reason: 'Blurred',
  });
  assert.deepEqual(
    changes.map((c) => [c.id, c.status]),
    history.filter((r) => r.type !== 'TAX_ID').map((r) => [r.id, 'REJECTED']),
  );
});
test('an expired document cannot be approved', () => {
  const history = legacyHistory().map((r) =>
    r.type === 'DRIVING_LICENCE' ? { ...r, expiresAt: PAST } : r,
  );
  assert.throws(
    () => planLegacyReview(history, legacyRow(history), 'APPROVE', reviewer),
    /expired/,
  );
});
test('KYC review cannot approve over a private document', () => {
  const history = [...legacyHistory(), record('TAX_ID', 2, { files: [privateFile()] })];
  assert.throws(
    () => planLegacyReview(history, legacyRow(legacyHistory()), 'APPROVE', reviewer),
    ConflictError,
  );
});
test('KYC review approves private documents only once all those shown are verified', () => {
  const pendingHistory = MANDATORY_DOCUMENT_TYPES.map((type) => privateVersion(type, 1));
  const row = project(pendingHistory) as Parameters<typeof planLegacyReview>[1];
  assert.throws(
    () => planLegacyReview(pendingHistory, row, 'APPROVE', reviewer),
    /not verified: DRIVING_LICENCE/,
  );
  assert.deepEqual(
    planLegacyReview(pendingHistory, row, 'REJECT', reviewer).map((c) => c.status),
    Array(5).fill('REJECTED'),
  );

  const done = MANDATORY_DOCUMENT_TYPES.map((type) => privateVerified(type, 1));
  assert.deepEqual(planLegacyReview(done, row, 'APPROVE', reviewer), []);
  assert.deepEqual(planLegacyReview(done, row, 'REJECT', reviewer), []);
});
test('a driver with no versions is reviewed as before', () => {
  for (const decision of ['APPROVE', 'REJECT'] as const) {
    assert.deepEqual(planLegacyReview([], legacyRow(legacyHistory()), decision, reviewer), []);
  }
});

console.log('\nSafety');
test('nothing mutates its input, and the same input gives the same result', () => {
  const history = deepFreeze([
    ...allVerified(),
    record('DRIVING_LICENCE', 2, { files: BOTH_SIDES }),
  ]);
  const existing = deepFreeze(project(allVerified()));
  const run = () => [
    nextDocumentVersion(history, 'TAX_ID'),
    planSubmission(history, { driverProfileId: 'driver-1', type: 'TAX_ID', expiresAt: null }),
    planApproval(history, 'DRIVING_LICENCE-v2', reviewer),
    planRejection(history, 'DRIVING_LICENCE-v2', { ...reviewer, reason: 'No' }),
    effectiveVerifiedDocument(history, 'TAX_ID', NOW),
    assessMandatoryDocuments(history, NOW),
    projectLegacyDocument({ history, existing, now: NOW }),
  ];
  assert.deepEqual(run(), run());
});
test('record order does not matter', () => {
  const history = [...allVerified(), record('DRIVING_LICENCE', 2)];
  const reversed = [...history].reverse();
  assert.deepEqual(project(reversed), project(history));
  assert.deepEqual(assessMandatoryDocuments(reversed, NOW), assessMandatoryDocuments(history, NOW));
});
test('the policies load no database, Redis, storage or configuration module', () => {
  const forbidden = /(@prisma|\.prisma|ioredis|bullmq|@aws-sdk|firebase|\/src\/config\/)/;
  assert.deepEqual(
    Object.keys(require.cache).filter((id) => forbidden.test(id.replace(/\\/g, '/'))),
    [],
  );
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
