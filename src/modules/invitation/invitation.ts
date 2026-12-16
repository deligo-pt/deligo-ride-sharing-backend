/**
 * What the Driver and Fleet Manager invitations share: single-use tokens (only their hash is
 * stored), the invitation e-mail, and the account created or checked on acceptance.
 */
import { createHash, randomBytes } from 'crypto';
import { Prisma, type UserRole, type UserStatus } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { config } from '../../config';
import { AppError } from '../../utils/errors';
import { sendEmail } from '../../utils/email.service';
import { verifyPassword } from '../../utils/password';
import { passwordSchema } from '../auth/auth.validation';
import { WALLET_CURRENCY } from '../wallet/wallet.constant';

export const INVITATION_TTL_DAYS = 7;

export const hashInvitationToken = (token: string): string =>
  createHash('sha256').update(token).digest('hex');

export const issueInvitationToken = (): { token: string; tokenHash: string; expiresAt: Date } => {
  const token = randomBytes(32).toString('base64url');
  return {
    token,
    tokenHash: hashInvitationToken(token),
    expiresAt: new Date(Date.now() + INVITATION_TTL_DAYS * 24 * 60 * 60 * 1000),
  };
};

export const invitationNotFound = (): AppError =>
  new AppError('This invitation link is not valid.', 404, 'INVITATION_NOT_FOUND');
export const invitationNotPending = (): AppError =>
  new AppError('This invitation can no longer be used.', 409, 'INVITATION_NOT_PENDING');
export const invitationExpired = (): AppError =>
  new AppError('This invitation has expired. Ask for a new one.', 410, 'INVITATION_EXPIRED');

/** A link to localhost is useless to the person invited, so production refuses to send one. */
export const assertInvitationLinksConfigured = (): void => {
  if (config.isProduction && /localhost|127\.0\.0\.1/.test(config.frontend.invitationUrl)) {
    throw new AppError(
      'Invitations are not configured on this server.',
      503,
      'INVITATION_LINKS_NOT_CONFIGURED',
    );
  }
};

export type EmailDelivery = 'SENT' | 'FAILED';

/** Called after commit. A failed delivery is reported, not thrown: the invitation can be resent. */
export const sendInvitationEmail = async (input: {
  to: string;
  path: 'driver-invitations/accept' | 'fleet-manager-invitations/accept';
  token: string;
  subject: string;
  heading: string;
  intro: string;
}): Promise<EmailDelivery> => {
  const base = config.frontend.invitationUrl.replace(/\/+$/, '');
  const result = await sendEmail({
    to: input.to,
    subject: input.subject,
    template: 'invitation',
    data: {
      heading: input.heading,
      intro: input.intro,
      inviteUrl: `${base}/${input.path}?token=${input.token}`,
      expiresInDays: INVITATION_TTL_DAYS,
    },
  });
  return result.success ? 'SENT' : 'FAILED';
};

export const findUserByEmail = (email: string, db: TransactionClient = prisma) =>
  db.user.findUnique({
    where: { email },
    select: { id: true, role: true, status: true, isDeleted: true },
  });

/**
 * An invitation to an address that already has an account is accepted by signing for that account:
 * same role, usable account, right password. The token alone never takes an account over.
 */
export const assertExistingAccount = async (
  user: { id: string; role: UserRole; status: UserStatus; isDeleted: boolean },
  role: UserRole,
  password: string,
): Promise<void> => {
  if (user.role !== role) {
    throw new AppError(
      'This email address already belongs to a different kind of account.',
      409,
      'INVITATION_EMAIL_IN_USE',
    );
  }
  const account = await prisma.account.findFirst({
    where: { userId: user.id, provider: 'CREDENTIALS', isDeleted: false },
    select: { passwordHash: true },
  });
  if (!account?.passwordHash || !(await verifyPassword(password, account.passwordHash))) {
    throw new AppError('The password is not correct.', 401, 'INVALID_CREDENTIALS');
  }
  if (user.isDeleted || user.status === 'SUSPENDED' || user.status === 'DEACTIVATED') {
    throw new AppError('This account cannot accept invitations.', 403, 'ACCOUNT_NOT_ELIGIBLE');
  }
};

export const assertStrongPassword = (password: string): void => {
  const parsed = passwordSchema.safeParse(password);
  if (!parsed.success) {
    throw new AppError(parsed.error.issues[0].message, 422, 'VALIDATION_ERROR');
  }
};

export interface InvitedProfileInput {
  firstName?: string;
  lastName?: string;
  phone?: string;
}

/** The token was delivered to this address, so the address counts as verified. */
export const createInvitedAccount = async (
  tx: TransactionClient,
  input: InvitedProfileInput & {
    email: string;
    passwordHash: string;
    role: 'DRIVER' | 'FLEET_MANAGER';
    status: UserStatus;
    referralCode: string;
  },
) => {
  try {
    const user = await tx.user.create({
      data: {
        email: input.email,
        phone: input.phone ?? null,
        firstName: input.firstName ?? null,
        lastName: input.lastName ?? null,
        role: input.role,
        status: input.status,
        referralCode: input.referralCode,
        isEmailVerified: true,
      },
      select: { id: true },
    });
    await tx.account.create({
      data: {
        userId: user.id,
        provider: 'CREDENTIALS',
        providerAccountId: user.id,
        email: input.email,
        phone: input.phone ?? null,
        passwordHash: input.passwordHash,
      },
    });
    await tx.wallet.create({ data: { userId: user.id, balance: 0, currency: WALLET_CURRENCY } });
    return user;
  } catch (err) {
    // A referral code collision is retried by the caller; a taken phone number is the person's to fix.
    if (
      err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === 'P2002' &&
      JSON.stringify(err.meta ?? {}).includes('phone')
    ) {
      throw new AppError('This phone number is already in use.', 409, 'PHONE_ALREADY_IN_USE');
    }
    throw err;
  }
};
