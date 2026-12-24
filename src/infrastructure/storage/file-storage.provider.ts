/**
 * Object storage as the rest of the backend sees it (Part 22 §14). Rules about folders, file types
 * and access belong to the callers; a provider only moves bytes and signs links.
 */
export interface StoredObjectInfo {
  contentType: string | undefined;
  sizeBytes: number | undefined;
  lastModified: Date | undefined;
  metadata: Record<string, string>;
}

export interface StoredObjectPage {
  objects: { key: string; lastModified: Date | undefined }[];
  nextToken: string | undefined;
}

export interface PutObjectInput {
  bucket: string;
  key: string;
  body: Buffer;
  contentType: string;
  contentDisposition?: string;
  metadata?: Record<string, string>;
}

export interface SignedReadInput {
  bucket: string;
  key: string;
  /** The address clients use, which may differ from the internal one. */
  endpoint: string;
  expiresInSeconds: number;
  signingDate: Date;
}

export interface FileStorageProvider {
  put(input: PutObjectInput): Promise<void>;
  /** null when the object does not exist. */
  head(bucket: string, key: string): Promise<StoredObjectInfo | null>;
  list(
    bucket: string,
    prefix: string,
    token: string | undefined,
    pageSize: number,
  ): Promise<StoredObjectPage>;
  delete(bucket: string, key: string): Promise<void>;
  signReadUrl(input: SignedReadInput): Promise<string>;
  bucketExists(bucket: string): Promise<boolean>;
  createBucket(bucket: string): Promise<void>;
}
