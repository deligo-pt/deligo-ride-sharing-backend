# Registration, KYC and Sign-in Documentation

Find your app and read that one guide.

| You are building | Read |
|---|---|
| Driver app | [driver-app-registration.md](driver-app-registration.md) |
| Admin or Super Admin panel | [admin-panel-registration-review.md](admin-panel-registration-review.md) |
| TVDE Operator panel | [operator-onboarding-registration.md](operator-onboarding-registration.md) |
| Customer app | [customer-app-registration.md](customer-app-registration.md) |

| Also | Read |
|---|---|
| Headers, tokens, response format, common errors, file upload | [shared-auth-and-errors.md](shared-auth-and-errors.md) |
| Deploying Driver registration and private documents (backend) | [driver-registration-deployment.md](driver-registration-deployment.md) |

These guides cover sign-up, sign-in, onboarding, document upload and approval only.

## Postman

All Postman artefacts live in [`postman/`](../postman):

| File | Use |
|---|---|
| `DeliGo Ride-Sharing API.postman_collection.json` (collection name **DeliGo Ride-Sharing API**) | The single source of truth. The first five folders cover Registration & Approval; the `Part 6 - ...` and `Part 7 - ...` folders cover the association and vehicle workflows. |
| `DeliGo-TVDE-Local.postman_environment.json` (environment name **DeliGo-TVDE-Local**) | Shared local environment with seeded credentials, `baseUrl`, all tokens, ids and fixed development OTP. |

The Registration & Approval folders are ordered Admin, Customer, Driver, Operator, Reference. For a
top-to-bottom run, execute Customer → Driver → Operator once first (so the Admin folder has data to
review), then run the whole collection. The Part 6 Driver-initiated request also needs
`ALLOW_DRIVER_INITIATED_ASSOCIATION=true` on the local server.
