# Part 7 — Configuration and Seed

**Status:** Phase 4 (seed from Phase 2, expiry worker from Phase 4)

Part 7 does not add a new environment flag. Vehicle management uses the existing authentication,
upload, notification and database configuration. The development seed was extended so the Operator
and Fleet Manager accounts can exercise the new API immediately.

---

## 1. Upload configuration

Vehicle documents and photos use the existing upload flow:

| Purpose | Folder | Notes |
|---|---|---|
| Registration, insurance, inspection and TVDE documents | `vehicle-documents` | PDF/JPEG/PNG/WEBP, existing size limit |
| Vehicle photos | `vehicle-photos` | Maximum 5 saved photos per vehicle |

Upload first through `POST /api/v1/upload`, then send the returned URL to the vehicle endpoint.
Part 7 does not add another storage provider or folder.

---

## 2. Fleet Manager permissions

The development seed grants the full Fleet Manager set, now including:

- `VEHICLE_VIEW`
- `VEHICLE_CREATE`
- `VEHICLE_UPDATE`
- `VEHICLE_DOCUMENT_MANAGE`
- `VEHICLE_SUSPEND`
- `VEHICLE_DEACTIVATE`

Existing Part 6 permissions are unchanged.

For existing seed databases, the seed does not overwrite a deliberately customised permission set.
If the membership already exists, only the missing Part 7 vehicle permissions are appended. An
empty permission array still receives the full default set.

---

## 3. Dev accounts

| Role | E-mail | Password | Use |
|---|---|---|---|
| TVDE Operator owner | `operator.approved@deligo.test` | `Operator@123` | Owns the approved dev Operator and its vehicles |
| Fleet Manager | `fleet.manager@deligo.test` | `Fleet@123` | Full Operator permissions, including vehicles |
| Pending Operator | `fleet.pending@deligo.test` | `Fleet@123` | Non-approved Operator; vehicle management must be refused |
| Ready Driver | `driver.ready@deligo.test` | `Driver@123` | Read-only `GET /vehicles/me`; eligible vehicle assignment |
| Super Admin | `superadmin@deligo.test` | `SuperAdmin@123` | Vehicle review and global vehicle list |

Customers use OTP sign-in; there is no customer password login.

---

## 4. Seeded vehicle

The approved dev Operator owns the ready Driver's vehicle `AA-12-BB`.

Seeded details include:

- Toyota Corolla, 2022, Comfort, Sedan, 4 passengers
- VIN `WVWZZZ1JZXW000001`
- registration number, authority and date
- insurance provider, policy number and dates
- periodic inspection type and dates
- IMT/TVDE registration details
- registration, insurance, inspection and TVDE evidence documents with `VERIFIED` status
- `APPROVED` vehicle status and Part 7 lifecycle timestamps
- one `CREATED` history row when the vehicle has no history yet

The seed is non-destructive: it does not reset an existing vehicle, and it creates missing document
versions only.

---

## 5. Eligibility expectation

The ready Driver must remain eligible after the migration and seed. The seeded vehicle is owned by
the approved Operator and has an approved document set, so it satisfies both the legacy vehicle
columns and the new document model.

Part 7 does not require a new environment variable for vehicle eligibility. The existing
`REQUIRE_VEHICLE_DOCUMENTS_FOR_DISPATCH` and `REQUIRE_VEHICLE_DOCUMENT_EXPIRY_FOR_DISPATCH` flags
remain available for policy tuning.

---

## 6. Expiry sweep

Part 7 adds a repeatable BullMQ maintenance job:

| Setting | Value |
|---|---|
| Queue | `vehicle-expiry` |
| Job | `vehicle-expiry-sweep` |
| Schedule | `0 2 * * *` |
| Timezone | `Europe/Lisbon` |
| Concurrency | 1 |

The same worker is started by the embedded server worker and the standalone
`npm run dev:worker` process. The job is registered idempotently, so starting both processes does
not create two schedules.

On every vehicle list/detail read, the service also synchronises vehicles that have a lapsed current
document or an approved vehicle with a lapsed mandatory date. This means an expiry is reflected even
before the next daily sweep.

The sweep is safe to run repeatedly. It:

- marks lapsed current documents `EXPIRED`;
- writes `DOCUMENT_EXPIRED` history rows with actor role `SYSTEM`;
- changes an approved vehicle to `EXPIRED`;
- writes an `EXPIRED` vehicle history row with actor role `SYSTEM`;
- notifies the Operator owner and the currently assigned Driver.

No new environment variable is required.
