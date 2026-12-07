import type { DriverDocumentFileRole, DriverDocumentType, UserRole } from '@prisma/client';

export interface AdminDocumentDownload {
  actorId: string;
  actorRole: UserRole;
  ip?: string;
  fileId: string;
  documentRecordId: string;
  driverProfileId: string;
  documentType: DriverDocumentType;
  fileRole: DriverDocumentFileRole;
  linkExpiresAt: Date;
}

/**
 * One line for every link issued to an admin: ids only, never a key or URL. It records that access
 * was granted; whether the file was then fetched is not visible to this server.
 *
 * There is no audit table yet, so these lines are only as durable as the server's log retention.
 */
export const auditAdminDocumentDownload = (entry: AdminDocumentDownload): void => {
  console.info(
    `[AUDIT] ${JSON.stringify({
      event: 'driver_document.download_link_issued',
      at: new Date().toISOString(),
      ...entry,
    })}`,
  );
};

export interface DocumentReconciliation {
  actorId: string;
  documentRecordId: string;
  driverProfileId: string;
  documentType: DriverDocumentType;
  /** Names only: the values are kept on the record. */
  changedFields: string[];
  becameCurrent: boolean;
  legacyRowUpdated: boolean;
}

export const auditDocumentReconciliation = (entry: DocumentReconciliation): void => {
  console.info(
    `[AUDIT] ${JSON.stringify({
      event: 'driver_document.reconciled',
      at: new Date().toISOString(),
      ...entry,
    })}`,
  );
};
