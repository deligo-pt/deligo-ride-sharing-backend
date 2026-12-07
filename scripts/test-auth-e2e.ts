// Local-only guard first: a throwaway local database, a local Redis (DB 14), and no real e-mail,
// SMS, storage or push. Run it with `npm run test:e2e` against a throwaway database only.
import './helpers/isolated-redis-db';
import { network } from './helpers/local-only-env';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { createApp } from '../src/app';
import prisma from '../src/config/db';
import { redis } from '../src/utils/redis';

/**
 * End-to-end over HTTP for the Driver account lifecycle, against the current routes:
 *   POST /auth/driver/signup -> /auth/driver/resend-otp -> /auth/driver/verify-otp
 *   POST /auth/driver/login -> /auth/refresh-token -> /auth/logout, then GET /profile/me with the old token.
 *
 * It replaces the earlier /auth/signup/* script (those routes no longer exist; sign-up is per
 * portal, and password sign-in has no phone variant). The address is on `@deligo.test`, the
 * development test domain: no code is ever sent to it.
 */

interface ApiBody {
  success?: boolean;
  code?: string;
  message?: string;
  details?: { remainingAttempts?: number };
  data?: {
    authSessionId?: string;
    user?: { id: string; role: string; status: string; email: string };
    tokens?: { accessToken: string; refreshToken?: string };
  };
}

const KNOWN_OTP = '789123';
const sha256 = (value: string): string => crypto.createHash('sha256').update(value).digest('hex');

async function runTests(): Promise<void> {
  console.log('🚀 Starting Deligo Auth E2E Test Suite (Driver lifecycle)...\n');

  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 3000;
  const apiUrl = `http://127.0.0.1:${port}/api/v1`;
  const baseUrl = `${apiUrl}/auth`;

  const post = async (
    path: string,
    body: unknown,
    headers: Record<string, string> = {},
  ): Promise<{ status: number; json: ApiBody }> => {
    const res = await fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
    return { status: res.status, json: (await res.json()) as ApiBody };
  };

  const testEmail = `e2e.driver.${Date.now()}@deligo.test`;
  const testPassword = 'StrongPassword123!';
  let authSessionId = '';
  let createdUserId = '';
  let exitCode = 0;

  try {
    console.log('▶ Test 1: POST /auth/driver/signup');
    const init = await post('/driver/signup', { email: testEmail, password: testPassword });
    assert.equal(init.status, 200, `signup failed: ${JSON.stringify(init.json)}`);
    assert.ok(init.json.success);
    authSessionId = init.json.data?.authSessionId ?? '';
    assert.ok(authSessionId, 'the response carries authSessionId');
    const sessionKey = `auth:session:${authSessionId}`;
    const sessionRaw = await redis.get(sessionKey);
    assert.ok(sessionRaw, 'the OTP session is in Redis');
    const sessionObj = JSON.parse(sessionRaw) as { flowType: string; otp: { codeHash: string } };
    assert.equal(sessionObj.flowType, 'DRIVER');
    console.log(`  ✅ Session initiated: ${authSessionId}, TTL ${await redis.ttl(sessionKey)}s`);

    console.log('\n▶ Test 2: POST /auth/driver/resend-otp straight away (cooldown)');
    const cooldown = await post('/driver/resend-otp', { authSessionId, email: testEmail });
    assert.equal(cooldown.status, 429, `expected 429, got ${cooldown.status}`);
    console.log('  ✅ Cooldown enforced (429)');

    console.log('\n▶ Test 3: POST /auth/driver/verify-otp with a wrong code');
    const wrong = await post('/driver/verify-otp', {
      authSessionId,
      email: testEmail,
      otp: '000000',
    });
    assert.equal(wrong.status, 400, `expected 400, got ${wrong.status}`);
    assert.equal(wrong.json.code, 'BAD_REQUEST');
    console.log(`  ✅ Wrong code rejected, remaining: ${wrong.json.details?.remainingAttempts}`);

    console.log('\n▶ Test 4: POST /auth/driver/verify-otp with the right code');
    // The real code was only ever mailed, and mail is disabled here: put a known code in its place.
    sessionObj.otp.codeHash = sha256(KNOWN_OTP);
    await redis.set(sessionKey, JSON.stringify(sessionObj), 'KEEPTTL');
    const verify = await post('/driver/verify-otp', {
      authSessionId,
      email: testEmail,
      otp: KNOWN_OTP,
    });
    assert.equal(verify.status, 201, `verify failed: ${JSON.stringify(verify.json)}`);
    const created = verify.json.data?.user;
    assert.ok(created, 'the response carries the user');
    createdUserId = created.id;
    assert.equal(created.role, 'DRIVER');
    assert.equal(created.status, 'PENDING_VERIFICATION', 'a new Driver is not ACTIVE yet');
    assert.ok(verify.json.data?.tokens?.accessToken, 'a session is issued so KYC can be submitted');

    const inDb = await prisma.user.findUniqueOrThrow({
      where: { id: createdUserId },
      include: { account: true, driverProfile: true, customerProfile: true, wallet: true },
    });
    assert.equal(inDb.status, 'PENDING_VERIFICATION');
    assert.equal(inDb.isEmailVerified, true);
    assert.ok(inDb.driverProfile, 'DriverProfile exists');
    assert.equal(inDb.driverProfile.kycStatus, 'NOT_SUBMITTED');
    assert.equal(inDb.driverProfile.isAvailable, false);
    assert.equal(inDb.customerProfile, null, 'a Driver gets no CustomerProfile');
    assert.ok(inDb.wallet, 'wallet exists');
    assert.ok(inDb.account.length > 0, 'credentials account exists');
    assert.equal(await redis.get(sessionKey), null, 'the OTP session is single-use');
    console.log('  ✅ User, Account, DriverProfile (NOT_SUBMITTED) and Wallet created atomically');

    console.log('\n▶ Test 5: POST /auth/driver/login with the email');
    const login = await post('/driver/login', {
      email: testEmail,
      password: testPassword,
      rememberMe: true,
    });
    assert.equal(login.status, 200, `login failed: ${JSON.stringify(login.json)}`);
    assert.equal(login.json.data?.user?.email, testEmail);
    console.log('  ✅ A Driver can sign in while PENDING_VERIFICATION');

    console.log('\n▶ Test 6: POST /auth/driver/login with a wrong password');
    const bad = await post('/driver/login', { email: testEmail, password: 'WrongPassword!' });
    assert.equal(bad.status, 401, `expected 401, got ${bad.status}`);
    console.log('  ✅ Invalid credentials return 401');

    console.log('\n▶ Test 7: POST /auth/refresh-token (rotation)');
    const login2 = await post('/driver/login', {
      email: testEmail,
      password: testPassword,
      includeRefreshToken: true,
    });
    assert.equal(login2.status, 200, JSON.stringify(login2.json));
    const firstRefresh = login2.json.data?.tokens?.refreshToken;
    assert.ok(firstRefresh, 'a refresh token was returned');
    const rotated = await post('/refresh-token', {
      refreshToken: firstRefresh,
      includeRefreshToken: true,
    });
    assert.equal(rotated.status, 200, JSON.stringify(rotated.json));
    const rotatedRefresh = rotated.json.data?.tokens?.refreshToken;
    const rotatedAccess = rotated.json.data?.tokens?.accessToken;
    assert.ok(rotatedRefresh && rotatedAccess);
    console.log('  ✅ Refresh token rotated');

    console.log('\n▶ Test 8: reusing the old refresh token (breach detection)');
    const reuse = await post('/refresh-token', { refreshToken: firstRefresh });
    assert.equal(reuse.status, 401, `expected 401, got ${reuse.status}`);
    console.log('  ✅ Reuse of a rotated token is rejected');

    console.log('\n▶ Test 9: POST /auth/logout');
    const logout = await fetch(`${baseUrl}/logout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${rotatedAccess}` },
      body: JSON.stringify({ refreshToken: rotatedRefresh }),
    });
    assert.equal(logout.status, 200, `logout failed: ${logout.status}`);
    console.log('  ✅ Logout succeeded');

    console.log('\n▶ Test 10: the logged-out access token is refused');
    const afterLogout = await fetch(`${apiUrl}/profile/me`, {
      headers: { Authorization: `Bearer ${rotatedAccess}` },
    });
    const afterBody = (await afterLogout.json()) as ApiBody;
    assert.equal(afterLogout.status, 401, JSON.stringify(afterBody));
    assert.match(String(afterBody.message), /revoked/i);
    console.log('  ✅ A revoked access token is rejected by the auth middleware');

    assert.equal(network.blockedRequests, 0, 'no outgoing HTTP call was attempted');
    assert.equal(network.blockedStorageCalls, 0, 'no storage call was attempted');

    console.log('\n🎉 ALL 10 E2E TESTS PASSED SUCCESSFULLY! 🎉\n');
  } catch (err) {
    console.error('\n❌ E2E TEST FAILED:', err);
    exitCode = 1;
  } finally {
    console.log('🧹 Cleaning up test records and Redis keys...');
    try {
      if (createdUserId) {
        await prisma.session.deleteMany({ where: { userId: createdUserId } });
        await prisma.wallet.deleteMany({ where: { userId: createdUserId } });
        await prisma.driverProfile.deleteMany({ where: { userId: createdUserId } });
        await prisma.account.deleteMany({ where: { userId: createdUserId } });
        await prisma.user.deleteMany({ where: { id: createdUserId } });
      }
      const keys = [
        `otp:cooldown:${testEmail}`,
        `otp:hourly:${testEmail}`,
        ...(authSessionId
          ? [`auth:session:${authSessionId}`, `auth:otp:attempts:${authSessionId}`]
          : []),
      ];
      if (createdUserId) {
        const [, found] = await redis.scan('0', 'MATCH', `*${createdUserId}*`, 'COUNT', 1000);
        keys.push(...found);
      }
      await redis.del(...keys);
    } catch (err) {
      console.warn('  ⚠️ Cleanup warning:', (err as Error).message);
    }

    server.close();
    await prisma.$disconnect();
    redis.disconnect();
    process.exit(exitCode);
  }
}

void runTests();
