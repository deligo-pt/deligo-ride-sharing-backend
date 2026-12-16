/**
 * Administrators sign in with two factors. This gives a test administrator a known authenticator and
 * finishes the second step, so a test still gets its tokens from one call. Import it after
 * `./local-only-env`: it loads the application's database and Redis clients.
 */
import prisma from '../../src/config/db';
import redisClient from '../../src/utils/redis-client';
import { encryptValue } from '../../src/utils/data-protection';
import { generateTotpSecret, totpCode, totpStep } from '../../src/utils/totp';

export const ADMIN_TEST_TOTP_SECRET = generateTotpSecret();

export const currentAdminCode = (): string => totpCode(ADMIN_TEST_TOTP_SECRET, totpStep());

/** A working factor with no used codes. Does nothing for an account that is not an administrator. */
export const giveAdminMfa = async (emailOrId: string): Promise<void> => {
  const user = await prisma.user.findFirst({
    where: { OR: [{ id: emailOrId }, { email: emailOrId.trim().toLowerCase() }] },
    select: { id: true, role: true },
  });
  if (!user || (user.role !== 'ADMIN' && user.role !== 'SUPER_ADMIN')) return;
  await prisma.mfaCredential.deleteMany({ where: { userId: user.id } });
  await prisma.mfaCredential.create({
    data: {
      userId: user.id,
      method: 'TOTP',
      status: 'ACTIVE',
      secretEncrypted: encryptValue(ADMIN_TEST_TOTP_SECRET),
      verifiedAt: new Date(),
    },
  });
  await redisClient.del(`auth:mfa-attempts:${user.id}`);
};

/**
 * Signs in with `login` and, when it answers with a challenge, completes it with `finish` (a call to
 * `POST /auth/login/mfa`). Any other answer, including every non-administrator's, is returned as is.
 */
export const withAdminMfa = async <R>(
  email: string,
  login: () => Promise<R>,
  dataOf: (response: R) => unknown,
  finish: (body: { mfaChallengeToken: string; code: string }) => Promise<R>,
): Promise<R> => {
  await giveAdminMfa(email);
  const first = await login();
  const token = (dataOf(first) as { mfaChallengeToken?: string } | undefined)?.mfaChallengeToken;
  return token ? finish({ mfaChallengeToken: token, code: currentAdminCode() }) : first;
};
