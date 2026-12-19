import 'dotenv/config';
import prisma from '../src/config/db';
import { createPart9Fixtures } from '../scripts/helpers/part9-fixtures';
import { createPart10Fixtures } from '../scripts/helpers/part10-fixtures';
import { createPart13Fixtures } from '../scripts/helpers/part13-fixtures';
import { totpCode, totpStep } from '../src/utils/totp';

const BASE = process.env.POSTMAN_BASE_URL ?? 'http://localhost:5000/api/v1';
const OWNER_EMAIL = process.env.POSTMAN_OWNER_EMAIL ?? 'operator.approved@deligo.test';
const SEED_DRIVER_PASSWORD = process.env.POSTMAN_SEED_DRIVER_PASSWORD ?? 'Driver@123';

async function login(route: string, email: string, password: string): Promise<string> {
  const response = await fetch(`${BASE}${route}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const json = (await response.json()) as {
    data?: { tokens?: { accessToken?: string } };
    message?: string;
  };
  const token = json.data?.tokens?.accessToken;
  if (!response.ok || !token) {
    throw new Error(`Login failed (${route}): ${response.status} ${json.message ?? ''}`);
  }
  return token;
}

async function adminLogin(email: string, password: string): Promise<string> {
  type MfaJson = {
    data?: { mfaEnrollmentToken?: string; secret?: string; tokens?: { accessToken?: string } };
    message?: string;
  };
  const post = async (route: string, body: object): Promise<{ status: number; json: MfaJson }> => {
    const response = await fetch(`${BASE}${route}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: response.status, json: (await response.json()) as MfaJson };
  };

  const first = await post('/auth/admin/login', { email, password });
  const mfaEnrollmentToken = first.json.data?.mfaEnrollmentToken;
  if (!mfaEnrollmentToken) {
    throw new Error(
      `Admin login failed (${email}): ${first.status} ${first.json.message ?? ''}. ` +
        'An Admin that already has an authenticator must sign in from Postman (Admin sign-in (MFA)).',
    );
  }
  const secret = (await post('/security/mfa/setup', { mfaEnrollmentToken })).json.data?.secret;
  if (!secret) throw new Error(`Authenticator setup failed (${email})`);
  const verify = await post('/security/mfa/verify', {
    mfaEnrollmentToken,
    code: totpCode(secret, totpStep()),
  });
  const token = verify.json.data?.tokens?.accessToken;
  if (!token) {
    throw new Error(
      `Authenticator verify failed (${email}): ${verify.status} ${verify.json.message ?? ''}`,
    );
  }
  return token;
}

async function customerToken(email: string): Promise<string> {
  const requestOtp = await fetch(`${BASE}/auth/customer/request-otp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email }),
  });
  const requestJson = (await requestOtp.json()) as {
    data?: { authSessionId?: string };
    message?: string;
  };
  const authSessionId = requestJson.data?.authSessionId;
  if (!requestOtp.ok || !authSessionId) {
    throw new Error(
      `Customer OTP request failed: ${requestOtp.status} ${requestJson.message ?? ''}`,
    );
  }

  const verify = await fetch(`${BASE}/auth/customer/verify-otp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ authSessionId, email, otp: '123456' }),
  });
  const verifyJson = (await verify.json()) as {
    data?: { tokens?: { accessToken?: string } };
    message?: string;
  };
  const token = verifyJson.data?.tokens?.accessToken;
  if (!verify.ok || !token) {
    throw new Error(`Customer OTP verify failed: ${verify.status} ${verifyJson.message ?? ''}`);
  }
  return token;
}

async function main(): Promise<void> {
  const stamp = Date.now();
  const part9 = await createPart9Fixtures(prisma, OWNER_EMAIL);
  const part10 = await createPart10Fixtures(prisma, OWNER_EMAIL, SEED_DRIVER_PASSWORD);
  const part13 = await createPart13Fixtures(prisma);
  const part14 = await createPart13Fixtures(prisma);

  try {
    const tokens = {
      part9OperatorId: part9.operatorId,
      part9PrimaryDriverProfileId: part9.primaryDriverProfileId,
      part9PrimaryDriverUserId: part9.primaryDriverUserId,
      part9ExpiredDocumentDriverProfileId: part9.expiredDocumentDriverProfileId,
      part9EligibleDriverProfileId: part9.eligibleDriverProfileId,
      part9ForeignDriverProfileId: part9.foreignDriverProfileId,
      part9BlockOverrideId: '',
      part9ExemptionOverrideId: '',
      part10BlockedDriverProfileId: part10.blockedDriverProfileId,
      part10BlockedDriverUserId: part10.blockedDriverUserId,
      part10BlockedDriverToken: await login(
        '/auth/driver/login',
        part10.blockedDriverEmail,
        SEED_DRIVER_PASSWORD,
      ),
      part13CustomerToken: await customerToken(`part13.customer.${stamp}@deligo.test`),
      part13OtherCustomerToken: await customerToken(`part13.other.${stamp}@deligo.test`),
      part13DriverToken: await login('/auth/driver/login', part13.driverEmail, part13.password),
      part13SecondDriverToken: await login(
        '/auth/driver/login',
        part13.secondDriverEmail,
        part13.password,
      ),
      part13SecondDriverProfileId: part13.secondDriverProfileId,
      part13OperatorToken: await login(
        '/auth/operator/login',
        part13.operatorEmail,
        part13.password,
      ),
      part13FleetManagerToken: await login(
        '/auth/fleet-manager/login',
        part13.fleetEmail,
        part13.password,
      ),
      part13AdminToken: await adminLogin(part13.adminEmail, part13.password),
      part14CustomerToken: await customerToken(`part14.customer.${stamp}@deligo.test`),
      part14DriverToken: await login('/auth/driver/login', part14.driverEmail, part14.password),
      part14SecondDriverToken: await login(
        '/auth/driver/login',
        part14.secondDriverEmail,
        part14.password,
      ),
      part14AdminToken: await adminLogin(part14.adminEmail, part14.password),
      part14DriverProfileId: part14.driverProfileId,
      part14SecondDriverProfileId: part14.secondDriverProfileId,
      part14UnknownOfferId: '00000000-0000-4000-8000-000000000000',
    };
    console.log(JSON.stringify(tokens, null, 2));
  } finally {
    await prisma.$disconnect();
  }
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});
