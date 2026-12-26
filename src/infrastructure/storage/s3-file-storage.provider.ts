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
import { config } from '../../config';
import { callProvider } from '../providers/provider.client';
import type { FileStorageProvider } from './file-storage.provider';

const { endpoint, region, accessKey, secretKey } = config.rustfs;
const credentials = { accessKeyId: accessKey, secretAccessKey: secretKey };

const client = new S3Client({
  endpoint,
  region,
  credentials,
  forcePathStyle: true,
  requestHandler: { connectionTimeout: 5_000, requestTimeout: 30_000 },
});

const MISSING_NAMES = new Set(['NotFound', 'NoSuchBucket', 'NoSuchKey']);

const isMissing = (err: unknown): boolean => {
  const { name, $metadata } = err as { name?: string; $metadata?: { httpStatusCode?: number } };
  return $metadata?.httpStatusCode === 404 || MISSING_NAMES.has(name ?? '');
};

const call = <T>(operation: string, work: () => Promise<T>): Promise<T> =>
  callProvider({ provider: 'OBJECT_STORAGE', operation }, work);

let signer: { endpoint: string; client: S3Client } | undefined;

const signingClient = (address: string): S3Client => {
  if (signer?.endpoint !== address) {
    signer = {
      endpoint: address,
      client: new S3Client({
        endpoint: address,
        region,
        credentials,
        forcePathStyle: true,
        requestChecksumCalculation: 'WHEN_REQUIRED',
        responseChecksumValidation: 'WHEN_REQUIRED',
      }),
    };
  }
  return signer.client;
};

/** RustFS, or any other S3-compatible service. */
export const fileStorage: FileStorageProvider = {
  async put(input) {
    await call('put', () =>
      client.send(
        new PutObjectCommand({
          Bucket: input.bucket,
          Key: input.key,
          Body: input.body,
          ContentType: input.contentType,
          ...(input.contentDisposition && { ContentDisposition: input.contentDisposition }),
          ...(input.metadata && { Metadata: input.metadata }),
        }),
      ),
    );
  },

  async head(bucket, key) {
    try {
      const head = await call('head', () =>
        client.send(new HeadObjectCommand({ Bucket: bucket, Key: key })),
      );
      return {
        contentType: head.ContentType,
        sizeBytes: head.ContentLength,
        lastModified: head.LastModified,
        metadata: head.Metadata ?? {},
      };
    } catch (err) {
      if (isMissing(err)) return null;
      throw err;
    }
  },

  async list(bucket, prefix, token, pageSize) {
    const page = await call('list', () =>
      client.send(
        new ListObjectsV2Command({
          Bucket: bucket,
          Prefix: prefix,
          ContinuationToken: token,
          MaxKeys: pageSize,
        }),
      ),
    );
    return {
      objects: (page.Contents ?? []).flatMap(({ Key, LastModified }) =>
        Key ? [{ key: Key, lastModified: LastModified }] : [],
      ),
      nextToken: page.IsTruncated ? page.NextContinuationToken : undefined,
    };
  },

  async delete(bucket, key) {
    await call('delete', () => client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key })));
  },

  /**
   * The content type and disposition are the ones stored at upload. `Cache-Control` has to be asked
   * for in the link, because RustFS (1.0.0-beta.10) does not return a stored one.
   */
  signReadUrl({ bucket, key, endpoint: address, expiresInSeconds, signingDate }) {
    return getSignedUrl(
      signingClient(address),
      new GetObjectCommand({ Bucket: bucket, Key: key, ResponseCacheControl: 'no-store' }),
      { expiresIn: expiresInSeconds, signingDate },
    );
  },

  async bucketExists(bucket) {
    try {
      await call('head-bucket', () => client.send(new HeadBucketCommand({ Bucket: bucket })));
      return true;
    } catch (err) {
      if (isMissing(err)) return false;
      throw err;
    }
  },

  async createBucket(bucket) {
    await call('create-bucket', () => client.send(new CreateBucketCommand({ Bucket: bucket })));
  },
};
