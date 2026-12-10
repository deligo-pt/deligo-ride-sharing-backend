# Part 8 — Configuration & Seed

## 1. Fleet Manager permissions

The Operator owner implicitly holds every permission. A Fleet Manager receives only the
permissions stored in `operator_members.permissions`.

Part 8 adds:

| Permission | Allows |
|---|---|
| `ASSIGNMENT_VIEW` | List/get assignments, eligible Drivers, eligible Vehicles, history |
| `ASSIGNMENT_CREATE` | `POST /operator/assignments` |
| `ASSIGNMENT_UPDATE` | `POST /operator/assignments/:id/change` |
| `ASSIGNMENT_SUSPEND` | `PATCH /operator/assignments/:id/suspend` |
| `ASSIGNMENT_REACTIVATE` | `PATCH /operator/assignments/:id/reactivate` |
| `ASSIGNMENT_TERMINATE` | `PATCH /operator/assignments/:id/terminate` |

`ALL_FLEET_MANAGER_PERMISSIONS` in
`src/modules/association/association.constant.ts` now includes these values, so the owner
permission-management endpoint accepts and validates them.

## 2. Seed changes

`prisma/seed.dev.ts` now:

- grants the full dev Fleet Manager all six assignment permissions;
- keeps the read-only Fleet Manager without any assignment permission;
- gives the ready Driver an IMT/CMTVDE registration number;
- gives the free Driver an IMT/CMTVDE registration number;
- creates the ready Driver’s seeded assignment with `tvdeOperatorId` so Operator-scoped
  assignment APIs can see and manage it.

Run:

```powershell
npm run seed:dev
```

The seed is non-destructive and re-running it updates the permission set and IMT registration for
existing local accounts.

## 3. Local accounts used by the module

| Account | Purpose |
|---|---|
| `{{ownerEmail}}` | Approved TVDE Operator owner; implicit all permissions |
| `{{fmEmail}}` | Fleet Manager with all Part 8 permissions |
| `{{fmLimitedEmail}}` | Read-only Fleet Manager; expected `403` on assignment writes and reads |
| `{{adminEmail}}` | Admin/Super Admin read-only oversight |
| `{{driverEmail}}` | Approved ready Driver with association, vehicle and active assignment |
| `{{driverFreeEmail}}` | Approved free Driver used by the manual Part 8 setup for reassignment |

All emails are referenced through Postman environment variables; no request or script contains a
hardcoded email address.

## 4. Runtime prerequisites

- Local PostgreSQL migrated with all Part 8 migrations.
- Local Redis (OTP, sessions and rate limiting).
- Local RustFS if running the full upload portions of the collection.
- A fresh `npm run seed:dev`.

No Part 8-specific environment toggle is required. Assignment behaviour is controlled by the
Driver/Operator/Vehicle data itself.
