# Part 9 — Configuration & Seed

## 1. Permissions

Part 9 deliberately adds **no new Fleet Manager permission**. Read access reuses `DRIVER_VIEW`,
which already exists in `FleetManagerPermission` and is already granted to the seeded Fleet Manager.

| Role | Access |
|---|---|
| `ADMIN` / `SUPER_ADMIN` | Full management: list, detail, history, audit, recheck, create/revoke overrides |
| `TVDE_OPERATOR` | Own fleet: list, detail, history, audit, recheck |
| `FLEET_MANAGER` | Own fleet with `DRIVER_VIEW`: the same read/recheck access |
| `DRIVER` | Own eligibility history only |
| `CUSTOMER` | No access |

Overrides are Admin-only. An Operator or Fleet Manager can read and request a recheck but cannot
grant an exemption or block.

## 2. Seed changes

`prisma/seed.dev.ts` needs no Part 9 change:

- the seeded Operator owner implicitly has `DRIVER_VIEW`;
- the full dev Fleet Manager already has `DRIVER_VIEW`;
- the read-only Fleet Manager also has `DRIVER_VIEW`;
- the seeded ready Driver remains the local Driver account used by the Postman history request.

No new local account is required.

## 3. Test fixtures

The dedicated Part 9 runner creates its own fixtures instead of mutating seeded data:

- an associated Driver with approved documents (used for BLOCK/revoke);
- an associated Driver with expired documents (used for EXEMPTION);
- an eligible Driver with a live Vehicle assignment;
- a foreign Operator and Driver (used for the 404 scope check).

Fixtures are removed after the run. The seeded ready Driver is never edited.

## 4. Runtime prerequisites

- Local PostgreSQL migrated with all Part 9 migrations.
- Local Redis for the normal server, or the test-only Redis stand-in used by the Postman runner.
- A fresh `npm run seed:dev` for the Postman runner.
- No Part 9 environment toggle.

## 5. Useful commands

```powershell
npx prisma migrate deploy
npx prisma generate
npm run seed:dev

npm run test:driver-eligibility-management
npm run test:postman:part9
```

## 6. Environment variables added to Postman

`part9OperatorId`, `part9PrimaryDriverProfileId`, `part9PrimaryDriverUserId`,
`part9ExpiredDocumentDriverProfileId`, `part9EligibleDriverProfileId`,
`part9ForeignDriverProfileId`, `part9DriverProfileId`, `part9BlockOverrideId`,
`part9ExemptionOverrideId`, `part9BlockReason`, `part9ExemptionReason`, `part9RecheckNote`,
`part9RevokeReason`.

The runner fills the ids; the reason strings and empty override ids are committed defaults.
