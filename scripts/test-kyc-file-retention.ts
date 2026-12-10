/**
 * A KYC resubmission must never delete a previously uploaded file. Runs the real
 * `KycService.submitAllDocuments` and the real storage utility over an in-memory bucket and
 * in-memory rows: no database, Redis, queue or storage server.
 *
 *   npm run test:kyc-file-retention
 */
import { db, storage } from './helpers/kyc-retention-test-env';
import assert from 'node:assert/strict';
import { KycService } from '../src/modules/kyc/kyc.service';
import { KycValidation } from '../src/modules/kyc/kyc.validation';
import { REQUIRED_KYC_DOCUMENTS } from '../src/modules/kyc/kyc.constant';
import type { SingleDocumentPayload } from '../src/modules/kyc/kyc.interface';
import { uploadToRustFS } from '../src/utils/rustfs.util';

const COLUMNS = {
  DRIVING_LICENSE: 'drivingLicenseUrl',
  NATIONAL_ID: 'nationalIdUrl',
  DRIVER_SELFIE: 'driverSelfieUrl',
  PROOF_OF_ADDRESS: 'proofOfAddressUrl',
  TAX_ID: 'taxIdUrl',
} as const;

const uploadSet = async (): Promise<{ keys: string[]; documents: SingleDocumentPayload[] }> => {
  const uploaded = await Promise.all(
    REQUIRED_KYC_DOCUMENTS.map(async (required) => {
      const { key, url } = await uploadToRustFS(
        { buffer: Buffer.from(required.type), originalname: 'a.pdf', mimetype: 'application/pdf' },
        'kyc-documents',
      );
      const document: SingleDocumentPayload = {
        documentType: required.type,
        documentUrl: url,
        ...(required.requiresExpiry ? { expiryDate: '2035-12-31T00:00:00Z' } : {}),
      };
      return { key, document };
    }),
  );
  return { keys: uploaded.map((u) => u.key), documents: uploaded.map((u) => u.document) };
};

const submit = async (documents: SingleDocumentPayload[]) => {
  assert.ok(KycValidation.submitDocuments.body.safeParse({ documents }).success);
  const saved = await KycService.submitAllDocuments('user-1', documents);
  // A background delete would be fire-and-forget: let it run before looking at the bucket.
  await new Promise((resolve) => setImmediate(resolve));
  return saved;
};

const assertStored = (documents: SingleDocumentPayload[]): void => {
  for (const { documentType, documentUrl } of documents) {
    assert.equal(db.document?.[COLUMNS[documentType]], documentUrl, documentType);
  }
};

const assertRetained = (keys: string[]): void => {
  for (const key of keys) assert.ok(storage.objects.has(key), `deleted from storage: ${key}`);
  assert.ok(!storage.commands.includes('DeleteObjectCommand'), 'a delete was sent to storage');
};

let passed = 0;
const test = async (name: string, fn: () => Promise<void>): Promise<void> => {
  await fn();
  passed += 1;
  console.log(`  ✅ ${name}`);
};

async function main(): Promise<void> {
  console.log('🧪 KYC file retention tests\n');

  const first = await uploadSet();
  const second = await uploadSet();
  const third = await uploadSet();

  await test('the first submission stores its five references', async () => {
    await submit(first.documents);
    assertStored(first.documents);
    assertRetained(first.keys);
  });

  await test('a replacement succeeds and every old file still exists', async () => {
    Object.assign(db.document!, { verificationStatus: 'REJECTED', rejectionReason: 'Blurred' });
    db.calls.length = 0;

    const saved = await submit(second.documents);

    assert.equal(saved.id, 'document-1');
    assertStored(second.documents);
    assertRetained([...first.keys, ...second.keys]);
    // The rest of the submission is as before: lock first, same writes, same resulting standing.
    assert.deepEqual(db.calls, [
      'lockUserSessions',
      'driverDocument.upsert',
      'driverProfile.update',
      'user.update',
    ]);
    assert.equal(saved.verificationStatus, 'PENDING');
    assert.equal(saved.rejectionReason, null);
    assert.equal(db.profile.kycStatus, 'UNDER_REVIEW');
    assert.equal(db.user.status, 'PENDING_VERIFICATION');
  });

  await test('replacing one document keeps the replaced file and the re-used ones', async () => {
    const documents = [third.documents[0], ...second.documents.slice(1)];
    await submit(documents);
    assertStored(documents);
    assertRetained([...first.keys, ...second.keys, ...third.keys]);
  });

  console.log(`\n✅ ${passed} KYC file retention tests passed`);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
  console.error('❌ KYC file retention tests failed:', err);
  process.exit(1);
});
