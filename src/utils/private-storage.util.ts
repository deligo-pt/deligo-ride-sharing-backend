/**
 * Storage in the PRIVATE bucket (`RUSTFS_PRIVATE_BUCKET`), used only by Driver Documents. The one
 * URL it hands out is a short-lived signed download link; it sets no bucket policy or ACL. The only
 * delete is `deletePrivateObject`, for the orphaned upload cleanup. Everything else keeps using
 * `rustfs.util.ts` and the public bucket; never pass a private key to its functions. Never log a key
 * or a signed URL.
 */
import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { config } from '../config';
import { AppError } from './errors';
import { rustfsClient } from './rustfs.util';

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
  /** Stored on the object, so a download link does not have to carry it. */
  contentDisposition: string;
  metadata: Record<string, string>;
}): Promise<void> => {
  const bucket = requirePrivateBucket();
  try {
    await rustfsClient.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: object.key,
        Body: object.body,
        ContentType: object.contentType,
        ContentDisposition: object.contentDisposition,
        Metadata: object.metadata,
      }),
    );
  } catch (err) {
    // The error name only: the message can carry the endpoint or the object key.
    console.error('❌ Private storage upload failed:', (err as Error).name);
    throw privateStorageUnavailable();
  }
};

export interface PrivateObjectInfo {
  contentType: string | undefined;
  sizeBytes: number | undefined;
  lastModified: Date | undefined;
  metadata: Record<string, string>;
}

/** What is stored under a key, or null when nothing is. */
export const headPrivateObject = async (key: string): Promise<PrivateObjectInfo | null> => {
  const bucket = requirePrivateBucket();
  try {
    const head = await rustfsClient.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
    return {
      contentType: head.ContentType,
      sizeBytes: head.ContentLength,
      lastModified: head.LastModified,
      metadata: head.Metadata ?? {},
    };
  } catch (err) {
    const status = (err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
    if (status === 404) return null;
    console.error('❌ Private storage lookup failed:', (err as Error).name);
    throw privateStorageUnavailable();
  }
};

export interface PrivateObjectPage {
  objects: { key: string; lastModified: Date | undefined }[];
  /** Absent on the last page. */
  nextToken: string | undefined;
}

/** One page of what is stored under a prefix. */
export const listPrivateObjects = async (
  prefix: string,
  token?: string,
  pageSize = 500,
): Promise<PrivateObjectPage> => {
  const bucket = requirePrivateBucket();
  try {
    const page = await rustfsClient.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: prefix,
        ContinuationToken: token,
        MaxKeys: pageSize,
      }),
    );
    return {
      objects: (page.Contents ?? []).flatMap(({ Key, LastModified }) =>
        Key ? [{ key: Key, lastModified: LastModified }] : [],
      ),
      nextToken: page.IsTruncated ? page.NextContinuationToken : undefined,
    };
  } catch (err) {
    console.error('❌ Private storage listing failed:', (err as Error).name);
    throw privateStorageUnavailable();
  }
};

export const deletePrivateObject = async (key: string): Promise<void> => {
  const bucket = requirePrivateBucket();
  try {
    await rustfsClient.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
  } catch (err) {
    console.error('❌ Private storage delete failed:', (err as Error).name);
    throw privateStorageUnavailable();
  }
};

let signer: { endpoint: string; client: S3Client } | undefined;

/** A client that only signs: the signature covers the host, so it uses the clients' address. */
const signingClient = (endpoint: string): S3Client => {
  if (signer?.endpoint !== endpoint) {
    const { region, accessKey, secretKey } = config.rustfs;
    signer = {
      endpoint,
      client: new S3Client({
        endpoint,
        region,
        credentials: { accessKeyId: accessKey, secretAccessKey: secretKey },
        forcePathStyle: true,
        // Otherwise the link asks the storage server for checksums the caller will not verify, and
        // carries the checksum of an empty request body.
        requestChecksumCalculation: 'WHEN_REQUIRED',
        responseChecksumValidation: 'WHEN_REQUIRED',
      }),
    };
  }
  return signer.client;
};

/**
 * A link that reads one private object until it expires. It cannot be revoked before then. The
 * content type and disposition are the ones stored with the object at upload. `Cache-Control` has to
 * be asked for in the link, because RustFS (1.0.0-beta.10) does not return a stored one.
 */
export const signPrivateDownloadUrl = async (
  key: string,
): Promise<{ url: string; expiresAt: Date }> => {
  const bucket = requirePrivateBucket();
  const { signingEndpoint, signedUrlTtlSeconds } = config.rustfs;
  if (!signingEndpoint) throw privateStorageUnavailable();

  // Signatures carry whole seconds, so the reported expiry does too.
  const signingDate = new Date(Math.floor(Date.now() / 1000) * 1000);
  try {
    const url = await getSignedUrl(
      signingClient(signingEndpoint),
      new GetObjectCommand({ Bucket: bucket, Key: key, ResponseCacheControl: 'no-store' }),
      { expiresIn: signedUrlTtlSeconds, signingDate },
    );
    return { url, expiresAt: new Date(signingDate.getTime() + signedUrlTtlSeconds * 1000) };
  } catch (err) {
    console.error('❌ Signing a private download link failed:', (err as Error).name);
    throw privateStorageUnavailable();
  }
};

/** Startup check. In production the bucket must be provisioned beforehand; it is not created here. */
export const ensurePrivateBucketExists = async (): Promise<void> => {
  const bucket = config.rustfs.privateBucket;
  if (!bucket) {
    console.warn('⚠️  RUSTFS_PRIVATE_BUCKET is not set: Driver Document uploads are disabled');
    return;
  }

  try {
    await rustfsClient.send(new HeadBucketCommand({ Bucket: bucket }));
    console.info('✅ RustFS private bucket is ready');
    return;
  } catch (err) {
    const status = (err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
    if (status !== 404 || config.isProduction) {
      console.error('❌ RustFS private bucket is not available:', (err as Error).name);
      return;
    }
  }

  try {
    await rustfsClient.send(new CreateBucketCommand({ Bucket: bucket }));
    console.info('✅ RustFS private bucket created');
  } catch (err) {
    console.error('❌ Failed to create the RustFS private bucket:', (err as Error).name);
  }
};
