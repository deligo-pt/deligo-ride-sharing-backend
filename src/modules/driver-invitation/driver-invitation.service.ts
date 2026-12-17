/**
 * An Operator or Fleet Manager invites a Driver by e-mail (Part 4, ADR-002). For an address with no
 * account, a Driver profile with `userId = null` and an OPERATOR_INVITED registration are created,
 * and the account is linked when the invitation is accepted. Accepting never creates an association:
 * the Operator invites that separately, once the Driver account is active.
 *
 * Responses never say whether the address already has an account.
 */
import type { Prisma } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { AppError, NotFoundError } from '../../utils/errors';
import { enqueueOutboxEvent } from '../../utils/outbox';
import { hashPassword } from '../../utils/password';
import { buildPaginationMeta } from '../../types/api.types';
import { AssociationAccess, type AssociationActor } from '../association/association.access';
import { assertOperatorCanInvite, getOperatorRow } from '../association/association.service';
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
  AcceptDriverInvitationInput,
  DriverInvitationListQuery,
  InviteDriverInput,
} from './driver-invitation.validation';
import { generateReferenceCode, retryOnReferenceCollision } from '../../utils/referenceCode';

const invitationSelect = {
  id: true,
  contactValue: true,
  status: true,
  expiresAt: true,
  acceptedAt: true,
  invitedById: true,
  createdAt: true,
} satisfies Prisma.DriverInvitationSelect;

type InvitationRow = Prisma.DriverInvitationGetPayload<{ select: typeof invitationSelect }>;

const present = ({ contactValue, status, expiresAt, ...row }: InvitationRow) => ({
  ...row,
  email: contactValue,
  status: status === 'PENDING' && expiresAt.getTime() <= Date.now() ? 'EXPIRED' : status,
  expiresAt,
});

const inviterContext = async (actor: AssociationActor) => {
  const ctx = await AssociationAccess.getOperatorContext(actor);
  AssociationAccess.requirePermission(ctx, 'DRIVER_INVITE');
  return ctx;
};

const publishRegistrationStatus = async (
  tx: TransactionClient,
  driverId: string,
  from: 'INVITED' | null,
  to: 'INVITED' | 'REGISTRATION_PENDING',
  actor: { type: string; id: string },
): Promise<void> => {
  await enqueueOutboxEvent(tx, {
    eventName: 'driver.registration.status.changed',
    aggregateType: 'DRIVER',
    aggregateId: driverId,
    actorType: actor.type,
    actorId: actor.id,
    payload: { driverId, fromStatus: from, toStatus: to, occurredAt: new Date().toISOString() },
  });
};

/** The Driver profile waiting for this address, if an invitation already made one. */
const findPreAccountProfile = (tx: TransactionClient, email: string) =>
  tx.driverRegistration.findFirst({
    where: {
      method: 'OPERATOR_INVITED',
      driverProfile: { userId: null, isDeleted: false },
      invitation: { contactValue: email },
    },
    select: { driverProfileId: true },
  });

const createPreAccountProfile = async (
  tx: TransactionClient,
  invitationId: string,
  initiatedByUserId: string,
): Promise<string> => {
  const profile = await tx.driverProfile.create({
    data: {
      driverReference: generateReferenceCode('driver'),
      kycStatus: 'NOT_SUBMITTED',
      isAvailable: false,
    },
    select: { id: true },
  });
  await tx.driverRegistration.create({
    data: {
      driverProfileId: profile.id,
      method: 'OPERATOR_INVITED',
      status: 'DRAFT',
      initiatedByUserId,
      invitationId,
    },
  });
  return profile.id;
};

const lockAddress = (tx: TransactionClient, email: string) =>
  tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`driver-invite:${email}`}))`;

const emailInvitation = async (operatorId: string, to: string, token: string) => {
  const operator = await prisma.tvdeOperator.findUniqueOrThrow({
    where: { id: operatorId },
    select: { tradingName: true, legalCompanyName: true },
  });
  const name = operator.tradingName || operator.legalCompanyName || 'A TVDE Operator';
  return sendInvitationEmail({
    to,
    token,
    path: 'driver-invitations/accept',
    subject: 'You are invited to drive with Deligo',
    heading: 'Driver invitation',
    intro: `${name} invited you to register as a Driver on Deligo.`,
  });
};

const invite = async (actor: AssociationActor, { email }: InviteDriverInput) => {
  const ctx = await inviterContext(actor);
  assertOperatorCanInvite(await getOperatorRow(prisma, ctx.operatorId));
  assertInvitationLinksConfigured();
  const issued = issueInvitationToken();

  const invitation = await retryOnReferenceCollision(() =>
    prisma.$transaction(async (tx) => {
      await lockAddress(tx, email);
      await tx.driverInvitation.updateMany({
        where: {
          tvdeOperatorId: ctx.operatorId,
          contactValue: email,
          status: 'PENDING',
          expiresAt: { lte: new Date() },
        },
        data: { status: 'EXPIRED' },
      });
      const pending = await tx.driverInvitation.findFirst({
        where: { tvdeOperatorId: ctx.operatorId, contactValue: email, status: 'PENDING' },
        select: { id: true },
      });
      if (pending) {
        throw new AppError(
          'An invitation is already waiting for this address. Resend it instead.',
          409,
          'INVITATION_ALREADY_PENDING',
        );
      }

      const created = await tx.driverInvitation.create({
        data: {
          tvdeOperatorId: ctx.operatorId,
          invitedById: actor.id,
          contactValue: email,
          tokenHash: issued.tokenHash,
          expiresAt: issued.expiresAt,
        },
        select: invitationSelect,
      });

      if (!(await findUserByEmail(email, tx)) && !(await findPreAccountProfile(tx, email))) {
        const driverId = await createPreAccountProfile(tx, created.id, actor.id);
        await publishRegistrationStatus(tx, driverId, null, 'INVITED', {
          type: actor.role,
          id: actor.id,
        });
      }

      await writeOperatorAudit(tx, {
        tvdeOperatorId: ctx.operatorId,
        action: 'DRIVER_INVITED',
        actorId: actor.id,
        actorRole: actor.role,
        metadata: { invitationId: created.id },
      });
      return created;
    }),
  );

  const emailDelivery = await emailInvitation(ctx.operatorId, email, issued.token);
  return { invitation: present(invitation), emailDelivery };
};

const list = async (
  actor: AssociationActor,
  { status, page, limit }: DriverInvitationListQuery,
) => {
  const ctx = await inviterContext(actor);
  const where: Prisma.DriverInvitationWhereInput = {
    tvdeOperatorId: ctx.operatorId,
    ...(status ? { status } : {}),
  };
  const [total, rows] = await prisma.$transaction([
    prisma.driverInvitation.count({ where }),
    prisma.driverInvitation.findMany({
      where,
      select: invitationSelect,
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      skip: (page - 1) * limit,
      take: limit,
    }),
  ]);
  return { items: rows.map(present), meta: buildPaginationMeta(total, page, limit) };
};

const findOwnInvitation = async (
  tx: TransactionClient,
  operatorId: string,
  invitationId: string,
) => {
  const invitation = await tx.driverInvitation.findFirst({
    where: { id: invitationId, tvdeOperatorId: operatorId },
    select: invitationSelect,
  });
  if (!invitation) throw new NotFoundError('Driver invitation');
  return invitation;
};

/** A new token and a new expiry. The old link stops working. */
const resend = async (actor: AssociationActor, invitationId: string) => {
  const ctx = await inviterContext(actor);
  assertOperatorCanInvite(await getOperatorRow(prisma, ctx.operatorId));
  assertInvitationLinksConfigured();
  const issued = issueInvitationToken();

  const invitation = await prisma.$transaction(async (tx) => {
    const current = await findOwnInvitation(tx, ctx.operatorId, invitationId);
    await lockAddress(tx, current.contactValue);
    const other = await tx.driverInvitation.findFirst({
      where: {
        tvdeOperatorId: ctx.operatorId,
        contactValue: current.contactValue,
        status: 'PENDING',
        id: { not: invitationId },
      },
      select: { id: true },
    });
    const updated = other
      ? { count: 0 }
      : await tx.driverInvitation.updateMany({
          where: { id: invitationId, status: { in: ['PENDING', 'EXPIRED'] } },
          data: { status: 'PENDING', tokenHash: issued.tokenHash, expiresAt: issued.expiresAt },
        });
    if (updated.count === 0) throw invitationNotPending();

    await writeOperatorAudit(tx, {
      tvdeOperatorId: ctx.operatorId,
      action: 'DRIVER_INVITATION_RESENT',
      actorId: actor.id,
      actorRole: actor.role,
      metadata: { invitationId },
    });
    return findOwnInvitation(tx, ctx.operatorId, invitationId);
  });

  const emailDelivery = await emailInvitation(
    ctx.operatorId,
    invitation.contactValue,
    issued.token,
  );
  return { invitation: present(invitation), emailDelivery };
};

const revoke = async (actor: AssociationActor, invitationId: string) => {
  const ctx = await inviterContext(actor);
  return prisma.$transaction(async (tx) => {
    await findOwnInvitation(tx, ctx.operatorId, invitationId);
    const updated = await tx.driverInvitation.updateMany({
      where: { id: invitationId, status: 'PENDING' },
      data: { status: 'REVOKED' },
    });
    if (updated.count === 0) throw invitationNotPending();

    await writeOperatorAudit(tx, {
      tvdeOperatorId: ctx.operatorId,
      action: 'DRIVER_INVITATION_REVOKED',
      actorId: actor.id,
      actorRole: actor.role,
      metadata: { invitationId },
    });
    return present(await findOwnInvitation(tx, ctx.operatorId, invitationId));
  });
};

const accept = async (input: AcceptDriverInvitationInput) => {
  const tokenHash = hashInvitationToken(input.token);
  const invitation = await prisma.driverInvitation.findUnique({
    where: { tokenHash },
    select: { ...invitationSelect, tvdeOperatorId: true },
  });
  if (!invitation) throw invitationNotFound();
  if (invitation.status === 'EXPIRED') throw invitationExpired();
  if (invitation.status !== 'PENDING') throw invitationNotPending();
  if (invitation.expiresAt.getTime() <= Date.now()) {
    await prisma.driverInvitation.updateMany({
      where: { id: invitation.id, status: 'PENDING' },
      data: { status: 'EXPIRED' },
    });
    throw invitationExpired();
  }
  assertOperatorCanInvite(await getOperatorRow(prisma, invitation.tvdeOperatorId));

  const email = invitation.contactValue;
  const existing = await findUserByEmail(email);
  if (existing) await assertExistingAccount(existing, 'DRIVER', input.password);
  else assertStrongPassword(input.password);
  const passwordHash = existing ? null : await hashPassword(input.password);

  const claim = async (tx: TransactionClient, userId: string): Promise<void> => {
    const claimed = await tx.driverInvitation.updateMany({
      where: { id: invitation.id, status: 'PENDING', tokenHash },
      data: { status: 'ACCEPTED', acceptedAt: new Date(), acceptedUserId: userId },
    });
    if (claimed.count === 0) throw invitationNotPending();
  };

  if (existing) {
    await prisma.$transaction((tx) => claim(tx, existing.id));
  } else {
    await createWithUniqueReferralCode((referralCode) =>
      prisma.$transaction(async (tx) => {
        await lockAddress(tx, email);
        const user = await createInvitedAccount(tx, {
          email,
          passwordHash: passwordHash!,
          role: 'DRIVER',
          // Activated, like a self-registered Driver, only once the registration is completed.
          status: 'PENDING_VERIFICATION',
          referralCode,
          firstName: input.firstName,
          lastName: input.lastName,
          phone: input.phone,
        });
        await claim(tx, user.id);

        const waiting = await findPreAccountProfile(tx, email);
        const driverId =
          waiting?.driverProfileId ??
          (await createPreAccountProfile(tx, invitation.id, invitation.invitedById));
        await tx.driverProfile.update({ where: { id: driverId }, data: { userId: user.id } });
        await publishRegistrationStatus(tx, driverId, 'INVITED', 'REGISTRATION_PENDING', {
          type: 'DRIVER',
          id: user.id,
        });
      }),
    );
  }

  return { email, accountCreated: !existing };
};

export const DriverInvitationService = { invite, list, resend, revoke, accept };
