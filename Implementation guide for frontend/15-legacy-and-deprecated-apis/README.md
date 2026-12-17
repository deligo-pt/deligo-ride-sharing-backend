# 15 — Legacy and Deprecated APIs

These routes are not the recommended path for new screens. They exist for older clients and
migrations. Most still work; the old KYC submission is retired.

Shared rules are in [shared-auth-and-errors.md](../shared-auth-and-errors.md).

## 1. Guides

| Guide | Use |
|---|---|
| [Deprecated auth aliases](deprecated-auth-aliases.md) | Old `/auth/fleet-manager/*` routes |
| [Legacy fleet onboarding](legacy-fleet-onboarding.md) | `/fleet/onboarding/*` |
| [Legacy KYC documents](legacy-kyc-document-api.md) | Old URL-based KYC flow |

## 2. Deprecated routes

### Auth

| Deprecated | Replacement |
|---|---|
| `POST /api/v1/auth/fleet-manager/signup` | `/api/v1/auth/operator/signup` |
| `POST /api/v1/auth/fleet-manager/resend-otp` | `/api/v1/auth/operator/resend-otp` |
| `POST /api/v1/auth/fleet-manager/verify-otp` | `/api/v1/auth/operator/verify-otp` |
| `POST /api/v1/auth/fleet-manager/login` | Fleet Manager: still the correct route. Operator: `/auth/operator/login` |
| `POST /api/v1/auth/fleet-manager/forget-password` | Operator: `/auth/operator/forget-password` |
| `POST /api/v1/auth/fleet-manager/reset-password` | Operator: `/auth/operator/reset-password` |

### Operator onboarding

`/api/v1/fleet/onboarding/*` is a legacy alias of `/api/v1/operator/onboarding/*`. It uses old field
names and old response shapes.

### Legacy KYC

The old submission is retired (`410 ENDPOINT_RETIRED`). The old `/kyc/documents/*` reads and review
still work for existing records. Use `/driver-documents` for new screens.

## 3. Warnings

- Do not build new features on these routes.
- Deprecated auth aliases may return `Deprecation: true` and `Link` headers.
- The legacy fleet routes translate old field names; validation errors may name new fields.
- Old KYC rows may hold public upload URLs (`kyc-documents`).
