# Part 6 — Configuration & Development Seed

This page documents the flags that control optional association rules and the development accounts
created by `prisma/seed.dev.ts`. It is intended for backend developers, frontend developers testing
the panels, and QA.

---

## 1. Environment flags

All three flags are optional. When unset, the defaults below apply. They are validated at boot by
`src/config/env.ts` and exposed to the application as `config.association`.

| Variable | Default | Effect |
|---|---|---|
| `ALLOW_DRIVER_INITIATED_ASSOCIATION` | `false` | When `true`, a Driver may submit an association request to an approved Operator. When `false`, `POST /drivers/me/associations` answers `403` with `DRIVER_INITIATION_DISABLED`. Operator invitations are always allowed. |
| `ASSOCIATION_TERMINATION_REQUIRES_CONFIRMATION` | `true` | When `true`, a termination request must be confirmed by the other party (or force-terminated by an admin). When `false`, the requesting party can terminate immediately. |
| `ASSOCIATION_REQUIRE_CONTRACT_ON_ACTIVATION` | `true` | When `true`, a NEW association needs contract type, reference, start date, document URL and `contractStatus = SIGNED` before it can become `ACTIVE`. Existing `ACTIVE` associations are never re-validated. |

```dotenv
# .env
ALLOW_DRIVER_INITIATED_ASSOCIATION=false
ASSOCIATION_TERMINATION_REQUIRES_CONFIRMATION=true
ASSOCIATION_REQUIRE_CONTRACT_ON_ACTIVATION=true
```

### Reading the values in code

```ts
import { config } from '../../config';

config.association.allowDriverInitiated;          // boolean
config.association.requireTerminationConfirmation; // boolean
config.association.requireContractOnActivation;    // boolean
```

### Recommended environments

| Environment | Driver-initiated | Termination confirmation | Contract on activation |
|---|---|---|---|
| Production | `false` until business/legal sign-off | `true` | `true` |
| Staging | same as production | `true` | `true` |
| Local development | `true` when testing that flow | `true` | `true` |

---

## 2. Development seed accounts

`npm run seed:dev` is non-destructive: it creates missing rows and keeps existing ones. It refuses
to run against a non-local database unless `ALLOW_HOSTED_DB_SEED=true` is set.

```powershell
# Local database
npm run seed:dev

# Hosted development database (creates accounts whose passwords are public in the repo)
$env:ALLOW_HOSTED_DB_SEED='true'; npm run seed:dev
```

### Accounts relevant to Part 6

| Email | Password | Role | Purpose |
|---|---|---|---|
| `operator.approved@deligo.test` | `Operator@123` | `TVDE_OPERATOR` | Approved Operator that owns the dev fleet. |
| `fleet.manager@deligo.test` | `Fleet@123` | `FLEET_MANAGER` | Active member of the approved Operator, with all association permissions. |
| `fleet.pending@deligo.test` | `Fleet@123` | `TVDE_OPERATOR` | Operator still under review; cannot invite or activate associations. |
| `driver.ready@deligo.test` | `Driver@123` | `DRIVER` | KYC-approved, vehicle-approved, already `ACTIVE` with the dev Operator. |
| `driver.pending@deligo.test` | `Driver@123` | `DRIVER` | KYC under review; useful for invitation tests that should not activate. |

Fleet Managers sign in through the **operator portal** (`X-Auth-Portal: operator`), the same portal
as the Operator owner. The refresh cookie is `rt_operator`.

### Seeded membership

The seed creates one `OperatorMember`:

```text
user:        fleet.manager@deligo.test
operator:    Deligo Dev Operator (operator.approved@deligo.test)
status:      ACTIVE
invitedBy:   the Operator owner
permissions: DRIVER_VIEW
             DRIVER_INVITE
             ASSOCIATION_REVIEW
             ASSOCIATION_SUSPEND
             ASSOCIATION_REINSTATE
             ASSOCIATION_TERMINATE
             ASSOCIATION_TERMINATION_CONFIRM
```

Re-running the seed keeps the membership `ACTIVE`. It only fills `permissions` when the array is
empty, so a permission set changed by the owner is not silently overwritten.

> The seed grants every permission **for local testing only**. In real deployments the Operator
> owner grants only the permissions a Fleet Manager needs.

---

## 3. What the seed does not create

- It does not create pending or terminated associations. Use the API (Phase 3) to exercise the
  workflow.
- It does not create additional Fleet Manager accounts. Use the database or a future membership
  API if you need more.
- It does not change the existing `ACTIVE` association of `driver.ready@deligo.test`.

---

## 4. Verification checklist

```powershell
npm run type-check
$env:ALLOW_HOSTED_DB_SEED='true'; npm run seed:dev
```

Expected:

- `fleet.manager@deligo.test` is reported as kept on the second run (idempotent).
- The user exists with role `FLEET_MANAGER`, status `ACTIVE`.
- The membership is `ACTIVE`, points at the approved dev Operator, and has all seven permissions.
- `config.association` defaults to `{ allowDriverInitiated: false, requireTerminationConfirmation:
  true, requireContractOnActivation: true }` when the variables are unset.
