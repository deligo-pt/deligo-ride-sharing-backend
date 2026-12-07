// Made-up storage settings and an in-memory fake for the Driver Document HTTP tests. Import it
// after './local-only-env' and before anything from `src/`. Nothing is ever sent anywhere.
import { S3Client } from '@aws-sdk/client-s3';

process.env.RUSTFS_ENDPOINT = 'http://rustfs.test:9000';
process.env.RUSTFS_ACCESS_KEY = 'ak';
process.env.RUSTFS_SECRET_KEY = 'sk';
process.env.RUSTFS_BUCKET = 'public-bucket';
process.env.RUSTFS_PUBLIC_URL = '';
process.env.RUSTFS_PRIVATE_BUCKET = 'private-bucket';
process.env.RUSTFS_SIGNING_ENDPOINT = 'http://files.test:9000';
process.env.RUSTFS_SIGNED_URL_TTL_SECONDS = '';

export interface StoredPut {
  Bucket: string;
  Key: string;
  Body: Buffer;
  ContentType: string;
  ContentDisposition?: string;
  Metadata?: Record<string, string>;
  LastModified?: Date;
}

export const storage = {
  puts: [] as StoredPut[],
  fail: false,
  /** Every delete asked for, whether or not the object existed. */
  deletes: [] as { Bucket: string; Key: string }[],
};

(S3Client.prototype as unknown as { send: unknown }).send = async (command: {
  constructor: { name: string };
  input: StoredPut & { Prefix?: string; MaxKeys?: number; ContinuationToken?: string };
}) => {
  if (command.constructor.name === 'ListObjectsV2Command') {
    const { Bucket, Prefix = '', MaxKeys = 1000, ContinuationToken } = command.input;
    // The token is the last key of the previous page, so deleting between pages skips nothing.
    const found = storage.puts
      .filter((put) => put.Bucket === Bucket && put.Key.startsWith(Prefix))
      .filter((put) => !ContinuationToken || put.Key > ContinuationToken)
      .sort((a, b) => (a.Key < b.Key ? -1 : 1));
    const page = found.slice(0, MaxKeys);
    return {
      Contents: page.map((put) => ({ Key: put.Key, LastModified: put.LastModified })),
      IsTruncated: found.length > page.length,
      NextContinuationToken: page.at(-1)?.Key,
    };
  }
  if (command.constructor.name === 'DeleteObjectCommand') {
    if (storage.fail) throw new Error('secret-internal-endpoint refused the connection');
    const { Bucket, Key } = command.input;
    storage.deletes.push({ Bucket, Key });
    storage.puts = storage.puts.filter((put) => put.Bucket !== Bucket || put.Key !== Key);
    return {};
  }
  if (command.constructor.name === 'HeadObjectCommand') {
    const found = storage.puts.find((put) => put.Key === command.input.Key);
    if (!found) {
      throw Object.assign(new Error('NotFound'), { $metadata: { httpStatusCode: 404 } });
    }
    return {
      ContentType: found.ContentType,
      ContentLength: found.Body.length,
      LastModified: found.LastModified,
      Metadata: found.Metadata,
    };
  }
  if (command.constructor.name !== 'PutObjectCommand') {
    throw new Error(`fake storage does not support ${command.constructor.name}`);
  }
  if (storage.fail) throw new Error('secret-internal-endpoint refused the connection');
  storage.puts.push({ ...command.input, LastModified: new Date() });
  return {};
};
