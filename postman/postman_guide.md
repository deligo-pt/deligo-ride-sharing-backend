# Manual Postman Testing Guide

This guide explains how to import and manually run the full DeliGo Ride-Sharing backend API using the files in the `postman/` folder:

- `DeliGo Ride-Sharing API.postman_collection.json` — collection name: **DeliGo Ride-Sharing API**
- `DeliGo-TVDE-Local.postman_environment.json` — environment name: **DeliGo-TVDE-Local**

> **Local/throwaway environments only.** The collection creates and mutates users, rides, vehicles, sessions, wallets and Redis keys. Never run it against production or a shared database.

---

## 1. Prerequisites

You need:

- Node.js and npm
- Local PostgreSQL
- Local Redis
- Postman desktop app
- A local `.env` configured to point at your local PostgreSQL and Redis

From the project root, prepare the backend:

```powershell
npm install
npx prisma generate
npx prisma migrate deploy
npm run seed:dev
npm run dev
```

The API should start on `http://localhost:5000`. Confirm it is running:

```powershell
curl http://localhost:5000/health
```

You can also use the Postman request **00 - Getting Started → Health check**.

Optional: if you need scheduled rides or background maintenance jobs during manual testing, start the worker in a second terminal:

```powershell
npm run dev:worker
```

The standard Postman collection tests synchronous API flows and does not require the worker.

### Recommended: use a throwaway database

The full collection mutates seeded data. For repeatable manual runs:

1. Create a local database named `throwaway_postman` (any name is fine; use a throwaway database).
2. Point your local `.env` `DATABASE_URL` / `DIRECT_URL` at it.
3. Run `npx prisma migrate deploy` and `npm run seed:dev`.
4. When finished, drop/recreate the database before the next full run.

See [Part 13 Testing](../docs/backend/modules/Part-13/07-TESTING.md) for the local-only guard used by the automated runners.

---

## 2. Import into Postman

1. Open Postman.
2. Click **Import**.
3. Import both files from `postman/`:
   - `DeliGo Ride-Sharing API.postman_collection.json`
   - `DeliGo-TVDE-Local.postman_environment.json`
4. At the top-right of Postman, select the environment **DeliGo-TVDE-Local**.

### Check the environment

Open **Environments → DeliGo-TVDE-Local** and verify:

| Variable | Value |
|---|---|
| `baseUrl` | `http://localhost:5000/api/v1` |
| `serverUrl` | `http://localhost:5000` |
| `otp` | `123456` |
| `testEmailDomain` | `deligo.test` |

If your backend uses a different port or host, update **both** `baseUrl` and `serverUrl`.

The collection's pre-request and test scripts populate most tokens and IDs automatically. Do not hand-edit generated IDs unless a section below tells you to.

The tracked environment file contains empty placeholders for provider secrets such as `stripeSecretKey` and `stripeWebhookSecret`. Paste local test values only in Postman's **Current Value** column (or import your own untracked local environment copy); never commit real/test secrets to `postman/DeliGo-TVDE-Local.postman_environment.json`.

### Environment variables for a full manual run

Add these variables to the environment before running the entire collection:

| Variable | Value | Why |
|---|---|---|
| `fullE2E` | `true` | Enables the collection's full-run mode and skips legacy Part 6/7/registration requests that are covered by dedicated suites. |
| `fullE2eIp` | `10.250.250.250` | Local forwarded-IP base used by the pre-request script. |
| `fullE2eSeq` | `0` | Counter used to generate one forwarded IP per request, isolating local rate-limit buckets. Reset to `0` before each run. |

The pre-request script increments `fullE2eSeq` and sends a unique `X-Forwarded-For` header per request when `fullE2E=true`. Without this, fast repeated OTP and ride requests can hit local `429` rate limits.

### Reset the environment between full runs

The collection writes tokens, IDs, generated emails and `runId` into the selected environment. To start a clean manual run:

- Delete and re-import `DeliGo-TVDE-Local.postman_environment.json`, **or**
- Clear these dynamic values before the next run:
  - `runId`
  - `fullE2eSeq` (set to `0`)
  - `newCustomerEmail`, `newDriverEmail`, `newOperatorEmail`, `inviteEmail`
  - generated tokens and IDs

If you reuse old generated emails, sign-up requests can return `409` because the accounts already exist.

---

## 3. Local seed accounts

`npm run seed:dev` creates these local accounts. All `@deligo.test` addresses use the fixed local code **`123456`** for OTP sign-in.

| Role | E-mail | Password | Notes |
|---|---|---|---|
| SUPER_ADMIN | `superadmin@deligo.test` | `SuperAdmin@123` | Global admin |
| ADMIN | `admin@deligo.test` | `Admin@123` | Regular admin |
| TVDE_OPERATOR (approved) | `operator.approved@deligo.test` | `Operator@123` | Approved local Operator |
| TVDE_OPERATOR (pending) | `fleet.pending@deligo.test` | `Fleet@123` | Under review |
| FLEET_MANAGER (full) | `fleet.manager@deligo.test` | `Fleet@123` | Full permissions |
| FLEET_MANAGER (limited) | `fleet.limited@deligo.test` | `Fleet@123` | `DRIVER_VIEW` + `VEHICLE_VIEW` only |
| DRIVER (eligible) | `driver.ready@deligo.test` | `Driver@123` | Approved KYC, active association and vehicle |
| DRIVER (approved, unassociated) | `driver.free@deligo.test` | `Driver@123` | Used for association flows |
| DRIVER (pending) | `driver.pending@deligo.test` | `Driver@123` | KYC under review |
| DRIVER A–D | `driver.a@deligo.test` … `driver.d@deligo.test` | `Driver@123` | Part 6 association fixtures |
| CUSTOMER | `customer@deligo.test` | OTP `123456` | Customers have no password |

The seed also creates pricing rules, Lisbon surcharge zones, the `WELCOME20` promo code, and an approved Operator/Vehicle fixture for `driver.ready`.

---

## 4. Recommended manual run order

The collection has nineteen top-level folders (793 requests):

| Folder | Requests | Purpose |
|---|---:|---|
| `00 - Getting Started` | 2 | Health check and API root |
| `01 - Shared Authentication` | 31 | Customer OTP sign-in, Driver/Operator sign-up, seeded password logins, Admin sign-in (MFA), refresh tokens |
| `02 - Customer Panel` | 9 | Customer profile, contacts, referrals, wallet |
| `03 - Driver Panel` | 48 | Driver eligibility, documents, registration, association, history, wallet |
| `04 - TVDE Operator Panel` | 113 | Onboarding, associations, vehicles, licence, Part 8 assignments, Part 9/10 views |
| `05 - Fleet Manager Panel` | 15 | Fleet Manager association/vehicle/assignment permissions |
| `06 - Admin Panel` | 86 | Admin invitations, users, registration review, KYC/vehicle review, eligibility, referrals, dispatch |
| `08 - Shared Resources` | 7 | Reference/documentation requests |
| `13 - Part 13 Ride Management` | 47 | Ride lifecycle, takeover protection, outbox, fare/idempotency, cancellation privacy, arrival checks |
| `14 - Part 14 Ride Matching & Dispatch` | 34 | Dispatch offers, acceptance, timeout and reassignment flows |
| `15 - Part 15 Real-Time Location Tracking` | 20 | Driver GPS ingestion, live tracking, geofence and location monitoring |
| `16 - Part 16 Fare Calculation & Pricing` | 16 | Pricing config drafts/activation approval, history, monitoring, estimate/FareQuote, Ride fare read and fare adjustments |
| `17 - Part 17 Payment Management` | 20 | Single provider-aware flow (`part17Provider=STRIPE` or `MOCK`): payment configuration and card SetupIntent, saved method register, Stripe PaymentIntent or mock payment create, list/detail/status/confirm/retry, provider-signed webhook, saved method removal, Admin search/detail/history, refund requested by one admin and approved by a second admin (maker-checker), reconciliation/discrepancies |
| `18 - Part 18 Wallet & Transaction Management` | 24 | Wallet, top-up, wallet and split payment, admin adjustments, ledger and reconciliation |
| `19 - Part 19 Driver Earnings & Payouts` | 61 | Earning policies, earnings, payout accounts, payout requests, approvals by two administrators, webhook, Operator and Fleet Manager views |
| `20 - Part 20 Operator Revenue & Settlement` | 52 | Agreements, revenue, holds, adjustments, settlement accounts and configuration, settlements, approvals by two administrators, webhook, Operator and Fleet Manager views |
| `21 - Part 21 Cancellation & Refund Management` | 39 | Policies, cancellation with a fee, review by an administrator, no-shows, refund requests and approval by a second administrator, disputes, Operator and Fleet Manager reports |
| `22 - Part 22 System Architecture & Infrastructure` | 6 | Health endpoints, request and correlation ids, error body. No sign-in, no fixtures |
| `99 - Remaining API Endpoints` | 163 | Every other backend route, so each API can be tried by hand. Uses `coverageId` where no real record is needed, and then expects a 404 or a validation error |

Run the folders in this order:

```text
00 - Getting Started
01 - Shared Authentication
02 - Customer Panel
03 - Driver Panel
04 - TVDE Operator Panel
05 - Fleet Manager Panel
06 - Admin Panel
08 - Shared Resources
13 - Part 13 Ride Management
14 - Part 14 Ride Matching & Dispatch
15 - Part 15 Real-Time Location Tracking
16 - Part 16 Fare Calculation & Pricing
17 - Part 17 Payment Management
18 - Part 18 Wallet & Transaction Management
19 - Part 19 Driver Earnings & Payouts
20 - Part 20 Operator Revenue & Settlement
21 - Part 21 Cancellation & Refund Management
22 - Part 22 System Architecture & Infrastructure
99 - Remaining API Endpoints
```

The Part 16 folder includes its own setup requests (Admin/Super Admin login and Customer OTP), so it
can also be run on its own against a freshly seeded local throwaway database. Its fare read and
adjustment requests use `part13RideId` when present, or `part16RideId` for a completed Ride
populated by another flow.

There is one Part 17 folder, **`17 - Part 17 Payment Management`**, and it is provider-aware via
the environment variable `part17Provider` (the folder pre-request defaults it to `STRIPE` when
missing):

- `part17Provider=STRIPE` (default manual mode) — requires backend `PAYMENT_DEFAULT_PROVIDER=STRIPE`,
  test keys `STRIPE_SECRET_KEY`/`STRIPE_WEBHOOK_SECRET` in local `.env`, and Postman environment
  Current Values `stripeSecretKey`/`stripeWebhookSecret` (test mode only; never commit). Request `01`
  pre-request creates a Stripe test card PaymentMethod (`tok_visa`, `pm_...`) using
  `stripeSecretKey`, then registers it with the backend; request `02` creates an immediate Stripe
  payment (`SUCCEEDED`); request `09` sends a locally signed Stripe `payment_intent.succeeded`
  event using `stripeWebhookSecret` to `/webhooks/payments/stripe`. For real local Stripe webhook
  delivery run Stripe CLI authenticated to the same account, e.g.
  `stripe listen --api-key <sk_test_...> --forward-to http://localhost:5000/api/v1/webhooks/payments/stripe`;
  its signing secret must match backend `STRIPE_WEBHOOK_SECRET` and Postman `stripeWebhookSecret`.
- `part17Provider=MOCK` — offline local regression mode; set backend
  `PAYMENT_DEFAULT_PROVIDER=MOCK`. Request `01` uses a local mock token reference and request `09`
  computes its mock HMAC signature in the pre-script from the `mockWebhookSecret` environment variable (must equal backend `PAYMENT_MOCK_WEBHOOK_SECRET`; MOCK is never available when `NODE_ENV=production`); no Stripe keys or
  network calls are used. The automated runner (`npm run test:postman:part17`) sets
  `part17Provider=MOCK`, creates its own isolated fixtures and starts an in-process API.

Set `part17CustomerToken`, `part17AdminToken`, `part17CheckerToken` and `part17RideId` for a fresh COMPLETED Ride owned by
that Customer with no existing Payment (or inherit `part16CustomerToken`/`part16AdminToken`/
`part16RideId` from earlier folders). Part 17 environment variables include `part17Provider`,
`part17ProviderMethodId`, `part17PaymentIntentId`, `part17WebhookProvider`,
`part17WebhookStripeSignature` and the existing payment/refund/webhook variables. A refund is made in two steps
by two different administrators (maker-checker): `part17AdminToken` (holds `admin:refund:initiate`) asks in request 13,
and `part17CheckerToken` (a different admin holding `admin:refund:approve`) approves in request 13b; the folder stores
`part17ApprovalId` and `part17ApprovalPayloadHash` between them. Verify/run actions:

```powershell
npm run postman:verify:part17
npm run test:postman:part17
npm run test:stripe
npm run test:part17
```

### Folder 19: Driver earnings and payouts

`npm run test:postman:part19` prepares everything and runs the folder. To run it by hand:

1. Start the server and worker on a throwaway database with the values listed in
   `scripts/helpers/part19-env.ts`. They turn on the Part 19 flags and the mock payout provider.
2. Set the `part19...Token` variables: a Driver with an available balance of at least 20.00, an
   Operator and two different administrators.
3. Run the requests in order. After an approval, wait for the maintenance job (60 seconds) before
   opening the payout again.

### Folder 20: Operator revenue and settlement

`npm run test:postman:part20` prepares everything and runs the folder. To run it by hand:

1. Start the server and worker on a throwaway database with the values listed in
   `scripts/helpers/part20-env.ts`. They turn on the Part 20 flags and the mock settlement provider.
2. Set the `part20...Token` variables (the owner of an Operator with an available payable of at least
   20.00, a Fleet Manager with `OPERATOR_FINANCE_VIEW`, `OPERATOR_SETTLEMENT_VIEW` and `EARNING_VIEW`,
   and two different administrators), `part20OperatorId`, and `part20NewOperatorId`: an Operator
   without an agreement.
3. Run the requests in order. After an approval, wait for the maintenance job (60 seconds). The
   automated runner makes the first transfer fail to show a retry; by hand it succeeds.

### Folder 21: Cancellation and refunds

`npm run test:postman:part21` prepares everything and runs the folder. To run it by hand:

1. Start the server and worker on a throwaway database with the values listed in
   `scripts/helpers/part21-env.ts`. They turn on fees, no-shows and disputes, and use the mock payment
   provider.
2. Set the `part21...Token` variables: two Customers, two Drivers, the owner and a Fleet Manager
   (`DRIVER_VIEW`) of one Operator, a Super Admin and two different administrators.
3. Prepare the five Rides described in
   [08 - Testing & Postman](../docs/backend/modules/Part-21/08-TESTING.md) and set their variables.
4. Run the requests in order.

### Automated runs

```powershell
npm run test:postman:all         # every folder
npm run test:postman:part19      # folder 19
npm run test:postman:part20      # folder 20
npm run test:postman:part21      # folder 21
npm run test:postman:part22      # folder 22
npm run test:postman:coverage    # folder 99
npm run postman:verify:coverage  # compares the collection with the backend routes
```

### How to run a folder

In Postman:

1. Select the collection **DeliGo Ride-Sharing API**.
2. Select the environment **DeliGo-TVDE-Local**.
3. Right-click a folder → **Run folder**.
4. Set:
   - Iterations: `1`
   - Delay: `0–50 ms` (optional)
   - Save responses: optional
5. Click **Run**.
6. Check the **Tests** tab and the run summary. Requests with expected `401/403/404/409/422` responses pass when their test script asserts that response.

### How to run the entire collection manually

1. Prepare a fresh seeded local/throwaway database.
2. Ensure `fullE2E=true`, `fullE2eIp=10.250.250.250`, `fullE2eSeq=0`.
3. Populate the Part 9, Part 10 and Part 13 fixture variables using Section 5 below.
4. Select the collection and click **Run**.
5. In a full run, `fullE2E=true` skips legacy Part 6/7/registration requests that are intentionally covered by dedicated suites. Skipped requests are not failures.
6. The reference automated full run (`npm run test:postman:all`) reports **688 requests / 1,624 assertions / 0 failures**.

### Important notes about Postman auth

- The collection has collection-level bearer auth using `{{accessToken}}`.
- Many requests override this with a request-level bearer token such as `{{customerToken}}`, `{{driverToken}}`, `{{ownerToken}}`, `{{adminToken}}`, etc.
- The login requests in **01 - Shared Authentication** set the role tokens automatically, except for Admin and Super Admin: see the next section.
- The collection-level test script also updates `accessToken` whenever a response contains tokens. If you run a single request out of order, open its **Authorization** tab and confirm it uses the intended token variable, or run the relevant login request first.
- Do not add a manual global `Authorization` header that conflicts with request-level bearer auth.

### Admin and Super Admin sign-in (MFA)

Administrators sign in in two steps, so a password alone returns **no tokens** and `adminToken` / `superAdminToken` stay empty until the second step.

1. Run `Login - SUPER_ADMIN`, `Login - ADMIN` or `Login - Admin (SUPER_ADMIN)` (or `Step 1` in `01 - Shared Authentication → Admin sign-in (MFA)`). The test saves `mfaChallengeToken` (the Admin already has an authenticator) or `mfaEnrollmentToken` (first sign-in), plus `mfaAccount`.
2. Already enrolled: run `Step 2 - Verify authenticator code`. First sign-in: run `Enrolment 1 - Start authenticator setup`, then `Enrolment 2 - Confirm authenticator`. Enrolment also returns 10 recovery codes **once** (saved as `mfaRecoveryCodes`).
3. Step 2 and Enrolment 2 save `accessToken`, `refreshToken`, and `adminToken` / `superAdminToken`.

The challenge token lasts 5 minutes and the enrolment token 10 minutes; both work once. Code attempts are limited to 5 per account per 15 minutes. Enrolment saves the secret as `mfaSecret_<email>`, and the code requests compute `mfaCode` from it, so no phone is needed. For an Admin enrolled elsewhere, type the code from the authenticator app into `mfaCode` before `Step 2`. Requests further down the collection that use `{{adminToken}}` or `{{superAdminToken}}` need this flow to have been completed first.

---

## 5. Special fixtures for Part 9, Part 10, Part 13 and Part 14

Some folders rely on account/override fixtures that are not part of the core seed. The environment file ships with empty placeholders for these variables. For a complete manual collection run, populate them as follows:

### Part 9 variables

- `part9OperatorId`
- `part9PrimaryDriverProfileId`
- `part9PrimaryDriverUserId`
- `part9ExpiredDocumentDriverProfileId`
- `part9EligibleDriverProfileId`
- `part9ForeignDriverProfileId`
- `part9BlockOverrideId` (empty initially; created by the Part 9 requests)
- `part9ExemptionOverrideId` (empty initially; created by the Part 9 requests)

### Part 10 variables

- `part10BlockedDriverProfileId`
- `part10BlockedDriverUserId`
- `part10BlockedDriverToken`

### Part 13 variables

- `part13CustomerToken`
- `part13OtherCustomerToken`
- `part13DriverToken`
- `part13SecondDriverToken`
- `part13SecondDriverProfileId` (the second Driver's **DriverProfile** ID, not User ID)
- `part13OperatorToken`
- `part13FleetManagerToken`
- `part13AdminToken`

The Part 13 folder requires dedicated tokens because earlier folders can revoke sessions or mutate seeded Driver data. Part 9 and Part 10 folders exercise special fixture states (an expired document, a foreign Operator, a blocked Driver).

### Option A — recommended: create isolated fixtures

The repository already has fixture helpers used by the automated runner. Save the following snippet as `postman/manual-fixture-setup.ts` (or any temporary `.ts` file inside the project), then run it while the backend is running and the database is migrated/seeded.

```ts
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

// An administrator's password login returns no tokens, only an MFA step. A fixture Admin has no
// authenticator yet, so enrol one (setup, then verify with a code computed from the secret).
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
```

Run it from the project root:

```powershell
npx ts-node --transpile-only postman/manual-fixture-setup.ts
```

If your API runs somewhere other than `http://localhost:5000/api/v1`, set `POSTMAN_BASE_URL` first:

```powershell
$env:POSTMAN_BASE_URL = "http://localhost:5000/api/v1"
npx ts-node --transpile-only postman/manual-fixture-setup.ts
```

The script prints JSON containing the Part 9, Part 10, Part 13 and Part 14 environment values. For Part 14 clear the dynamic `part14RideId`, `part14OfferId`, `part14SessionId`, `part14RejectRideId`, `part14RejectOfferId`, `part14StopRideId`, `part14StopSessionId` and `part14RetriedSessionId` values before a run; requests populate them. Copy each value into **Environments → DeliGo-TVDE-Local** in Postman. Leave the two Part 9 override IDs (`part9BlockOverrideId`, `part9ExemptionOverrideId`) empty; the Part 9 requests create them during the run.

Notes:

- The helper creates fresh Operators, eligible and blocked Drivers, vehicles, a Fleet Manager, an Admin and Customers. It does not clean them up.
- Use a throwaway local database for this, or drop/recreate the database after testing.
- The script is intentionally local-only; never run it against production.

### Option B — use your own local fixtures

If you already have the required local fixtures:

- Use two eligible Drivers (each with an active Operator association and active approved Vehicle) for `part13DriverToken` and `part13SecondDriverToken`.
- Set `part13SecondDriverProfileId` to the second Driver's **DriverProfile** ID.
- Set `part13OperatorToken`, `part13FleetManagerToken`, `part13AdminToken` to valid local tokens.
- Set `part13CustomerToken` and `part13OtherCustomerToken` to two Customer tokens.
- Populate the Part 9/10 variables from equivalent local fixtures, or copy them from the helper output.

### Run Part 13

After the `part13*` variables are populated:

1. Right-click `13 - Part 13 Ride Management` → **Run folder**.
2. Keep requests in their existing order; the folder is designed as a complete lifecycle flow.
3. Expected automated result: **46 requests / 49 assertions / 0 failures**.

What the folder covers:

- Driver goes online / location update / customer creates a ride with idempotency
- Second Driver takeover rejection (`409 RIDE_ALREADY_ASSIGNED`)
- Arrival radius rejection (`400 RIDE_DRIVER_NOT_AT_PICKUP`)
- Untrusted completion telemetry rejection (`400 RIDE_FINAL_TELEMETRY_INVALID`)
- Duplicate start (`409 RIDE_ALREADY_STARTED`) and idempotent duplicate completion
- Admin search, history, metrics and reassignment
- Customer cancellation, privacy projection (`cancelledById` / `cancellationNote` hidden) and IDOR check
- Exceptional `IN_PROGRESS` Admin cancellation
- Driver cancellation flow

### Run Part 14

Part 14 uses a separate fixture set/tokens so earlier Part 13 flows cannot affect it.

- Automated runner (creates isolated fixtures, tokens, runs Newman, cleans up):
  ```powershell
  npm run postman:verify:part14
  npm run test:postman:part14
  ```
- Manual run: populate `part14*` variables from `postman/manual-fixture-setup.ts` or use two eligible
  Drivers (`part14DriverToken`, `part14SecondDriverToken`, `part14DriverProfileId`,
  `part14SecondDriverProfileId`), an Admin (`part14AdminToken`), a Customer
  (`part14CustomerToken`) and `part14UnknownOfferId` (any valid unused UUID). Ensure the second
  Driver is offline initially; requests 00-03 set presence/location.
- Right-click **14 - Part 14 Ride Matching & Dispatch** -> **Run folder**. Keep order.
- Expected automated result: **34 requests / 93 assertions / 0 failures**.

What Part 14 covers:

- Driver availability/status, GEO location, own active offers listing and minimal PII
- Own-offer isolation (`403 OFFER_NOT_OWNED`), accept, duplicate accept idempotency
- Compatibility takeover rejection (`409 RIDE_ALREADY_ASSIGNED`)
- Reject with reason, duplicate reject idempotency, rejected-offer accept rejection
- Admin sessions list/details, ride attempts, RBAC denial for Driver
- Admin stop-dispatch-only (Ride stays `SEARCHING`), active-SEARCHING retry, active-session retry
  conflict, terminal retry rejection (`409 DISPATCH_NOT_RETRYABLE`)
- Unknown offer `404 OFFER_NOT_FOUND`

---

## 6. Testing the skipped legacy flows manually

When `fullE2E=true`, some legacy Part 6/7/registration requests are skipped because they are covered by dedicated automated suites and because their manual order spans multiple folders. Skipped requests are normal in a full run.

If you want to exercise them manually:

1. Set `fullE2E=false` or delete the variable.
2. Use the relevant login requests from **01 - Shared Authentication** first.
3. Follow the operation order described by the request names, for example:

**Driver–Operator Association**

1. Run the Operator login (`04 - TVDE Operator Panel` or `01 - Shared Authentication`).
2. Operator invites Driver A: `04 - TVDE Operator Panel → Driver-Operator Association → Invite Driver A (signed contract)`.
3. Driver A logs in and accepts: `03 - Driver Panel → Driver-Operator Association → Driver A - accept invitation`.
4. Operator confirms: `04 - TVDE Operator Panel → Owner - confirm association A`.

**Vehicle lifecycle**

1. `04 - TVDE Operator Panel → Vehicles and Documents` — create vehicle, upload documents, submit for review.
2. `06 - Admin Panel → Vehicle review` — start review, verify documents, approve/reject.

**Driver registration review**

1. `01 - Shared Authentication` — start Driver sign-up (unique email is generated from `runId`).
2. `03 - Driver Panel → Driver Registration (self-registration)` — save and submit the registration.
3. `06 - Admin Panel → Driver Registration review / Driver Documents review / KYC and onboarding review`.

You can also run these deterministic automated checks instead:

```powershell
npm run test:postman:association
npm run test:postman:vehicle
npm run test:postman:part8
npm run test:postman:part9
npm run test:postman:part10
npm run test:postman:part13
npm run test:postman:part14
```

Always use a locally seeded throwaway database; these flows mutate seeded state.

---

## 7. Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `ECONNREFUSED` or connection error | Backend is not running, or `baseUrl`/`serverUrl` uses the wrong port. Start `npm run dev` and check `GET /health`. |
| `401 UNAUTHORIZED` on a normal request | The relevant login request has not been run, or `accessToken` was overwritten by another role login. Check the request's Authorization tab and run the matching login in `01 - Shared Authentication`. |
| `403 FORBIDDEN` / role error | Wrong token variable. For example, an Admin request needs `adminToken`; an Operator request needs `ownerToken`; a Customer request needs `customerToken`. |
| `409` during sign-up | Old generated e-mail is still in the environment. Clear/re-import the environment so `runId` and generated e-mails are fresh, or reset the database. |
| `429 Too Many Requests` | Local rate limiter. For full runs ensure `fullE2E=true`, `fullE2eIp` set and `fullE2eSeq=0`. Restart local Redis or clear only local rate-limit keys (`rl:*`, `otp:*`) if needed. Never clear a shared/production Redis. |
| `422 VALIDATION_ERROR` | Inspect the response `errorSources`; many tests intentionally expect `422`. If a request that should succeed fails, check the body values or environment ID variables. |
| Part 13 requests fail with missing tokens or ride IDs | Populate the `part13*` environment variables using Section 5, then run the entire Part 13 folder from the top. |
| Part 13 fails because there are no offers / wrong Driver | Run Part 13 on a freshly seeded database with isolated fixtures. The first request takes the Driver online and sets their location; keep the folder order unchanged. |
| Part 14 fails with `OFFER_NOT_FOUND` / no offer on request 05 | Ensure `part14DriverToken`/`part14SecondDriverToken` belong to Part 14 isolated fixtures, the first Driver is eligible, and requests 00-02 (availability + fresh location) ran first. Use `npm run test:postman:part14` for a clean fixture run. |
| Part 17 request 01 pre-request says `stripeSecretKey must be set in the Postman environment for Stripe mode` | Select the `DeliGo-TVDE-Local` environment and set `stripeSecretKey` (Current Value) to the test secret from local `.env`, or set `part17Provider=MOCK` for the offline mock flow. Ensure `DeliGo-TVDE-Local` is the active environment. |
| Part 17 Stripe request 01/02/09 fails or webhook signature is rejected | Ensure backend `.env` and Postman use the same Stripe test account and the same `STRIPE_WEBHOOK_SECRET`/`stripeWebhookSecret`; use `stripe listen --api-key <sk_test_...>` (or the matching CLI profile) and check `stripe listen --print-secret --api-key <sk_test_...>` matches. Never use live keys in Postman. |
| A test shows a red status code but passes | Some tests intentionally assert `401`, `403`, `404`, `409`, or `422`. Check the **Tests** tab rather than only the HTTP status color. |
| Seed data looks mutated after a run | Expected. Tests create rides, associations, vehicles, sessions and audit rows. Drop/recreate the throwaway DB, migrate and run `npm run seed:dev` again. |
| `P2002` / unique constraint in logs | Often an intentional test of database constraints. If it affects a request expected to succeed, reset the database/environment to remove leftover state. |
| Part 13 logs show `RIDE_EVENT_TRANSPORT_NOT_CONFIGURED` | Expected in this local setup when no external outbox transport is registered; events remain pending rather than being marked published. This is covered by the Part 13 tests. |

---

## 8. Quick manual checklist

- [ ] Local PostgreSQL and Redis are running.
- [ ] Local `.env` points to the local/throwaway database and Redis.
- [ ] `npx prisma migrate deploy` and `npm run seed:dev` completed.
- [ ] `npm run dev` is running and `GET /health` succeeds.
- [ ] Collection and `DeliGo-TVDE-Local` environment imported and selected.
- [ ] `baseUrl` and `serverUrl` match the local server port.
- [ ] `fullE2E=true`, `fullE2eIp` set, `fullE2eSeq=0` for a full run.
- [ ] Part 9, Part 10, Part 13 and Part 14 fixture variables populated via Section 5.
- [ ] For Part 17: `part17Provider` is `STRIPE` with test keys in Postman Current Values and local `.env` (or `MOCK` with backend `PAYMENT_DEFAULT_PROVIDER=MOCK`), and a fresh Ride/token pair is set.
- [ ] Fresh environment/reset `runId` for a new full pass.
- [ ] Run folders in the order in Section 4 (or run the full collection with **Run**).
- [ ] Review the **Tests** tab / run summary for failures.
- [ ] Drop/recreate the throwaway database before the next full run.

For exact automated verification results, see [docs/backend/modules/Part-13/07-TESTING.md](../docs/backend/modules/Part-13/07-TESTING.md) and [docs/backend/postman/README.md](../docs/backend/postman/README.md).
