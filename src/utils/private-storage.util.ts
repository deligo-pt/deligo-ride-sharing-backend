import { config } from '../config';
import type {
  StoredObjectInfo,
  StoredObjectPage,
} from '../infrastructure/storage/file-storage.provider';
import { fileStorage } from '../infrastructure/storage/s3-file-storage.provider';
import { AppError } from './errors';

export const privateStorageUnavailable = (): AppError =>
  new AppError(
    'Document storage is temporarily unavailable. Please try again later.',
    503,
    'PRIVATE_STORAGE_UNAVAILABLE',
  );

export const requirePrivateBucket = (): string => {
  const { privateBucket } = config.rustfs;
  if (!privateBucket) throw privateStorageUnavailable();
  return privateBucket;
};

export const putPrivateObject = async (object: {
  key: string;
  body: Buffer;
  contentType: string;
  contentDisposition: string;
  metadata: Record<string, string>;
}): Promise<void> => {
  const bucket = requirePrivateBucket();
  try {
    await fileStorage.put({ bucket, ...object });
  } catch (err) {
    console.error('❌ Private storage upload failed:', (err as Error).name);
    throw privateStorageUnavailable();
  }
};

export const headPrivateObject = async (key: string): Promise<StoredObjectInfo | null> => {
  const bucket = requirePrivateBucket();
  try {
    return await fileStorage.head(bucket, key);
  } catch (err) {
    console.error('❌ Private storage lookup failed:', (err as Error).name);
    throw privateStorageUnavailable();
  }
};

export const listPrivateObjects = async (
  prefix: string,
  token?: string,
  pageSize = 500,
): Promise<StoredObjectPage> => {
  const bucket = requirePrivateBucket();
  try {
    return await fileStorage.list(bucket, prefix, token, pageSize);
  } catch (err) {
    console.error('❌ Private storage listing failed:', (err as Error).name);
    throw privateStorageUnavailable();
  }
};

export const deletePrivateObject = async (key: string): Promise<void> => {
  const bucket = requirePrivateBucket();
  try {
    await fileStorage.delete(bucket, key);
  } catch (err) {
    console.error('❌ Private storage delete failed:', (err as Error).name);
    throw privateStorageUnavailable();
  }
};

/** A link that reads one private object until it expires. It cannot be revoked before then. */
export const signPrivateDownloadUrl = async (
  key: string,
): Promise<{ url: string; expiresAt: Date }> => {
  const bucket = requirePrivateBucket();
  const { signingEndpoint, signedUrlTtlSeconds } = config.rustfs;
  if (!signingEndpoint) throw privateStorageUnavailable();

  const signingDate = new Date(Math.floor(Date.now() / 1000) * 1000);
  try {
    const url = await fileStorage.signReadUrl({
      bucket,
      key,
      endpoint: signingEndpoint,
      expiresInSeconds: signedUrlTtlSeconds,
      signingDate,
    });
    return { url, expiresAt: new Date(signingDate.getTime() + signedUrlTtlSeconds * 1000) };
  } catch (err) {
    console.error('❌ Signing a private download link failed:', (err as Error).name);
    throw privateStorageUnavailable();
  }
};

export const ensurePrivateBucketExists = async (): Promise<void> => {
  const bucket = config.rustfs.privateBucket;
  if (!bucket) {
    console.warn('⚠️  RUSTFS_PRIVATE_BUCKET is not set: Driver Document uploads are disabled');
    return;
  }

  try {
    if (await fileStorage.bucketExists(bucket)) {
      console.info('✅ RustFS private bucket is ready');
      return;
    }
    if (config.isProduction) {
      console.error('❌ RustFS private bucket is not available: NotFound');
      return;
    }
  } catch (err) {
    console.error('❌ RustFS private bucket is not available:', (err as Error).name);
    return;
  }

  try {
    await fileStorage.createBucket(bucket);
    console.info('✅ RustFS private bucket created');
  } catch (err) {
    console.error('❌ Failed to create the RustFS private bucket:', (err as Error).name);
  }
};
