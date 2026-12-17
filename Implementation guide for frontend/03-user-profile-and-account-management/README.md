# 03 — User Profile and Account Management

This folder covers profile reads and updates for each role, account statuses, blocking and
unblocking, and Admin user management. Shared headers, cookies and errors are in
[shared-auth-and-errors.md](../shared-auth-and-errors.md).

## 1. Guides

| Guide | Who it is for |
|---|---|
| [Customer app: profile and account](customer-app-profile-and-account.md) | Customer profile read/update, avatar, contact links |
| [Driver app: profile and account](driver-app-profile-and-account.md) | Driver profile read/update, availability and location, dashboard |
| [Operator panel: profile and account](operator-panel-profile-and-account.md) | Operator read model, locked onboarding profile, account status |
| [Admin panel: user management and account status](admin-panel-user-management-and-account-status.md) | User directory, status changes, block/unblock, Super Admin rules |
| [Customer app: the `/customers/me` module](customer-app-customer-module.md) | Saved addresses, preferences, booking readiness, deactivate/reactivate |
| [Driver account lifecycle](driver-account-lifecycle.md) | Driver account statuses, self-deactivation, Admin suspend/reactivate/deactivate |
| [Shared account statuses and blocking](shared-account-statuses-and-blocking.md) | The four account statuses, transition rules and session effects |
| [Errors and validation](errors-and-validation.md) | Field rules and error handling for this folder |

## 2. Endpoint map

### Every signed-in role

| Method | Path | Access |
|---|---|---|
| GET | `/api/v1/profile/me` | Any signed-in role |
| PATCH | `/api/v1/users/fcm-token` | Any signed-in role |

### Customer

| Method | Path | Access |
|---|---|---|
| PATCH | `/api/v1/profile/me` | Customer |
| POST | `/api/v1/profile/me/contact/request-otp` | Customer |
| POST | `/api/v1/profile/me/contact/verify-otp` | Customer |
| GET, PATCH | `/api/v1/customers/me` | Customer |
| GET | `/api/v1/customers/me/readiness` | Customer |
| GET, POST | `/api/v1/customers/me/addresses` | Customer |
| GET, PATCH, DELETE | `/api/v1/customers/me/addresses/:addressId` | Customer |
| POST | `/api/v1/customers/me/addresses/:addressId/default` | Customer |
| GET, PATCH | `/api/v1/customers/me/preferences` | Customer |
| GET | `/api/v1/customers/me/deactivation-check` | Customer |
| POST | `/api/v1/customers/me/deactivate` | Customer |
| POST | `/api/v1/customers/me/reactivate` | Customer |

### Driver

| Method | Path | Access |
|---|---|---|
| PATCH | `/api/v1/profile/me` | Driver |
| GET | `/api/v1/drivers/me` | Driver |
| GET | `/api/v1/drivers/me/history` | Driver |
| GET | `/api/v1/drivers/me/eligibility` | Driver |
| GET | `/api/v1/drivers/me/account` | Driver |
| GET | `/api/v1/drivers/me/account/deactivation-preview` | Driver |
| POST | `/api/v1/drivers/me/account/deactivate` | Driver |
| POST | `/api/v1/drivers/me/account/reactivate` | Driver |

### Operator

| Method | Path | Access |
|---|---|---|
| GET | `/api/v1/operator/onboarding/status` | `TVDE_OPERATOR` |
| PATCH | `/api/v1/operator/onboarding/*` | `TVDE_OPERATOR`, only while `DRAFT`/`REJECTED` |
| PATCH | `/api/v1/operator/licence` | `TVDE_OPERATOR` (`APPROVED`; creates a pending renewal) |

### Admin

| Method | Path | Access |
|---|---|---|
| GET | `/api/v1/users` | Admin |
| PATCH | `/api/v1/users/:userId/status` | Admin |
| GET | `/api/v1/admin/customers` and `/:customerId` | Admin ([guide](../admin-panel-platform-apis.md#4-customers)) |
| GET, POST | `/api/v1/admin/drivers/:driverId/account*` | Admin ([guide](driver-account-lifecycle.md#4-admin-panel)) |
| PATCH | `/api/v1/kyc/:userId/block-user` | Admin |
| PATCH | `/api/v1/kyc/:userId/unblock-user` | Admin |

## 3. Account statuses

| Status | May hold a session? | Meaning |
|---|---|---|
| `PENDING_VERIFICATION` | Driver and Operator only | Onboarding is not finished. Customer, Admin and Fleet Manager cannot sign in in this state. |
| `ACTIVE` | Yes | Normal usable account. |
| `SUSPENDED` | No | Blocked by an Admin or KYC suspension. Sessions are revoked. |
| `DEACTIVATED` | No | Closed/disabled. Sessions are revoked. |

`PENDING_VERIFICATION` is not a single universal gate: a Driver or Operator is expected to sign in
and finish registration. Everyone else must be `ACTIVE`.

## 4. Profile view models are not identical

| View | Profile picture | Language | Profile block |
|---|---|---|---|
| Auth response `data.user` | `profilePicture` | Uppercase `"EN"` / `"PT"` | none |
| `GET /profile/me` | `avatar` | Lowercase `"en"` / `"pt"` | `customerProfile` or `driverProfile` as `profile` |
| `GET /drivers/me` | nested `user` | — | Driver profile plus flat `vehicle` |

Do not copy one object into another screen without mapping the field names.

## 5. What each role can update

| Role | `GET /profile/me` | `PATCH /profile/me` | Other updates |
|---|---|---|---|
| Customer | Yes | Names, avatar, country, language, home/work address, emergency contact | Contact OTP flow |
| Driver | Yes | Names, `isAvailable`, current latitude/longitude | Driver registration, documents, eligibility |
| Operator | Yes, but `profile` is `null` | **No** (`400 PROFILE_UPDATE_FAILED`) | Onboarding and licence routes |
| Fleet Manager | Yes, but `profile` is `null` | **No** | No profile endpoint; permissions are managed by the Operator |
| Admin / Super Admin | Yes, but `profile` is `null` | **No** | User status management and Admin invitations |

## 6. Status change effects

| Action | Sessions | Availability | Notification |
|---|---|---|---|
| Suspend a Driver | Revoked | Set offline | `SECURITY` "Account suspended" |
| Deactivate a Driver | Revoked | Set offline | `SECURITY` "Account deactivated" |
| Reactivate a Driver | New sign-in required | Restored only if KYC and documents allow | `SECURITY` "Account reactivated" |
| Suspend an Operator | Revoked | Operator and its Drivers lose eligibility | `SECURITY` "Account suspended" |
| Reactivate an Operator | New sign-in required | Restored to previous status | `SECURITY` "Account reactivated" |
| KYC block | Revoked | Driver or Operator suspended | `SECURITY` |
| KYC unblock | New sign-in required | Restored or returned to review | `SECURITY` |

A Driver with a ride in progress finishes that ride; only new dispatch is blocked.
