// Local-only guard first: a throwaway local database, a local Redis (DB 14), and no real e-mail,
// SMS, storage or push. Run it with `npm run test:driver` against a throwaway database only.
import './helpers/isolated-redis-db';
import { network } from './helpers/local-only-env';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import bcrypt from 'bcrypt';
import prisma from '../src/config/db';
import { redis } from '../src/utils/redis';
import { ForbiddenError } from '../src/utils/errors';
import { AuthService } from '../src/modules/auth/auth.service';

/**
 * Driver sign-up and sign-in against the current flow:
 *   signup (email + password) -> OTP session `auth:session:<authSessionId>` -> verify-otp (needs the
 *   same email) -> User PENDING_VERIFICATION, DriverProfile NOT_SUBMITTED, a session is issued.
 * ACTIVE is reached only through KYC approval, never by signing up (see test-kyc-transitions).
 *
 * The address is on `@deligo.test`, the development test domain: nothing is sent to it.
 */

const KNOWN_OTP = '482913';
const sha256 = (value: string): string => crypto.createHash('sha256').update(value).digest('hex');
const sessionKey = (authSessionId: string): string => `auth:session:${authSessionId}`;

async function runDriverAuthTests(): Promise<void> {
  console.log('🚀 Starting Driver Auth Integration Tests...\n');
  const testId = crypto.randomBytes(4).toString('hex');
  const clientInfo = { userAgent: 'DriverAuthTestRunner/1.0', ipAddress: '127.0.0.1' };

  const createdUserIds: string[] = [];
  const redisKeys: string[] = [];

  try {
    console.log('--- Test 1: Driver signup lifecycle ---');
    const driverEmail = `driver_test_${testId}@deligo.test`;
    const driverPassword = 'DriverPassword123!';

    const init = await AuthService.initiateSignup(
      { email: driverEmail, password: driverPassword },
      'DRIVER',
    );
    redisKeys.push(
      sessionKey(init.authSessionId),
      `auth:otp:attempts:${init.authSessionId}`,
      `otp:cooldown:${driverEmail}`,
      `otp:hourly:${driverEmail}`,
    );
    assert.ok(init.authSessionId, 'initiateSignup returns authSessionId');
    assert.equal(init.channel, 'EMAIL');
    console.log(`✅ Driver signup initiated: authSessionId = ${init.authSessionId}`);

    const raw = await redis.get(sessionKey(init.authSessionId));
    assert.ok(raw, 'the OTP session is stored in Redis under auth:session:<id>');
    const session = JSON.parse(raw) as {
      flowType: string;
      payload: { role: string; email: string };
      otp: { codeHash: string };
    };
    assert.equal(session.flowType, 'DRIVER');
    assert.equal(session.payload.role, 'DRIVER');
    assert.equal(session.payload.email, driverEmail);
    console.log('✅ Redis session stores the role strictly as DRIVER');

    // The real code was only ever mailed, and mail is disabled here: put a known code in its place.
    session.otp.codeHash = sha256(KNOWN_OTP);
    await redis.set(sessionKey(init.authSessionId), JSON.stringify(session), 'KEEPTTL');

    await assert.rejects(
      AuthService.verifySignupOtp(
        { authSessionId: init.authSessionId, email: `other_${testId}@deligo.test`, otp: KNOWN_OTP },
        clientInfo,
        'DRIVER',
      ),
      'verification needs the email the signup started with',
    );
    await assert.rejects(
      AuthService.verifySignupOtp(
        { authSessionId: init.authSessionId, email: driverEmail, otp: KNOWN_OTP },
        clientInfo,
        'OPERATOR',
      ),
      'a Driver code cannot finish an Operator signup',
    );
    console.log('✅ Wrong email and wrong flow are refused');

    const verified = await AuthService.verifySignupOtp(
      { authSessionId: init.authSessionId, email: driverEmail, otp: KNOWN_OTP },
      clientInfo,
      'DRIVER',
    );
    createdUserIds.push(verified.user.id);

    assert.equal(verified.user.role, 'DRIVER');
    assert.equal(
      verified.user.status,
      'PENDING_VERIFICATION',
      'a new Driver is not ACTIVE until KYC is approved',
    );
    assert.ok(verified.tokens.accessToken, 'a Driver can sign in while onboarding');
    console.log(
      `✅ OTP verified: User ${verified.user.id}, role ${verified.user.role}, status ${verified.user.status}`,
    );

    const dbUser = await prisma.user.findUniqueOrThrow({ where: { id: verified.user.id } });
    assert.equal(dbUser.role, 'DRIVER');
    assert.equal(dbUser.status, 'PENDING_VERIFICATION');
    assert.equal(dbUser.previousStatus, null);
    assert.equal(dbUser.isEmailVerified, true);

    const profile = await prisma.driverProfile.findUnique({ where: { userId: verified.user.id } });
    assert.ok(profile, 'DriverProfile was created');
    assert.equal(profile.kycStatus, 'NOT_SUBMITTED');
    assert.equal(profile.previousKycStatus, null);
    assert.equal(profile.isAvailable, false);
    assert.equal(profile.licenseNumber, null);
    assert.equal(profile.licenseExpiresAt, null);
    assert.equal(
      await prisma.driverDocument.count({ where: { driverProfileId: profile.id } }),
      0,
      'no document row exists before KYC is submitted',
    );
    console.log('✅ DriverProfile: kycStatus NOT_SUBMITTED, isAvailable false, no licence data');

    assert.equal(
      await prisma.customerProfile.count({ where: { userId: verified.user.id } }),
      0,
      'a Driver gets no CustomerProfile',
    );
    assert.ok(
      await prisma.account.findFirst({
        where: { userId: verified.user.id, provider: 'CREDENTIALS' },
      }),
      'credentials account exists',
    );
    assert.ok(await prisma.wallet.findUnique({ where: { userId: verified.user.id } }), 'wallet');
    console.log('✅ Credentials account and wallet exist, no CustomerProfile');

    assert.equal(
      await redis.get(sessionKey(init.authSessionId)),
      null,
      'the OTP session is single-use',
    );
    await assert.rejects(
      AuthService.verifySignupOtp(
        { authSessionId: init.authSessionId, email: driverEmail, otp: KNOWN_OTP },
        clientInfo,
        'DRIVER',
      ),
      'the code cannot be used twice',
    );
    console.log('✅ OTP session is consumed');

    console.log('\n--- Test 2: Role isolation on login ---');
    const customerEmail = `customer_test_${testId}@deligo.test`;
    const customerPassword = 'CustomerPassword123!';
    const customer = await prisma.user.create({
      data: {
        email: customerEmail,
        firstName: 'Jane',
        lastName: 'CustomerTest',
        role: 'CUSTOMER',
        status: 'ACTIVE',
        referralCode: `CS${testId.toUpperCase()}1`,
        isEmailVerified: true,
      },
    });
    createdUserIds.push(customer.id);
    await prisma.account.create({
      data: {
        userId: customer.id,
        provider: 'CREDENTIALS',
        providerAccountId: customer.id,
        email: customerEmail,
        passwordHash: await bcrypt.hash(customerPassword, 10),
      },
    });

    const driverLogin = await AuthService.login(
      { email: driverEmail, password: driverPassword, rememberMe: false },
      clientInfo,
      ['DRIVER'],
    );
    assert.equal(driverLogin.user?.role, 'DRIVER');
    assert.equal(driverLogin.user?.status, 'PENDING_VERIFICATION');
    console.log('✅ A Driver signs in through the driver portal while still PENDING_VERIFICATION');

    await assert.rejects(
      AuthService.login(
        { email: customerEmail, password: customerPassword, rememberMe: false },
        clientInfo,
        ['DRIVER'],
      ),
      ForbiddenError,
    );
    console.log('✅ A Customer is blocked from the driver portal');

    await assert.rejects(
      AuthService.login(
        { email: driverEmail, password: driverPassword, rememberMe: false },
        clientInfo,
        ['ADMIN', 'SUPER_ADMIN'],
      ),
      ForbiddenError,
    );
    console.log('✅ A Driver is blocked from the admin portal');

    await assert.rejects(
      AuthService.login(
        { email: driverEmail, password: 'WrongPassword!', rememberMe: false },
        clientInfo,
        ['DRIVER'],
      ),
    );
    console.log('✅ A wrong password is rejected');

    // Customers sign in by one-time code, not by password: there is no CUSTOMER password portal.
    assert.equal(network.blockedRequests, 0, 'no outgoing HTTP call was attempted');
    assert.equal(network.blockedStorageCalls, 0, 'no storage call was attempted');
    assert.equal(network.blockedPushes, 0, 'no push was attempted');

    console.log('\n🎉 ALL DRIVER AUTH TESTS PASSED SUCCESSFULLY! 🎉\n');
  } finally {
    console.log('🧹 Cleaning up test database records and Redis keys...');
    for (const userId of createdUserIds) {
      try {
        await prisma.session.deleteMany({ where: { userId } });
        await prisma.wallet.deleteMany({ where: { userId } });
        await prisma.customerProfile.deleteMany({ where: { userId } });
        await prisma.driverProfile.deleteMany({ where: { userId } });
        await prisma.account.deleteMany({ where: { userId } });
        await prisma.user.deleteMany({ where: { id: userId } });
      } catch (cleanupErr) {
        console.warn(`Failed to cleanup user ${userId}:`, cleanupErr);
      }
    }
    try {
      // Rate-limit counters and token records are keyed by e-mail or user id.
      for (const userId of createdUserIds) {
        const [, found] = await redis.scan('0', 'MATCH', `*${userId}*`, 'COUNT', 1000);
        redisKeys.push(...found);
      }
      if (redisKeys.length > 0) await redis.del(...redisKeys);
    } catch (redisErr) {
      console.warn('Failed to clean up Redis keys:', redisErr);
    }
    console.log('🧹 Cleanup complete.');
    await prisma.$disconnect();
    await redis.quit();
  }
}

runDriverAuthTests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('❌ Test failed with error:', err);
    process.exit(1);
  });
