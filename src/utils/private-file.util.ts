/**
 * Operator and Vehicle documents in the private bucket. A file is uploaded first, which returns a
 * storage key; the business request then names that key. Public URLs are refused. Keys are scoped to
 * the owning Operator (`<scope>/<operatorId>/...`), and no key outside that folder is ever accepted
 * or signed. Driver Documents have their own module. Never log a key or a signed URL.
 */
import { createHash, randomUUID } from 'crypto';
import { z } from 'zod';
import { AppError, BadRequestError, NotFoundError } from './errors';
import { detectFileType, FILE_EXTENSIONS } from './file-signature.util';
import {
  headPrivateObject,
  putPrivateObject,
  requirePrivateBucket,
  signPrivateDownloadUrl,
} from './private-storage.util';

export type PrivateFileScope = 'operator-documents' | 'vehicle-documents';

const KEY_NAME = /^(?:[A-Z_]+\/)?[0-9a-f-]{36}\.[a-z]+$/;

/** The request field that names an uploaded private file. Ownership is checked by the service. */
export const privateStorageKeySchema = (): z.ZodString =>
  z
    .string({ error: 'Must be a storageKey returned by the private upload endpoint' })
    .trim()
    .min(1, 'Must be a storageKey returned by the private upload endpoint')
    .max(300, 'Must be a storageKey returned by the private upload endpoint');

const isOwnedKey = (scope: PrivateFileScope, ownerId: string, key: string): boolean => {
  const folder = `${scope}/${ownerId}/`;
  return key.startsWith(folder) && KEY_NAME.test(key.slice(folder.length));
};

export const storePrivateFile = async (input: {
  scope: PrivateFileScope;
  ownerId: string;
  /** A sub-folder and part of the download file name. Upper snake case. */
  category?: string;
  userId: string;
  file: { buffer: Buffer; mimetype: string };
}): Promise<{ storageKey: string; mimeType: string; sizeBytes: number }> => {
  requirePrivateBucket();
  const { scope, ownerId, category, userId, file } = input;

  const mimeType = detectFileType(file.buffer);
  const declared = file.mimetype === 'image/jpg' ? 'image/jpeg' : file.mimetype;
  if (!mimeType || mimeType !== declared) {
    throw new BadRequestError(
      'The file content does not match its type (JPEG, PNG, WEBP or PDF).',
      undefined,
      'INVALID_FILE_CONTENT',
    );
  }

  // Nothing from the client's file name goes into the key.
  const extension = FILE_EXTENSIONS[mimeType];
  const folder = category ? `${scope}/${ownerId}/${category}` : `${scope}/${ownerId}`;
  const storageKey = `${folder}/${randomUUID()}.${extension}`;
  const disposition = mimeType === 'application/pdf' ? 'attachment' : 'inline';
  const name = (category ?? 'document').toLowerCase().replace(/_/g, '-');

  await putPrivateObject({
    key: storageKey,
    body: file.buffer,
    contentType: mimeType,
    contentDisposition: `${disposition}; filename="${name}.${extension}"`,
    metadata: {
      'uploaded-by': userId,
      sha256: createHash('sha256').update(file.buffer).digest('hex'),
    },
  });

  return { storageKey, mimeType, sizeBytes: file.buffer.length };
};

/** Every supplied value must be a key in the owner's folder that holds a file. */
export const assertPrivateFiles = async (
  scope: PrivateFileScope,
  ownerId: string,
  fields: Record<string, string | undefined>,
): Promise<void> => {
  for (const [field, key] of Object.entries(fields)) {
    if (key === undefined) continue;
    if (!isOwnedKey(scope, ownerId, key)) {
      throw new BadRequestError(
        `${field} must be a storageKey returned by the private upload endpoint. URLs are not accepted.`,
        { field },
        'PRIVATE_FILE_REQUIRED',
      );
    }
    if (!(await headPrivateObject(key))) {
      throw new BadRequestError(
        `${field} names a file that was not uploaded.`,
        { field },
        'PRIVATE_FILE_NOT_FOUND',
      );
    }
  }
};

/** A short-lived link to a stored value. Rows written before private storage hold a URL: no link. */
export const signStoredFile = async (
  scope: PrivateFileScope,
  ownerId: string,
  stored: string,
): Promise<{ url: string; expiresAt: Date }> => {
  if (/^https?:\/\//i.test(stored)) {
    throw new AppError('This is a legacy file with no private download.', 409, 'LEGACY_FILE');
  }
  if (!isOwnedKey(scope, ownerId, stored)) throw new NotFoundError('Document file');
  return signPrivateDownloadUrl(stored);
};
