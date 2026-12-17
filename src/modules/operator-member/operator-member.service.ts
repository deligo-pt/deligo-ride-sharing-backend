/**
 * Fleet Manager membership lifecycle (Part 3, ADR-014).
 *
 *   INVITED --accept--> ACTIVE <--suspend / reactivate--> SUSPENDED
 *   ACTIVE | SUSPENDED --deactivate--> DEACTIVATED --reactivate--> ACTIVE
 *   any --remove (or reject an invitation)--> REMOVED (final)
 *
 * PENDING_VERIFICATION is reserved: the invitation link already proves the address, so nothing
 * enters it today. A suspension made by an administrator is lifted only by an administrator.
 */
import type { OperatorMemberStatus, Prisma } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { disconnectUserSockets } from '../../sockets/socket.control';
import { AppError, ForbiddenError, NotFoundError } from '../../utils/errors';
import { enqueueOutboxEvent } from '../../utils/outbox';
import { hashPassword } from '../../utils/password';
import { buildPaginationMeta } from '../../types/api.types';
import { adminAuditContext, type AdminActionContext } from '../admin/admin-actor';
import { registerAuditProjection } from '../admin/admin-audit.projection';
import { AdminAuditService } from '../admin/admin-audit.service';
import { createWithUniqueReferralCode } from '../auth/auth.service';
import { writeOperatorAudit } from '../operator/operator.audit';
import {
  assertExistingAccount,
  assertInvitationLinksConfigured,
  assertStrongPassword,
  createInvitedAccount,
  findUserByEmail,
  hashInvitationToken,
  invitationExpired,
  invitationNotFound,
  invitationNotPending,
  issueInvitationToken,
  sendInvitationEmail,
} from '../invitation/invitation';
import type {
  AcceptMemberInvitationInput,
  AdminMemberListQuery,
  InviteMemberInput,
} from './operator-member.validation';

registerAuditProjection('OPERATOR_MEMBER', [
  { path: 'status', masking: 'NONE' },
  { path: 'suspendedByAdmin', masking: 'NONE' },
]);

export interface MemberActor {
  id: string;
  role: string;
}

const memberSelect = {
  id: true,
  tvdeOperatorId: true,
  userId: true,
  status: true,
  invitedEmail: true,
  permissions: true,
  invitedAt: true,
  invitationExpiresAt: true,
  activatedAt: true,
  suspendedAt: true,
  suspensionReason: true,
  suspendedByAdmin: true,
  deactivatedAt: true,
  removedAt: true,
  removalReason: true,
  user: {
    select: { id: true, firstName: true, lastName: true, email: true, phone: true, status: true },
  },
} satisfies Prisma.OperatorMemberSelect;

type MemberRow = Prisma.OperatorMemberGetPayload<{ select: typeof memberSelect }>;

const present = (row: MemberRow) => ({
  ...row,
  invitationExpired:
    row.status === 'INVITED' &&
    row.invitationExpiresAt !== null &&
    row.invitationExpiresAt.getTime() <= Date.now(),
});

const memberConflict = (message: string, code: string): AppError =>
  new AppError(message, 409, code);

const invalidState = (from: OperatorMemberStatus, action: string): AppError =>
  memberConflict(`A ${from} membership cannot be ${action}.`, 'MEMBER_INVALID_STATE');

const adminSuspended = (): AppError =>
  new AppError(
    'An administrator suspended this Fleet Manager. Only an administrator can lift it.',
    403,
    'MEMBER_SUSPENDED_BY_ADMIN',
  );

const publishStatus = async (
  tx: TransactionClient,
  member: { id: string; tvdeOperatorId: string },
  from: OperatorMemberStatus | null,
  to: OperatorMemberStatus,
  actor: { type: string; id: string | null },
): Promise<void> => {
  if (from === to) return;
  const base = {
    aggregateType: 'OPERATOR_MEMBER',
    aggregateId: member.id,
    actorType: actor.type,
    actorId: actor.id,
  };
  const ids = { memberId: member.id, operatorId: member.tvdeOperatorId };
  const occurredAt = new Date().toISOString();
  await enqueueOutboxEvent(tx, {
    ...base,
    eventName: 'operator.member.status.changed',
    payload: { ...ids, fromStatus: from, toStatus: to, occurredAt },
  });
  if (to === 'REMOVED') {
    await enqueueOutboxEvent(tx, {
      ...base,
      eventName: 'operator.member.removed',
      payload: { ...ids, occurredAt },
    });
  }
};

/** Status-guarded, so two concurrent changes cannot both apply. */
const applyChange = async (
  tx: TransactionClient,
  member: { id: string; status: OperatorMemberStatus },
  data: Prisma.OperatorMemberUncheckedUpdateManyInput,
): Promise<void> => {
  const updated = await tx.operatorMember.updateMany({
    where: { id: member.id, status: member.status },
    data,
  });
  if (updated.count === 0) {
    throw memberConflict('The membership changed at the same time. Retry.', 'MEMBER_INVALID_STATE');
  }
};

const loadMember = async (
  db: TransactionClient,
  memberId: string,
  operatorId?: string,
): Promise<MemberRow> => {
  const member = await db.operatorMember.findFirst({
    where: { id: memberId, ...(operatorId ? { tvdeOperatorId: operatorId } : {}) },
    select: memberSelect,
  });
  if (!member) throw new NotFoundError('Operator member');
  return member;
};

// ---- Operator owner -----------------------------------------------------------------------------

const ownOperator = async (actor: MemberActor) => {
  if (actor.role !== 'TVDE_OPERATOR') {
    throw new ForbiddenError('Only the Operator owner can manage Fleet Managers.');
  }
  const operator = await prisma.tvdeOperator.findUnique({
    where: { userId: actor.id },
    select: { id: true, status: true, tradingName: true, legalCompanyName: true },
  });
  if (!operator) throw new NotFoundError('Operator profile');
  return operator;
};

const assertApproved = (operator: { status: string }): void => {
  if (operator.status !== 'APPROVED') {
    throw memberConflict(
      'Only an approved Operator can add or reactivate Fleet Managers.',
      'OPERATOR_NOT_APPROVED',
    );
  }
};

const emailInvitation = (
  operator: { tradingName: string | null; legalCompanyName: string | null },
  to: string,
  token: string,
) => {
  const name = operator.tradingName || operator.legalCompanyName || 'A TVDE Operator';
  return sendInvitationEmail({
    to,
    token,
    path: 'fleet-manager-invitations/accept',
    subject: 'You are invited to manage a fleet on Deligo',
    heading: 'Fleet Manager invitation',
    intro: `${name} invited you to be a Fleet Manager on Deligo.`,
  });
};

const invite = async (actor: MemberActor, input: InviteMemberInput) => {
  const operator = await ownOperator(actor);
  assertApproved(operator);
  assertInvitationLinksConfigured();
  const { email } = input;
  const issued = issueInvitationToken();

  const member = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`fm-invite:${operator.id}:${email}`}))`;

    const rows = await tx.operatorMember.findMany({
      where: { tvdeOperatorId: operator.id, OR: [{ invitedEmail: email }, { user: { email } }] },
      select: {
        id: true,
        tvdeOperatorId: true,
        status: true,
        suspendedByAdmin: true,
        invitationExpiresAt: true,
      },
    });
    if (rows.some((row) => row.suspendedByAdmin)) throw adminSuspended();

    for (const row of rows.filter((r) => r.status !== 'REMOVED')) {
      const stale =
        row.status === 'INVITED' &&
        row.invitationExpiresAt !== null &&
        row.invitationExpiresAt.getTime() <= Date.now();
      if (!stale) {
        throw row.status === 'INVITED'
          ? memberConflict(
              'An invitation is already waiting for this address. Resend it instead.',
              'INVITATION_ALREADY_PENDING',
            )
          : memberConflict('This person is already a member.', 'MEMBER_ALREADY_EXISTS');
      }
      await applyChange(tx, row, {
        status: 'REMOVED',
        removedAt: new Date(),
        removalReason: 'Invitation expired',
        invitationTokenHash: null,
      });
      await publishStatus(tx, row, 'INVITED', 'REMOVED', { type: actor.role, id: actor.id });
    }

    const created = await tx.operatorMember.create({
      data: {
        tvdeOperatorId: operator.id,
        status: 'INVITED',
        invitedEmail: email,
        invitationTokenHash: issued.tokenHash,
        invitationExpiresAt: issued.expiresAt,
        permissions: input.permissions,
        invitedById: actor.id,
      },
      select: memberSelect,
    });
    await writeOperatorAudit(tx, {
      tvdeOperatorId: operator.id,
      action: 'MEMBER_INVITED',
      actorId: actor.id,
      actorRole: actor.role,
      metadata: { memberId: created.id, permissions: created.permissions },
    });
    await publishStatus(tx, created, null, 'INVITED', { type: actor.role, id: actor.id });
    return created;
  });

  const emailDelivery = await emailInvitation(operator, email, issued.token);
  return { member: present(member), emailDelivery };
};

const resendInvitation = async (actor: MemberActor, memberId: string) => {
  const operator = await ownOperator(actor);
  assertApproved(operator);
  assertInvitationLinksConfigured();
  const issued = issueInvitationToken();

  const member = await prisma.$transaction(async (tx) => {
    const current = await loadMember(tx, memberId, operator.id);
    if (current.status !== 'INVITED' || !current.invitedEmail) {
      throw invalidState(current.status, 'sent another invitation');
    }
    await applyChange(tx, current, {
      invitationTokenHash: issued.tokenHash,
      invitationExpiresAt: issued.expiresAt,
    });
    await writeOperatorAudit(tx, {
      tvdeOperatorId: operator.id,
      action: 'MEMBER_INVITATION_RESENT',
      actorId: actor.id,
      actorRole: actor.role,
      metadata: { memberId },
    });
    return loadMember(tx, memberId, operator.id);
  });

  const emailDelivery = await emailInvitation(operator, member.invitedEmail!, issued.token);
  return { member: present(member), emailDelivery };
};

type OwnerAction = 'suspend' | 'reactivate' | 'deactivate' | 'remove';

const OWNER_ACTIONS: Record<
  OwnerAction,
  { from: readonly OperatorMemberStatus[]; to: OperatorMemberStatus; verb: string }
> = {
  suspend: { from: ['ACTIVE'], to: 'SUSPENDED', verb: 'suspended' },
  reactivate: { from: ['SUSPENDED', 'DEACTIVATED'], to: 'ACTIVE', verb: 'reactivated' },
  deactivate: { from: ['ACTIVE', 'SUSPENDED'], to: 'DEACTIVATED', verb: 'deactivated' },
  remove: {
    from: ['INVITED', 'PENDING_VERIFICATION', 'ACTIVE', 'SUSPENDED', 'DEACTIVATED'],
    to: 'REMOVED',
    verb: 'removed',
  },
};

const changeData = (
  action: OwnerAction,
  current: MemberRow,
  actorId: string,
  reason: string | undefined,
): Prisma.OperatorMemberUncheckedUpdateManyInput => {
  const now = new Date();
  const status = OWNER_ACTIONS[action].to;
  const previousStatus = current.status;
  switch (action) {
    case 'suspend':
      return { status, previousStatus, suspendedAt: now, suspensionReason: reason ?? null };
    case 'reactivate':
      return {
        status,
        previousStatus,
        suspendedAt: null,
        suspensionReason: null,
        deactivatedAt: null,
      };
    case 'deactivate':
      return { status, previousStatus, deactivatedAt: now };
    case 'remove':
      return {
        status,
        previousStatus,
        removedAt: now,
        removedById: actorId,
        removalReason: reason ?? null,
        invitationTokenHash: null,
      };
  }
};

const ownerChange = async (
  actor: MemberActor,
  memberId: string,
  action: OwnerAction,
  reason?: string,
) => {
  const operator = await ownOperator(actor);
  if (action === 'reactivate') assertApproved(operator);
  const rule = OWNER_ACTIONS[action];

  const member = await prisma.$transaction(async (tx) => {
    const current = await loadMember(tx, memberId, operator.id);
    if (!rule.from.includes(current.status)) throw invalidState(current.status, rule.verb);
    if (current.suspendedByAdmin && action !== 'remove') throw adminSuspended();

    await applyChange(tx, current, changeData(action, current, actor.id, reason));
    await writeOperatorAudit(tx, {
      tvdeOperatorId: operator.id,
      action: 'MEMBER_STATUS_CHANGED',
      actorId: actor.id,
      actorRole: actor.role,
      metadata: { memberId, from: current.status, to: rule.to, reason: reason ?? null },
    });
    await publishStatus(tx, current, current.status, rule.to, { type: actor.role, id: actor.id });
    return present(await loadMember(tx, memberId, operator.id));
  });

  // An open socket keeps the rooms it joined while the membership was ACTIVE. After the commit, so
  // that a reconnect reads the new status.
  if (action !== 'reactivate' && member.userId) disconnectUserSockets(member.userId);
  return member;
};

// ---- Invited person ------------------------------------------------------------------------------

const findPendingInvitation = async (token: string) => {
  const member = await prisma.operatorMember.findUnique({
    where: { invitationTokenHash: hashInvitationToken(token) },
    select: {
      id: true,
      tvdeOperatorId: true,
      status: true,
      invitedEmail: true,
      invitationExpiresAt: true,
      tvdeOperator: { select: { status: true } },
    },
  });
  if (!member?.invitedEmail) throw invitationNotFound();
  if (member.status !== 'INVITED') throw invitationNotPending();
  if (!member.invitationExpiresAt || member.invitationExpiresAt.getTime() <= Date.now()) {
    throw invitationExpired();
  }
  return { ...member, invitedEmail: member.invitedEmail };
};

const accept = async (input: AcceptMemberInvitationInput) => {
  const invitation = await findPendingInvitation(input.token);
  assertApproved(invitation.tvdeOperator);

  const email = invitation.invitedEmail;
  const existing = await findUserByEmail(email);
  if (existing) await assertExistingAccount(existing, 'FLEET_MANAGER', input.password);
  else assertStrongPassword(input.password);
  const passwordHash = existing ? null : await hashPassword(input.password);

  const claim = async (tx: TransactionClient, userId: string): Promise<void> => {
    const duplicate = await tx.operatorMember.findFirst({
      where: { userId, tvdeOperatorId: invitation.tvdeOperatorId, status: { not: 'REMOVED' } },
      select: { id: true },
    });
    if (duplicate) {
      throw memberConflict('This person is already a member.', 'MEMBER_ALREADY_EXISTS');
    }
    const claimed = await tx.operatorMember.updateMany({
      where: {
        id: invitation.id,
        status: 'INVITED',
        invitationTokenHash: hashInvitationToken(input.token),
      },
      data: {
        userId,
        status: 'ACTIVE',
        previousStatus: 'INVITED',
        activatedAt: new Date(),
        invitationTokenHash: null,
        invitationExpiresAt: null,
      },
    });
    if (claimed.count === 0) throw invitationNotPending();
    await publishStatus(tx, invitation, 'INVITED', 'ACTIVE', { type: 'FLEET_MANAGER', id: userId });
  };

  if (existing) {
    await prisma.$transaction((tx) => claim(tx, existing.id));
  } else {
    await createWithUniqueReferralCode((referralCode) =>
      prisma.$transaction(async (tx) => {
        const user = await createInvitedAccount(tx, {
          email,
          passwordHash: passwordHash!,
          role: 'FLEET_MANAGER',
          status: 'ACTIVE',
          referralCode,
          firstName: input.firstName,
          lastName: input.lastName,
          phone: input.phone,
        });
        await claim(tx, user.id);
      }),
    );
  }

  return { memberId: invitation.id, email, accountCreated: !existing };
};

const reject = async (token: string) => {
  const invitation = await findPendingInvitation(token);
  await prisma.$transaction(async (tx) => {
    await applyChange(tx, invitation, {
      status: 'REMOVED',
      previousStatus: 'INVITED',
      removedAt: new Date(),
      removalReason: 'Invitation rejected',
      invitationTokenHash: null,
      invitationExpiresAt: null,
    });
    await publishStatus(tx, invitation, 'INVITED', 'REMOVED', { type: 'INVITEE', id: null });
  });
  return { memberId: invitation.id };
};

// ---- The Fleet Manager themselves -----------------------------------------------------------------

/**
 * The Operators a Fleet Manager may act for now (ADR-014). A client reads this to choose the
 * `X-Operator-Id` value, so it is not scoped to one Operator itself. An Operator that is not
 * APPROVED is listed too, with its status: its membership still counts when scope is resolved.
 */
const listOwnMemberships = async (userId: string) => {
  const rows = await prisma.operatorMember.findMany({
    where: { userId, status: 'ACTIVE' },
    select: {
      id: true,
      tvdeOperatorId: true,
      status: true,
      permissions: true,
      activatedAt: true,
      tvdeOperator: {
        select: {
          operatorReference: true,
          tradingName: true,
          legalCompanyName: true,
          status: true,
        },
      },
    },
    orderBy: [{ activatedAt: 'asc' }, { id: 'asc' }],
  });
  return rows.map(({ id, tvdeOperatorId, tvdeOperator, ...membership }) => ({
    memberId: id,
    operatorId: tvdeOperatorId,
    ...membership,
    operator: tvdeOperator,
  }));
};

// ---- Administrator -------------------------------------------------------------------------------

const adminList = async ({ status, operatorId, page, limit }: AdminMemberListQuery) => {
  const where: Prisma.OperatorMemberWhereInput = {
    ...(status ? { status } : {}),
    ...(operatorId ? { tvdeOperatorId: operatorId } : {}),
  };
  const [total, rows] = await prisma.$transaction([
    prisma.operatorMember.count({ where }),
    prisma.operatorMember.findMany({
      where,
      select: memberSelect,
      orderBy: [{ invitedAt: 'desc' }, { id: 'asc' }],
      skip: (page - 1) * limit,
      take: limit,
    }),
  ]);
  return { items: rows.map(present), meta: buildPaginationMeta(total, page, limit) };
};

const recordAdminChange = async (
  tx: TransactionClient,
  actor: AdminActionContext,
  kind: 'suspended' | 'reactivated',
  before: MemberRow,
  after: MemberRow,
  reason: string | null,
): Promise<void> => {
  await AdminAuditService.record(tx, {
    ...adminAuditContext(actor),
    module: 'operator',
    eventType: `operator.member.${kind}`,
    action: 'STATUS_CHANGE',
    resourceType: 'OPERATOR_MEMBER',
    resourceId: before.id,
    targetUserId: before.userId,
    permissionCode:
      kind === 'suspended' ? 'admin:fleet-manager:suspend' : 'admin:fleet-manager:reactivate',
    reason,
    before: { status: before.status, suspendedByAdmin: before.suspendedByAdmin },
    after: { status: after.status, suspendedByAdmin: after.suspendedByAdmin },
  });
  await publishStatus(tx, before, before.status, after.status, {
    type: actor.role,
    id: actor.userId,
  });
};

const adminSuspend = async (actor: AdminActionContext, memberId: string, reason: string) => {
  const member = await prisma.$transaction(async (tx) => {
    const current = await loadMember(tx, memberId);
    const suspendable =
      current.status === 'ACTIVE' || (current.status === 'SUSPENDED' && !current.suspendedByAdmin);
    if (!suspendable) throw invalidState(current.status, 'suspended');

    await applyChange(tx, current, {
      status: 'SUSPENDED',
      previousStatus: current.status,
      suspendedAt: new Date(),
      suspensionReason: reason,
      suspendedByAdmin: true,
    });
    const after = await loadMember(tx, memberId);
    await recordAdminChange(tx, actor, 'suspended', current, after, reason);
    return present(after);
  });

  if (member.userId) disconnectUserSockets(member.userId);
  return member;
};

/** Also lifts the administrator's hold on a membership the Operator has since removed. */
const adminReactivate = async (actor: AdminActionContext, memberId: string, reason?: string) =>
  prisma.$transaction(async (tx) => {
    const current = await loadMember(tx, memberId);
    const onlyLiftHold = current.status !== 'SUSPENDED' && current.suspendedByAdmin;
    if (current.status !== 'SUSPENDED' && !onlyLiftHold) {
      throw invalidState(current.status, 'reactivated');
    }

    await applyChange(
      tx,
      current,
      onlyLiftHold
        ? { suspendedByAdmin: false }
        : {
            status: 'ACTIVE',
            previousStatus: 'SUSPENDED',
            suspendedAt: null,
            suspensionReason: null,
            suspendedByAdmin: false,
          },
    );
    const after = await loadMember(tx, memberId);
    await recordAdminChange(tx, actor, 'reactivated', current, after, reason ?? null);
    return present(after);
  });

export const OperatorMemberService = {
  invite,
  resendInvitation,
  ownerChange,
  accept,
  reject,
  listOwnMemberships,
  adminList,
  adminSuspend,
  adminReactivate,
};
