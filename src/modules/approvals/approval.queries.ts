import type { MakerCheckerRequest, Prisma, UserRole } from '@prisma/client';
import prisma from '../../config/db';
import { holdsAdminPermission } from '../../middlewares/adminPermission';
import { ConfigProvider } from '../settings/config.provider';
import { approvalError } from './approval.errors';
import { listApprovalExecutors } from './approval.registry';
import type { ApprovalListQuery } from './approval.validation';

/** Reading requests (spec 9.5). An administrator sees their own and those they may decide. */

interface Viewer {
  userId: string;
  role: UserRole;
}

const VIEW_ALL = 'admin:approval:view-all';

const summary = (row: MakerCheckerRequest) => ({
  approvalId: row.id,
  actionType: row.actionType,
  status: row.status,
  closeReason: row.closeReason,
  subjectType: row.subjectType,
  subjectId: row.subjectId,
  subjectUserId: row.subjectUserId,
  requestedByUserId: row.requestedByUserId,
  requestedAt: row.requestedAt,
  expiresAt: row.expiresAt,
  checkerRule: row.checkerRule,
  decidedByUserId: row.decidedByUserId,
  decidedAt: row.decidedAt,
});

/** The checker rules this administrator satisfies. */
const rulesOf = async (viewer: Viewer): Promise<string[]> => {
  const held: string[] = [];
  for (const executor of listApprovalExecutors()) {
    const rule = executor.checkerRule;
    const holds =
      rule === 'SUPER_ADMIN'
        ? viewer.role === 'SUPER_ADMIN'
        : await holdsAdminPermission(viewer.userId, viewer.role, rule);
    if (holds) held.push(rule);
  }
  return held;
};

const awaiting = async (viewer: Viewer): Promise<Prisma.MakerCheckerRequestWhereInput> => ({
  status: 'PENDING',
  expiresAt: { gt: new Date() },
  checkerRule: { in: await rulesOf(viewer) },
  AND: [
    { OR: [{ requestedByUserId: null }, { requestedByUserId: { not: viewer.userId } }] },
    { OR: [{ subjectUserId: null }, { subjectUserId: { not: viewer.userId } }] },
  ],
});

const list = async (viewer: Viewer, query: ApprovalListQuery) => {
  let scope: Prisma.MakerCheckerRequestWhereInput;
  if (query.scope === 'all') {
    if (!(await holdsAdminPermission(viewer.userId, viewer.role, VIEW_ALL))) {
      throw approvalError('ADMIN_APPROVAL_NOT_ELIGIBLE', 'You may not list every request.');
    }
    scope = {};
  } else {
    scope =
      query.scope === 'mine' ? { requestedByUserId: viewer.userId } : await awaiting(viewer);
  }
  const where: Prisma.MakerCheckerRequestWhereInput = {
    AND: [
      scope,
      {
        status: query.status,
        actionType: query.actionType,
        subjectType: query.subjectType,
        subjectId: query.subjectId,
      },
    ],
  };
  const [rows, total] = await Promise.all([
    prisma.makerCheckerRequest.findMany({
      where,
      orderBy: [{ requestedAt: 'desc' }, { id: 'desc' }],
      skip: (query.page - 1) * query.limit,
      take: query.limit,
    }),
    prisma.makerCheckerRequest.count({ where }),
  ]);
  return {
    data: rows.map(summary),
    meta: {
      page: query.page,
      limit: query.limit,
      total,
      totalPage: Math.ceil(total / query.limit),
    },
  };
};

const get = async (viewer: Viewer, approvalId: string) => {
  const row = await prisma.makerCheckerRequest.findUnique({ where: { id: approvalId } });
  const involved =
    row &&
    (row.requestedByUserId === viewer.userId ||
      row.decidedByUserId === viewer.userId ||
      (await rulesOf(viewer)).includes(row.checkerRule) ||
      (await holdsAdminPermission(viewer.userId, viewer.role, VIEW_ALL)));
  // Someone else's request is not acknowledged to exist.
  if (!row || !involved) throw approvalError('ADMIN_APPROVAL_NOT_FOUND');
  return {
    ...summary(row),
    requestReason: row.requestReason,
    decisionNote: row.decisionNote,
    payload: row.payload,
    payloadHash: row.payloadHash,
    gateMode: row.gateMode,
    policySnapshot: row.policySnapshot,
    executionRef: row.executionRef,
  };
};

const policies = async () => {
  const expiryHours = await ConfigProvider.getNumber('admin.approval.expiry_hours');
  return listApprovalExecutors().map((executor) => ({
    actionType: executor.actionType,
    subjectType: executor.subjectType ?? null,
    checkerRule: executor.checkerRule,
    makerPermission: executor.makerPermissionCode,
    stepUpScopes: executor.stepUpScopes,
    expiryHours,
  }));
};

export const ApprovalQueries = { list, get, policies };
