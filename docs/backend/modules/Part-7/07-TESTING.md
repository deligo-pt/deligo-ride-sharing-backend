# Part 7 — Testing

**Status:** Phase 5

Part 7 is covered by two integration suites, the existing Driver eligibility and Part 6 suites, and
the `Part 7 - ...` folders of the unified Postman collection.

---

## 1. Test suites

| Suite | Command | Coverage |
|---|---|---|
| Vehicle management integration | `npm run test:vehicle-management` | CRUD, permissions, document versions, review, approval, lifecycle, expiry, history, notifications |
| Vehicle dispatch eligibility | `npm run test:vehicle-eligibility` | dispatch/search/accept behaviour for each vehicle/document status |
| Driver eligibility regression | `npm run test:driver-eligibility` | full central eligibility engine |
| Eligibility config regression | `npm run test:eligibility-config` | dispatch policy flags and environment guards |
| Part 6 association regression | `npm run test:association` | Driver–Operator associations, permissions, contracts, termination |
| Part 7 Postman/Newman | `npm run test:postman:vehicle` | executable 40-request API workflow |

---

## 2. Vehicle management suite

`scripts/test-vehicle-management.ts` exercises the real Express app and database.

It creates:

- two approved temporary Operators;
- one full-permission Fleet Manager;
- one `VEHICLE_VIEW`-only Fleet Manager;
- one Admin;
- one Driver with an ACTIVE association;
- a temporary vehicle and all related documents.

It verifies:

1. Operator creates a `DRAFT` vehicle with Part 7 aliases.
2. Fleet Manager permissions and cross-Operator isolation.
3. Duplicate plate refusal.
4. Submission without documents is refused.
5. `OTHER` document requires a label.
6. Submission after mandatory documents.
7. Operator cannot approve.
8. Approval is blocked until every mandatory document is verified.
9. Document review, mandatory rejection reason and version replacement.
10. Admin verifies documents and approves.
11. Driver `GET /vehicles/me` is read-only.
12. Fleet Manager suspends; Admin reinstates, deactivates and reactivates.
13. Vehicle rejection requires a reason; resubmission reaches approval.
14. Expiry sweep expires vehicle/documents and Driver eligibility.
15. Admin list returns a `data` array and pagination `meta`.
16. Renewal and reapproval restore compliance.
17. Notifications and append-only history are written.

Latest result:

```text
17 vehicle management integration checks passed.
```

### Safety guards

- Refuses `NODE_ENV=production`.
- Refuses a non-local database unless `ALLOW_HOSTED_DB_TEST=true`.
- Uses prefixed temporary e-mails and plates.
- Removes all created records in a `finally` block.
- Uses the test-only in-memory Redis stand-in.

---

## 3. Vehicle dispatch eligibility suite

`scripts/test-vehicle-eligibility.ts` was updated for Part 7. It no longer calls the removed Driver
vehicle mutation routes.

It verifies:

- no assignment is ineligible;
- `PENDING_REVIEW`, `SUSPENDED`, `DEACTIVATED` and `EXPIRED` are ineligible;
- an approved vehicle with verified documents is dispatchable;
- rejected, submitted and expired current documents block dispatch;
- Driver vehicle mutation routes return `404`;
- assignment history is preserved across vehicle replacement.

Latest result:

```text
9 vehicle eligibility tests passed (strict mode)
```

Requirements:

- local database and Redis;
- `npm run seed:dev` for pricing and ride-rule data;
- `npm run test:vehicle-eligibility`.

---

## 4. Part 6 regression

```powershell
npm run test:association
```

Latest result:

```text
47 checks passed, 0 failed
```

The seeded ready Driver remains eligible, confirming the Part 7 migration and eligibility changes do
not break Part 6.

---

## 5. Postman

```powershell
npm run postman:verify:part7
npm run test:postman:vehicle
```

Latest result:

```text
Part 7 Postman verification passed: 40 requests across 5 folders.
requests    40   failed 0
assertions  85   failed 0
Part 7 Postman collection passed.
```

See [09 — Postman Collection](./09-POSTMAN.md).

---

## 6. Static validation

```powershell
npx prisma validate
npx prisma migrate status
npm run type-check
npm run build
npm run lint -- --quiet
npm run test:vehicle-management
npm run test:vehicle-eligibility
npm run test:driver-eligibility
npm run test:association
npm run postman:verify:part7
npm run test:postman:vehicle
```

`npx tsc -p tsconfig.scripts.json --noEmit` also passes; the previously stale
`scripts/test-driver-auth.ts` was updated to the current signup/session types.
