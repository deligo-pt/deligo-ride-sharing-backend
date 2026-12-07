import { createHash, randomUUID } from 'crypto';
import type { DriverDocumentFileRole, DriverDocumentType, UserRole } from '@prisma/client';
import prisma from '../../config/db';
import { AppError, BadRequestError, NotFoundError } from '../../utils/errors';
import { detectFileType, FILE_EXTENSIONS } from '../../utils/file-signature.util';
import {
  putPrivateObject,
  requirePrivateBucket,
  signPrivateDownloadUrl,
} from '../../utils/private-storage.util';
import { isAdminRole } from '../../utils/roles';
import { auditAdminDocumentDownload } from './driver-document.audit';
import type { UploadDocumentFileInput } from './driver-document.validation';

export interface UploadedDocumentFile {
  storageKey: string;
  documentType: DriverDocumentType;
  role: DriverDocumentFileRole;
  mimeType: string;
  sizeBytes: number;
  contentSha256: string;
}

const invalidContent = (message: string): BadRequestError =>
  new BadRequestError(message, undefined, 'INVALID_FILE_CONTENT');

/**
 * Stores one file of a Driver document in private storage. It writes no database row: submission
 * will take the key later. The key sits under the caller's own driver profile, and the same facts
 * are kept as object metadata, so a submission can check ownership without trusting the client.
 */
const uploadDocumentFile = async (
  userId: string,
  file: { buffer: Buffer; mimetype: string },
  { documentType, role }: UploadDocumentFileInput,
): Promise<UploadedDocumentFile> => {
  requirePrivateBucket();

  const profile = await prisma.driverProfile.findUnique({
    where: { userId },
    select: { id: true, isDeleted: true },
  });
  if (!profile || profile.isDeleted) throw new NotFoundError('Driver profile');

  const mimeType = detectFileType(file.buffer);
  const declared = file.mimetype === 'image/jpg' ? 'image/jpeg' : file.mimetype;
  if (!mimeType || mimeType !== declared) {
    throw invalidContent('The file content does not match its type (JPEG, PNG, WEBP or PDF).');
  }
  if (documentType === 'DRIVER_SELFIE' && mimeType === 'application/pdf') {
    throw invalidContent('The driver selfie must be an image (JPEG, PNG or WEBP).');
  }

  // Nothing from the client's file name goes into the key.
  const storageKey = `driver-documents/${profile.id}/${documentType}/${randomUUID()}.${FILE_EXTENSIONS[mimeType]}`;
  const contentSha256 = createHash('sha256').update(file.buffer).digest('hex');

  await putPrivateObject({
    key: storageKey,
    body: file.buffer,
    contentType: mimeType,
    metadata: {
      'uploaded-by': userId,
      'document-type': documentType,
      'file-role': role,
      sha256: contentSha256,
    },
  });

  return {
    storageKey,
    documentType,
    role,
    mimeType,
    sizeBytes: file.buffer.length,
    contentSha256,
  };
};

/**
 * A signed link to one private file, for its own driver or an admin. The caller names a file row,
 * never a key. Anyone else's file looks exactly like a missing one.
 */
const createDownloadUrl = async (
  actor: { id: string; role: UserRole; ip?: string },
  fileId: string,
): Promise<{ url: string; expiresAt: Date }> => {
  const file = await prisma.driverDocumentFile.findUnique({
    where: { id: fileId },
    select: {
      id: true,
      role: true,
      storageKey: true,
      mimeType: true,
      documentRecord: {
        select: {
          id: true,
          type: true,
          driverProfileId: true,
          driverProfile: { select: { userId: true, isDeleted: true } },
        },
      },
    },
  });

  const asAdmin = isAdminRole(actor.role);
  const record = file?.documentRecord;
  if (
    !file ||
    !record ||
    record.driverProfile.isDeleted ||
    (!asAdmin && record.driverProfile.userId !== actor.id)
  ) {
    throw new NotFoundError('Document file');
  }

  // A legacy file lives in the public bucket or elsewhere. No key is derived from its URL, and the
  // URL is not passed on here: the existing KYC endpoints still return it.
  if (!file.storageKey) {
    throw new AppError(
      'This is a legacy file with no private download. Use the existing KYC document endpoints.',
      409,
      'LEGACY_FILE',
    );
  }

  // Never sign a key outside this driver's own folder, whatever the row says.
  if (!file.storageKey.startsWith(`driver-documents/${record.driverProfileId}/`)) {
    console.error(`❌ Document file ${file.id} names a key outside its driver's folder`);
    throw new NotFoundError('Document file');
  }

  const extension = file.storageKey.slice(file.storageKey.lastIndexOf('.') + 1);
  const name = `${record.type}-${file.role}`.toLowerCase().replace(/_/g, '-');
  const disposition = file.mimeType === 'application/pdf' ? 'attachment' : 'inline';

  const link = await signPrivateDownloadUrl({
    key: file.storageKey,
    contentType: file.mimeType ?? undefined,
    contentDisposition: `${disposition}; filename="${name}.${/^[a-z]+$/.test(extension) ? extension : 'bin'}"`,
  });

  if (asAdmin) {
    auditAdminDocumentDownload({
      actorId: actor.id,
      actorRole: actor.role,
      ip: actor.ip,
      fileId: file.id,
      documentRecordId: record.id,
      driverProfileId: record.driverProfileId,
      documentType: record.type,
      fileRole: file.role,
      linkExpiresAt: link.expiresAt,
    });
  }

  return link;
};

export const DriverDocumentService = {
  uploadDocumentFile,
  createDownloadUrl,
};
