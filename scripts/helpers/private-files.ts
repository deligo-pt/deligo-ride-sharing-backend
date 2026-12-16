// Private storage for tests that name uploaded files: the in-memory fake, plus a way to put a file
// there without going through an upload request. Import it after './local-only-env' and before
// anything from `src/`. Nothing is ever sent anywhere.
import { createHash } from 'node:crypto';
import { storage } from './driver-document-upload-test-env';

export { storage };

/** The storage key of a file "uploaded" to `folder`. The same folder and name give the same key. */
export const stagedKey = (folder: string, name: string): string => {
  const hex = createHash('sha256').update(name).digest('hex');
  const id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
  const Key = `${folder}/${id}.pdf`;
  if (!storage.puts.some((put) => put.Key === Key)) {
    storage.puts.push({
      Bucket: 'private-bucket',
      Key,
      Body: Buffer.from('%PDF-1.4 test'),
      ContentType: 'application/pdf',
      LastModified: new Date(),
    });
  }
  return Key;
};

export const operatorFileKey = (operatorId: string, name: string): string =>
  stagedKey(`operator-documents/${operatorId}`, name);

export const vehicleFileKey = (operatorId: string, name: string): string =>
  stagedKey(`vehicle-documents/${operatorId}`, name);
