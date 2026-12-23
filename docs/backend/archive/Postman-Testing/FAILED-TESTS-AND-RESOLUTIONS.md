# Failed Tests and Resolutions

Every failure below was investigated; none was left as an unexplained failure. The final runs are
green (see `TEST-EXECUTION-SUMMARY.md`).

## 1. `test:operator-licence-expiry` — 3 failures

**Symptom:** `the response still shows the old date` (`2099-01-01` instead of the expected
`2031-06-30`) after `PATCH /operator/onboarding/business` carried `licenceExpiresAt`.

**Cause:** semantic overlap. Dev's KYC work requires onboarding **not** to accept IMT licence
dates (an Admin owns the KYC route); my Part 6 work had added them to the business-details
validation and service.

**Resolution:** removed `licenceIssuedAt` / `licenceExpiresAt` from
`businessDetailsSchema` and from the update in `operator.service.ts`; the dedicated
`PATCH /operator/licence` endpoint is kept. Re-ran: **18 / 18 passed**.
Documentation was updated in `docs/backend/modules/Part-6/03`, `04`, `06`, `10` and the Operator onboarding
guide.

## 2. `test:driver-document-activation` — 3 failures (`eligible` was false)

**Symptom:** “all verified, then accepted”, “replacement stays current” and “expired licence
eligible again” reported `false !== true`.

**Cause:** dev's fixture created an APPROVED Operator without `imtLicenceNumber` or
`licenceExpiresAt`. Part 6 correctly requires a licensed Operator before eligibility can pass.

**Resolution:** added the licence number and future expiry to the fixture in
`scripts/test-driver-document-activation.ts` (the fixture now matches the merged eligibility
rules). Re-ran: **14 / 14 passed**.

## 3. `test:safety` — 3 failures in the script classifier

**Symptom:** `run-part6-postman.ts` was not classified, touched the DB, and
`test:integration` reached `test-driver-association`.

**Cause:** dev's static classifier did not know the new Part 6/7 suites and Postman runners.

**Resolution:** added a documented `LOCAL_DB_SUITES` category in `scripts/test-safety.ts`
(`test-driver-association`, `test-vehicle-management`, `run-part6-postman`,
`run-part7-postman`), and classified the two verifier scripts as tooling. These suites deliberately
run against the seeded development database or an in-process API and clean up after themselves;
the Postman runners refuse a non-local database. Re-ran: **all checks passed**.

## 4. `test:admin` — `Cannot read properties of undefined (reading 'tokens')`

**Symptom:** the test signed a customer in through `/login` with a password and read
`data.tokens.accessToken`.

**Cause:** obsolete auth flow. Customers no longer have a password; `/auth/login` also requires
`X-Auth-Portal`.

**Resolution:** updated `scripts/test-admin-auth.ts` to obtain the customer token through
`POST /auth/customer/request-otp` + `POST /auth/verify-otp` (fixed local code `123456`, address on
`@deligo.test`). Re-ran: **all admin auth tests passed**.

## 5. Root Newman collection — Create vehicle `403` and a cascade of 60+ failures

**Symptom:** all Part 7 requests used the wrong identity and returned `403`; subsequent requests
used empty ids and returned `404`.

**Cause:** the root collection has collection-level bearer auth `{{accessToken}}`, which was set by
the last role login (DRIVER). Part 7 requests also sent an explicit
`Authorization: Bearer {{ownerToken}}` header; both headers were sent, and the server used the
wrong one.

**Resolution:** when building the integrated collection, each Part 7 explicit Authorization header
was converted to **request-level bearer auth** (`{{ownerToken}}`, `{{fmToken}}`,
`{{fmLimitedToken}}`, `{{adminToken}}`, `{{driverToken}}`). The collection-level token is no longer
sent for those requests. Re-ran: **42 requests / 96 assertions, 0 failed**.

## 6. Driver registration Newman subset — `422`, then `409`

**Symptom 1:** `Save my registration` returned `422` because `profilePicture` was an empty
`{{uploadedFileUrl}}` (validation requires a storage `avatars/` URL).
**Fix 1:** set `uploadedFileUrl` to a valid public-bucket avatar URL in the temporary Newman
environment.

**Symptom 2:** after that, Save returned `409 IDENTITY_LOCKED_AFTER_KYC_APPROVAL` because
`driver.ready` already has an approved KYC.
**Fix 2:** the registration subset uses **`driver.pending@deligo.test`**, whose identity is not
locked. Re-ran: **3 requests / 11 assertions, 0 failed**. The pending Driver's name/registration
was reset afterwards.

## 7. `test:driver-eligibility` — `Cannot read properties of undefined (reading 'grandTotal')`

**Symptom:** fare estimation returned no pricing rule in the throwaway database.

**Cause:** environment setup, not code: the throwaway database had migrations but no seed data.

**Resolution:** ran `npm run seed:dev` against the throwaway database, then re-ran:
**55 / 55 passed**.

## 8. Full end-to-end regression (2026-12-08)

These were found while running the complete Postman regression. None was a backend defect; all
were fixed in the test assets.

| Symptom | Cause | Resolution |
|---|---|---|
| Part 6 folder displayed as `DriverΓÇôOperator`; request bodies showed `Jo�o` / `3�º` | The root collection was rebuilt through PowerShell native output, which decoded UTF-8 as the OEM code page | Rebuilt from the raw Git blobs with Node (`git show` buffers); checked the file has **0** replacement/garble characters |
| Smoke run: `List associations` under Admin returned `403` | The helper selected the operator `List associations` request with the same name instead of the Admin oversight request | Selected by subfolder path (`Admin oversight / List associations`) |
| Smoke run: “Pagination meta exists” failed for `List my Operator vehicles` | The smoke environment still had `vehiclePlate=P7-MANUAL-0001`, so the search matched no vehicle | Set the smoke-only `vehiclePlate` to the seeded `AA-12-BB` |
| Smoke run: customer `request-otp` returned `429` | The local OTP cooldown/hourly counters from the previous smoke run were still in Redis | Cleared local `otp:*` and `rl:*` keys; this is expected limiter behaviour, not a code bug |

Re-ran the smoke: **59 requests / 241 assertions / 0 failed**. Re-ran the root integrated workflow:
**42 / 96 / 0**. Re-ran Part 6: **71 / 236 / 0**. Part 7: **40 / 85 / 0**. Registration subset:
**3 / 11 / 0**.

## 9. Expected / non-failures

| Output | Why it is not a failure |
|---|---|
| `❌ Private storage upload failed: Error` in `test:driver-document-upload` | The suite uses an in-memory fake S3; it asserts the failure path. Suite exits 0 (14/14). |
| `❌ Signing a private download link failed: TypeError` in `test:driver-document-download` | Same fake-storage arrangement; suite exits 0 (14/14). |
| `❌ Private storage delete failed` in cleanup | The test asserts a failed delete is counted and the object is kept. Suite exits 0 (6/6). |
| `Unique constraint failed` in `test:driver-eligibility` | The test explicitly proves the DB refuses a second active ride per driver/customer. |
| `[MapService] OSRM failed` | Routing providers are disabled in tests; Haversine fallback is expected. |
| `Firebase service account file not found` | Tests use the local-only guard and deliberately no Firebase credentials. |
