export const ALLOWED_UPLOAD_FOLDERS = [
  'kyc-documents',
  'vehicle-photos',
  'vehicle-documents',
  'avatars',
  'fleet-documents',
  'support-attachments',
  'association-contracts',
] as const;

export type UploadFolder = (typeof ALLOWED_UPLOAD_FOLDERS)[number] | 'general';

export const DEFAULT_UPLOAD_FOLDER = 'general' satisfies UploadFolder;

export const MAX_MULTIPLE_FILES = 10;
