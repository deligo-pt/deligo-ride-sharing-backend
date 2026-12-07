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
  Metadata?: Record<string, string>;
}

export const storage = { puts: [] as StoredPut[], fail: false };

(S3Client.prototype as unknown as { send: unknown }).send = async (command: {
  constructor: { name: string };
  input: StoredPut;
}) => {
  if (command.constructor.name === 'HeadObjectCommand') {
    const found = storage.puts.find((put) => put.Key === command.input.Key);
    if (!found) {
      throw Object.assign(new Error('NotFound'), { $metadata: { httpStatusCode: 404 } });
    }
    return {
      ContentType: found.ContentType,
      ContentLength: found.Body.length,
      Metadata: found.Metadata,
    };
  }
  if (command.constructor.name !== 'PutObjectCommand') {
    throw new Error(`fake storage does not support ${command.constructor.name}`);
  }
  if (storage.fail) throw new Error('secret-internal-endpoint refused the connection');
  storage.puts.push(command.input);
  return {};
};
