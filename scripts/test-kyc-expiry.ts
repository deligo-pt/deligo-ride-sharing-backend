/**
 * Part 11, Phase 1.1 Step 1: the Driving Licence expiry date is mandatory in KYC submission.
 *
 * Covers the request schema (no I/O) and `KycService.submitAllDocuments` against a database:
 *  - a valid ISO 8601 UTC expiry is accepted and persisted to DriverDocument.drivingLicenseExpiresAt
 *  - a missing / null / empty / badly formatted expiry is rejected
 *  - the expiry stays optional for NATIONAL_ID, PROOF_OF_ADDRESS and TAX_ID
 *  - a re-submission without an expiry is rejected and leaves the stored row untouched
 *  - a re-submission with a new expiry stores the new date together with the new file
 *
 * Needs a LOCAL database and Redis (see scripts/helpers/local-only-env.ts, which refuses anything
 * else) and NODE_ENV=development. Everything it creates is removed at the end.
 * Run: `pnpm run test:kyc-expiry` (the script passes --transpile-only: type-checking is done by
 * `tsc`, and plain ts-node trips over the repo's `Express.Multer` typing outside `src/`).
 */
import './helpers/local-only-env';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { config } from '../src/config';
import prisma from '../src/config/db';
import { redis } from '../src/utils/redis';
import { BadRequestError } from '../src/utils/errors';
import { EXPIRY_REQUIRED_TYPES, REQUIRED_DOCUMENT_TYPES } from '../src/modules/kyc/kyc.constant';
import { KycService } from '../src/modules/kyc/kyc.service';
import { KycValidation } from '../src/modules/kyc/kyc.validation';
import type { DocumentType, SingleDocumentPayload } from '../src/modules/kyc/kyc.interface';

const RUN = crypto.randomBytes(3).toString('hex');
const EXPIRY_A = '2031-06-30T00:00:00.000Z';
const EXPIRY_B = '2033-01-15T12:30:00.000Z';

const storageBase = (
  config.rustfs.publicUrl ?? `${config.rustfs.endpoint.replace(/\/+$/, '')}/${config.rustfs.bucket}`
).replace(/\/+$/, '');
const fileUrl = (name: string): string => `${storageBase}/kyc-documents/${RUN}-${name}.jpg`;

let passed = 0;
let counter = 0;
const userIds: string[] = [];

const test = async (name: string, fn: () => Promise<void>): Promise<void> => {
  await fn();
  passed += 1;
  console.log(`✅ ${name}`);
};

type DocOverride = Partial<Record<DocumentType, Partial<SingleDocumentPayload> | null>>;

/** A complete, valid five-document submission. `null` drops a document, `{}` fields override. */
const buildDocuments = (version: string, overrides: DocOverride = {}): unknown[] =>
  REQUIRED_DOCUMENT_TYPES.flatMap((documentType) => {
    const override = overrides[documentType];
    if (override === null) return [];
    const base: Record<string, unknown> = {
      documentType,
      documentUrl: fileUrl(`${documentType.toLowerCase()}-${version}`),
    };
    if (documentType === 'DRIVING_LICENSE') base.expiryDate = EXPIRY_A;
    return [{ ...base, ...override }];
  });

const withLicence = (expiryDate: unknown): DocOverride => ({
  DRIVING_LICENSE: { expiryDate } as Partial<SingleDocumentPayload>,
});

/** Removes the key entirely, which is what a client omitting the field sends. */
const withoutLicenceExpiry = (version: string): unknown[] =>
  buildDocuments(version).map((doc) => {
    const { expiryDate: _omitted, ...rest } = doc as Record<string, unknown>;
    return (doc as { documentType: string }).documentType === 'DRIVING_LICENSE' ? rest : doc;
  });

const parse = (documents: unknown[]) => KycValidation.submitDocuments.body.safeParse({ documents });

const expiryIssues = (documents: unknown[]) => {
  const result = parse(documents);
  assert.equal(result.success, false);
  return result.error!.issues.filter((i) => i.path.includes('expiryDate'));
};

const makeDriver = async () => {
  const tag = `${RUN}${(counter += 1).toString(36)}`;
  const user = await prisma.user.create({
    data: {
      email: `kycexp.${tag}@deligo.test`,
      role: 'DRIVER',
      status: 'ACTIVE',
      isEmailVerified: true,
      referralCode: `KE${tag}`.toUpperCase().slice(0, 14),
    },
  });
  userIds.push(user.id);
  const profile = await prisma.driverProfile.create({
    data: { userId: user.id, kycStatus: 'APPROVED' },
  });
  return { userId: user.id, profileId: profile.id };
};

/** What the controller hands to the service: the schema's parsed output. */
const submit = async (userId: string, documents: unknown[]) => {
  const parsed = parse(documents);
  assert.equal(parsed.success, true, 'fixture must satisfy the request schema');
  return KycService.submitAllDocuments(userId, parsed.data!.documents);
};

const readState = async (userId: string, profileId: string) => {
  const [document, profile, user] = await Promise.all([
    prisma.driverDocument.findUnique({ where: { driverProfileId: profileId } }),
    prisma.driverProfile.findUniqueOrThrow({ where: { id: profileId } }),
    prisma.user.findUniqueOrThrow({ where: { id: userId } }),
  ]);
  return { document, kycStatus: profile.kycStatus, userStatus: user.status };
};

const main = async (): Promise<void> => {
  // ---- Request schema (no database) ---------------------------------------------------------

  await test('the licence is the only document type that requires an expiry', async () => {
    assert.deepEqual(EXPIRY_REQUIRED_TYPES, ['DRIVING_LICENSE']);
  });

  await test('valid licence expiry (ISO 8601 UTC) is accepted', async () => {
    for (const value of [EXPIRY_A, '2030-12-31T00:00:00Z', '2030-12-31T23:59:59.999Z']) {
      const result = parse(buildDocuments('v1', withLicence(value)));
      assert.equal(result.success, true, `${value} should be accepted`);
    }
  });

  await test('missing licence expiry is rejected, naming the field', async () => {
    const issues = expiryIssues(withoutLicenceExpiry('v1'));
    assert.equal(issues.length, 1);
    assert.deepEqual(issues[0].path.slice(0, 2), ['documents', 0]);
    assert.match(issues[0].message, /expiryDate is required for DRIVING_LICENSE/);
  });

  await test('null and empty licence expiry are rejected', async () => {
    for (const value of [null, '', '   ']) {
      assert.ok(
        expiryIssues(buildDocuments('v1', withLicence(value))).length >= 1,
        `${JSON.stringify(value)} should be rejected on expiryDate`,
      );
    }
  });

  await test('licence expiry that is not an ISO 8601 UTC datetime is rejected', async () => {
    const invalid = [
      'not-a-date',
      '2030-12-31', // date only
      '2030-12-31T00:00:00', // no UTC designator
      '2030-12-31T00:00:00+01:00', // offset, not UTC
      '2030-13-45T00:00:00Z', // impossible date
      '2030-02-31T00:00:00Z', // impossible calendar date
      '31/12/2030',
      1893456000000, // epoch number
    ];
    for (const value of invalid) {
      assert.ok(
        expiryIssues(buildDocuments('v1', withLicence(value))).length >= 1,
        `${JSON.stringify(value)} should be rejected`,
      );
    }
  });

  await test('expiry stays optional for NATIONAL_ID, PROOF_OF_ADDRESS and TAX_ID', async () => {
    // buildDocuments() sends no expiry for those three.
    assert.equal(parse(buildDocuments('v1')).success, true);
    // ...and a valid one is still accepted when a client does send it.
    const withDates = buildDocuments('v1', {
      NATIONAL_ID: { expiryDate: EXPIRY_B },
      PROOF_OF_ADDRESS: { expiryDate: EXPIRY_B },
      TAX_ID: { expiryDate: EXPIRY_B },
    });
    assert.equal(parse(withDates).success, true);
  });

  await test('an invalid expiry on an optional document is still rejected (unchanged)', async () => {
    const issues = expiryIssues(buildDocuments('v1', { NATIONAL_ID: { expiryDate: 'nope' } }));
    assert.ok(issues.length >= 1);
  });

  await test('document-set rules are unchanged (duplicates, missing documents)', async () => {
    assert.equal(parse(buildDocuments('v1', { TAX_ID: null })).success, false);
    const duplicated = [...buildDocuments('v1'), ...buildDocuments('v2').slice(0, 1)];
    assert.equal(parse(duplicated).success, false);
  });

  // ---- Service + database -------------------------------------------------------------------

  await test('first submission persists the licence expiry to drivingLicenseExpiresAt', async () => {
    const driver = await makeDriver();
    const saved = await submit(driver.userId, buildDocuments('v1'));
    assert.equal(saved.drivingLicenseExpiresAt?.toISOString(), EXPIRY_A);

    const state = await readState(driver.userId, driver.profileId);
    assert.equal(state.document?.drivingLicenseExpiresAt?.toISOString(), EXPIRY_A);
    assert.equal(state.document?.drivingLicenseUrl, fileUrl('driving_license-v1'));
    // Existing submission behaviour: the review restarts.
    assert.equal(state.document?.verificationStatus, 'PENDING');
    assert.equal(state.kycStatus, 'UNDER_REVIEW');
    assert.equal(state.userStatus, 'PENDING_VERIFICATION');
    // The other three expiry columns are not part of this step and stay empty.
    assert.equal(state.document?.nationalIdExpiresAt, null);
    assert.equal(state.document?.proofOfAddressExpiresAt, null);
    assert.equal(state.document?.taxIdExpiresAt, null);
  });

  await test('service rejects a missing licence expiry and writes nothing', async () => {
    const driver = await makeDriver();
    // Bypass the schema: the service must defend itself.
    const documents = (withoutLicenceExpiry('v1') as SingleDocumentPayload[]).map((d) => ({
      ...d,
    }));
    await assert.rejects(
      () => KycService.submitAllDocuments(driver.userId, documents),
      (err: unknown) => err instanceof BadRequestError && err.statusCode === 400,
    );
    const state = await readState(driver.userId, driver.profileId);
    assert.equal(state.document, null);
    assert.equal(state.kycStatus, 'APPROVED');
    assert.equal(state.userStatus, 'ACTIVE');
  });

  await test('service enforces the strict ISO 8601 UTC format and writes nothing', async () => {
    const driver = await makeDriver();
    const invalid: unknown[] = [
      undefined,
      null,
      '',
      '   ',
      'garbage',
      '2030-12-31', // date only
      '2030-12-31T00:00:00', // no Z
      '2030-12-31T00:00:00+01:00', // offset
      '2030-12-31T00:00:00-00:00', // offset form of UTC
      '2030-12-31 00:00:00Z', // space instead of T
      '2030-02-31T00:00:00Z', // impossible calendar date
      '31/12/2030',
      1893456000000,
    ];
    for (const bad of invalid) {
      const documents = (buildDocuments('v1', withLicence(bad)) as SingleDocumentPayload[]).map(
        (d) => ({ ...d }),
      );
      await assert.rejects(
        () => KycService.submitAllDocuments(driver.userId, documents),
        (err: unknown) => err instanceof BadRequestError && err.statusCode === 400,
        `service must reject ${JSON.stringify(bad)}`,
      );
    }
    assert.equal((await readState(driver.userId, driver.profileId)).document, null);
  });

  await test('service accepts the strict format, with and without milliseconds', async () => {
    for (const value of ['2031-06-30T00:00:00Z', '2031-06-30T00:00:00.000Z']) {
      const driver = await makeDriver();
      const documents = (buildDocuments('v1', withLicence(value)) as SingleDocumentPayload[]).map(
        (d) => ({ ...d }),
      );
      const saved = await KycService.submitAllDocuments(driver.userId, documents);
      assert.equal(saved.drivingLicenseExpiresAt?.toISOString(), '2031-06-30T00:00:00.000Z');
    }
  });

  await test('re-submission without a licence expiry is rejected; stored row is untouched', async () => {
    const driver = await makeDriver();
    await submit(driver.userId, buildDocuments('v1'));
    // An administrator approves the first submission.
    await prisma.driverDocument.update({
      where: { driverProfileId: driver.profileId },
      data: { verificationStatus: 'APPROVED', reviewNote: 'ok', reviewedAt: new Date() },
    });
    await prisma.driverProfile.update({
      where: { id: driver.profileId },
      data: { kycStatus: 'APPROVED' },
    });
    await prisma.user.update({ where: { id: driver.userId }, data: { status: 'ACTIVE' } });
    const before = await readState(driver.userId, driver.profileId);

    // A NEW licence file with no expiry: schema rejects it...
    const nextDocs = withoutLicenceExpiry('v2');
    assert.equal(parse(nextDocs).success, false);
    // ...and so does the service if the schema were bypassed.
    await assert.rejects(
      () => KycService.submitAllDocuments(driver.userId, nextDocs as SingleDocumentPayload[]),
      (err: unknown) => err instanceof BadRequestError,
    );

    const after = await readState(driver.userId, driver.profileId);
    assert.deepEqual(after, before, 'nothing may change on a rejected re-submission');
    assert.equal(after.document?.drivingLicenseExpiresAt?.toISOString(), EXPIRY_A);
    assert.equal(after.document?.drivingLicenseUrl, fileUrl('driving_license-v1'));
    assert.equal(after.document?.verificationStatus, 'APPROVED');
    assert.equal(after.kycStatus, 'APPROVED');
    assert.equal(after.userStatus, 'ACTIVE');
  });

  await test('re-submission with a new expiry persists the new date with the new file', async () => {
    const driver = await makeDriver();
    await submit(driver.userId, buildDocuments('v1'));
    const saved = await submit(
      driver.userId,
      buildDocuments('v2', withLicence(EXPIRY_B) as DocOverride),
    );
    assert.equal(saved.drivingLicenseExpiresAt?.toISOString(), EXPIRY_B);

    const state = await readState(driver.userId, driver.profileId);
    assert.equal(state.document?.drivingLicenseExpiresAt?.toISOString(), EXPIRY_B);
    assert.equal(state.document?.drivingLicenseUrl, fileUrl('driving_license-v2'));
    assert.equal(state.document?.verificationStatus, 'PENDING');
    assert.equal(state.kycStatus, 'UNDER_REVIEW');
    assert.equal(
      await prisma.driverDocument.count({ where: { driverProfileId: driver.profileId } }),
      1,
    );
  });

  await test('re-submission with the same expiry and a new file is accepted', async () => {
    const driver = await makeDriver();
    await submit(driver.userId, buildDocuments('v1'));
    await submit(driver.userId, buildDocuments('v2'));
    const state = await readState(driver.userId, driver.profileId);
    assert.equal(state.document?.drivingLicenseExpiresAt?.toISOString(), EXPIRY_A);
    assert.equal(state.document?.drivingLicenseUrl, fileUrl('driving_license-v2'));
  });

  console.log(`\n${passed} tests passed`);
};

const cleanup = async (): Promise<void> => {
  const owned = { driverProfile: { userId: { in: userIds } } };
  await prisma.driverDocumentFile.deleteMany({ where: { documentRecord: owned } });
  await prisma.driverDocumentRecord.deleteMany({ where: owned });
  await prisma.user.deleteMany({ where: { id: { in: userIds } } });
};

main()
  .then(async () => {
    await cleanup();
    await prisma.$disconnect();
    redis.disconnect();
    process.exit(0);
  })
  .catch(async (err) => {
    console.error('❌ Test run failed:', err);
    await cleanup().catch(() => undefined);
    await prisma.$disconnect().catch(() => undefined);
    redis.disconnect();
    process.exit(1);
  });
