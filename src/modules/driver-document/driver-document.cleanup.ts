/**
 * Deletes private uploads that were never submitted. Only the private bucket, only keys of the shape
 * the upload endpoint writes, only older than the retention, and never a key that any
 * `DriverDocumentFile` row holds. Nothing here logs a key.
 *
 * It cannot race a submission: a submission refuses an upload older than the retention minus one
 * hour (`latestSubmittableUploadAge`), so whatever is old enough to delete can no longer be claimed.
 */
import { DriverDocumentType } from '@prisma/client';
import prisma from '../../config/db';
import { config } from '../../config';
import { FILE_EXTENSIONS } from '../../utils/file-signature.util';
import { deletePrivateObject, listPrivateObjects } from '../../utils/private-storage.util';

const HOUR_MS = 60 * 60 * 1000;

export const UPLOAD_KEY_PREFIX = 'driver-documents/';

const UPLOAD_KEY = new RegExp(
  `^${UPLOAD_KEY_PREFIX}[^/]+/(?:${Object.values(DriverDocumentType).join('|')})/` +
    `[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\\.(?:${Object.values(FILE_EXTENSIONS).join('|')})$`,
);

/** The age, in milliseconds, from which an upload can no longer be submitted. */
export const latestSubmittableUploadAge = (): number =>
  (config.rustfs.orphanRetentionHours - 1) * HOUR_MS;

export interface OrphanCleanupResult {
  dryRun: boolean;
  retentionHours: number;
  /** Objects found under the prefix. */
  scanned: number;
  /** Old enough, but held by a document file row. */
  referenced: number;
  /** Old enough and held by nothing. Deleted unless this was a dry run. */
  orphaned: number;
  deleted: number;
  failed: number;
  /** Left alone: not the shape of an upload, so not ours to judge. */
  unrecognised: number;
}

export const cleanupOrphanedUploads = async (
  options: {
    /** Without it nothing is deleted: the result says what would be. */
    apply?: boolean;
    /** May lengthen the configured retention, never shorten it. */
    retentionHours?: number;
    now?: Date;
    pageSize?: number;
  } = {},
): Promise<OrphanCleanupResult> => {
  const { apply = false, now = new Date(), pageSize } = options;
  const configured = config.rustfs.orphanRetentionHours;
  const retentionHours = options.retentionHours ?? configured;
  if (!Number.isFinite(retentionHours) || retentionHours < configured) {
    throw new RangeError(`retentionHours must be at least the configured ${configured}`);
  }
  const cutoff = now.getTime() - retentionHours * HOUR_MS;

  const result: OrphanCleanupResult = {
    dryRun: !apply,
    retentionHours,
    scanned: 0,
    referenced: 0,
    orphaned: 0,
    deleted: 0,
    failed: 0,
    unrecognised: 0,
  };

  let token: string | undefined;
  do {
    const page = await listPrivateObjects(UPLOAD_KEY_PREFIX, token, pageSize);
    token = page.nextToken;
    result.scanned += page.objects.length;

    const old: string[] = [];
    for (const { key, lastModified } of page.objects) {
      if (!UPLOAD_KEY.test(key)) result.unrecognised += 1;
      else if (lastModified && lastModified.getTime() <= cutoff) old.push(key);
    }
    if (old.length === 0) continue;

    // Asked per page, immediately before deleting. A database error stops the run: no answer is
    // never read as "not referenced".
    const rows = await prisma.driverDocumentFile.findMany({
      where: { storageKey: { in: old } },
      select: { storageKey: true },
    });
    const held = new Set(rows.map((row) => row.storageKey));
    const orphans = old.filter((key) => !held.has(key));
    result.referenced += old.length - orphans.length;
    result.orphaned += orphans.length;

    if (!apply) continue;
    for (const key of orphans) {
      try {
        await deletePrivateObject(key);
        result.deleted += 1;
      } catch {
        result.failed += 1; // Logged by the storage helper; the next run tries again.
      }
    }
  } while (token);

  return result;
};
