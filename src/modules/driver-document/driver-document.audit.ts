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
