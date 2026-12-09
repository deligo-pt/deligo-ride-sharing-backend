# Part 9 — Postman

Part 9 requests are integrated into the existing panel-based unified collection:

- `postman/DeliGo Ride-Sharing API.postman_collection.json`
- `postman/DeliGo-TVDE-Local.postman_environment.json`

The collection name remains **DeliGo Ride-Sharing API**.

## 1. Folders

| Panel | Part 9 folder | Purpose |
|---|---|---|
| `03 - Driver Panel` | `Part 9 - Driver Eligibility History` | Driver reads only their own history |
| `04 - TVDE Operator Panel` | `Part 9 - Operator Driver Eligibility` | Fleet list/detail/history/audit/recheck, scope 404, `DRIVER_VIEW`, Admin-only override refusal |
| `06 - Admin Panel` | `Part 9 - Admin Driver Eligibility Management` | Global list/filter/detail/history/audit/recheck, BLOCK, EXEMPTION, duplicate conflict, revoke, allow-list refusal, expired override |

No existing Part 6/7/8 request was replaced. The Part 9 folders are new.

## 2. Operator folder coverage

- list fleet eligibility;
- get one Driver with verdict/overrides/history/audit;
- read history and audit;
- recheck;
- another Operator’s Driver answers `404`;
- Fleet Manager with `DRIVER_VIEW` can read;
- Operator cannot create an override (`403`).

## 3. Admin folder coverage

- global list and `eligible=false` filter;
- detail, history and audit;
- manual recheck;
- create `BLOCK` and verify `DRIVER_MANUALLY_BLOCKED`;
- duplicate active `BLOCK` (`409 ELIGIBILITY_OVERRIDE_CONFLICT`);
- revoke `BLOCK`;
- create `EXEMPTION` for `DRIVER_DOCUMENT_EXPIRED` and verify suppression;
- revoke `EXEMPTION`;
- non-exemptible `KYC_NOT_APPROVED` is refused (`422`);
- an already-expired override is accepted, marked `EXPIRED` and has no effect.

## 4. Environment variables

Part 9 adds:

`part9OperatorId`, `part9PrimaryDriverProfileId`, `part9PrimaryDriverUserId`,
`part9ExpiredDocumentDriverProfileId`, `part9EligibleDriverProfileId`,
`part9ForeignDriverProfileId`, `part9DriverProfileId`, `part9BlockOverrideId`,
`part9ExemptionOverrideId`, `part9BlockReason`, `part9ExemptionReason`, `part9RecheckNote`,
`part9RevokeReason`.

The runner fills ids and clears override ids. The committed environment keeps only safe defaults.

## 5. Fixtures

`scripts/helpers/part9-fixtures.ts` creates:

- primary associated Driver (BLOCK/revoke);
- expired-document associated Driver (EXEMPTION);
- eligible Driver with a live Vehicle assignment;
- foreign Operator and Driver (404).

It removes every created row and never edits the seeded ready Driver or its assignment.

## 6. Hygiene rules

- No request or script contains a hardcoded email.
- Tokens and ids come from `{{...}}` placeholders.
- The Admin and Operator tokens are separate.
- The runner creates its own temporary environment and removes it.
- The full runner creates the same Part 9 fixtures before running the whole collection.

## 7. Commands

```powershell
# Part 9 folders only, with fixtures and cleanup
npm run test:postman:part9

# Entire unified collection (includes Part 9 fixtures)
npm run test:postman:full
```

Both runners require a local database and local Redis/stand-in. `test:postman:full` also needs the
local OTP fallback (development) and uses a unique forwarded IP per request.
