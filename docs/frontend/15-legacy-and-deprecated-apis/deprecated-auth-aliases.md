# Deprecated Auth Aliases

The old "fleet manager" signup was renamed to Operator onboarding. These routes still work.

## 1. Routes

| Deprecated | Replacement | Behaviour |
|---|---|---|
| `POST /api/v1/auth/fleet-manager/signup` | `POST /api/v1/auth/operator/signup` | Creates a `TVDE_OPERATOR`, not a `FLEET_MANAGER` |
| `POST /api/v1/auth/fleet-manager/resend-otp` | `POST /api/v1/auth/operator/resend-otp` | Same session can be continued on either |
| `POST /api/v1/auth/fleet-manager/verify-otp` | `POST /api/v1/auth/operator/verify-otp` | `data.user.role` is `TVDE_OPERATOR` |
| `POST /api/v1/auth/fleet-manager/login` | `POST /api/v1/auth/operator/login` for Operators | Still the correct login for appointed Fleet Managers |
| `POST /api/v1/auth/fleet-manager/forget-password` | `POST /api/v1/auth/operator/forget-password` for Operators | Scope is `FLEET_MANAGER` on the legacy route |
| `POST /api/v1/auth/fleet-manager/reset-password` | `POST /api/v1/auth/operator/reset-password` for Operators | Finish in the same family |

## 2. Headers

Aliased auth routes answer with:

```http
Deprecation: true
Link: </api/v1/auth/operator/signup>; rel="successor-version"
```

`fleet-manager/login` adds the deprecation headers only when the signed-in role is
`TVDE_OPERATOR`; a Fleet Manager login is not deprecated.

## 3. Field/response differences

The signup routes are identical. The old `fleet-manager` naming does not change the created role:
it creates an Operator (`TVDE_OPERATOR`) and its `TvdeOperator` profile.

## 4. Fleet Manager login

There is no self-service Fleet Manager sign-up. An appointed Fleet Manager uses
`POST /api/v1/auth/fleet-manager/login`:

```json
{
  "email": "fleet.manager@deligo.test",
  "password": "Fleet@123",
  "rememberMe": true
}
```

It requires an `ACTIVE` Operator membership, otherwise `403`.

## 5. UI recommendation

- New Operator screens use `/auth/operator/*`.
- New Fleet Manager login can use `/auth/fleet-manager/login` or `/auth/login` with
  `X-Auth-Portal: operator`.
- Do not build a "Fleet Manager sign-up" screen: the old route creates an Operator.
