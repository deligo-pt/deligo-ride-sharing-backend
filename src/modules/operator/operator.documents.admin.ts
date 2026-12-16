/**
 * Admin access to an Operator's private files. Every link issued leaves an audit entry, written
 * before the link is handed out. Mounted under /kyc/operators.
 */
import { z } from 'zod';
import prisma from '../../config/db';
import { catchAsync } from '../../utils/catchAsync';
import { NotFoundError } from '../../utils/errors';
import { signStoredFile } from '../../utils/private-file.util';
import { sendResponse } from '../../utils/sendResponse';
import {
  adminActionContext,
  adminAuditContext,
  type AdminActionContext,
} from '../admin/admin-actor';
import { AdminAuditService } from '../admin/admin-audit.service';

interface StoredOperatorFile {
  resourceType: 'OPERATOR_DOCUMENT' | 'OPERATOR_LICENCE_RENEWAL' | 'OPERATOR_SIGNATURE';
  resourceId: string;
  operatorId: string;
  userId: string;
  stored: string | null;
}

const issueLink = async (actor: AdminActionContext, file: StoredOperatorFile) => {
  if (!file.stored) throw new NotFoundError('Document file');
  const link = await signStoredFile('operator-documents', file.operatorId, file.stored);
  await prisma.$transaction((tx) =>
    AdminAuditService.record(tx, {
      ...adminAuditContext(actor),
      module: 'operator',
      eventType: 'operator.document.download_link_issued',
      action: 'EXPORT',
      resourceType: file.resourceType,
      resourceId: file.resourceId,
      targetUserId: file.userId,
      permissionCode: 'admin:operator:review',
    }),
  );
  return link;
};

const documentLink = async (actor: AdminActionContext, documentId: string) => {
  const document = await prisma.tvdeOperatorDocument.findUnique({
    where: { id: documentId },
    select: { id: true, fileUrl: true, operatorId: true, operator: { select: { userId: true } } },
  });
  if (!document) throw new NotFoundError('Document file');
  return issueLink(actor, {
    resourceType: 'OPERATOR_DOCUMENT',
    resourceId: document.id,
    operatorId: document.operatorId,
    userId: document.operator.userId,
    stored: document.fileUrl,
  });
};

const renewalLink = async (actor: AdminActionContext, requestId: string) => {
  const request = await prisma.operatorLicenceRenewal.findUnique({
    where: { id: requestId },
    select: {
      id: true,
      documentUrl: true,
      tvdeOperatorId: true,
      tvdeOperator: { select: { userId: true } },
    },
  });
  if (!request) throw new NotFoundError('Licence renewal request');
  return issueLink(actor, {
    resourceType: 'OPERATOR_LICENCE_RENEWAL',
    resourceId: request.id,
    operatorId: request.tvdeOperatorId,
    userId: request.tvdeOperator.userId,
    stored: request.documentUrl,
  });
};

/** Addressed by the Operator's User id, like the other /kyc/operators/:id routes. */
const signatureLink = async (actor: AdminActionContext, userId: string) => {
  const operator = await prisma.tvdeOperator.findUnique({
    where: { userId },
    select: { id: true, signatureUrl: true },
  });
  if (!operator) throw new NotFoundError('Operator profile');
  return issueLink(actor, {
    resourceType: 'OPERATOR_SIGNATURE',
    resourceId: operator.id,
    operatorId: operator.id,
    userId,
    stored: operator.signatureUrl,
  });
};

const handler = (
  param: string,
  issue: (actor: AdminActionContext, id: string) => ReturnType<typeof issueLink>,
) =>
  catchAsync(async (req, res) => {
    const link = await issue(adminActionContext(req), req.params[param] as string);
    res.setHeader('Cache-Control', 'no-store');
    sendResponse(res, {
      statusCode: 200,
      success: true,
      message: 'Download link issued',
      data: link,
    });
  });

const uuidParams = (name: string) => ({
  params: z.object({ [name]: z.string().uuid(`${name} must be a UUID`) }),
});

export const OperatorDocumentAdminController = {
  document: handler('documentId', documentLink),
  renewal: handler('requestId', renewalLink),
  signature: handler('id', signatureLink),
};

export const OperatorDocumentAdminValidation = {
  document: uuidParams('documentId'),
  renewal: uuidParams('requestId'),
  signature: uuidParams('id'),
};
