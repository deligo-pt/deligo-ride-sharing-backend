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
| Applying the referral program to the hosted database (checklist) | [referral-program-rollout.md](referral-program-rollout.md) |

These guides cover sign-up, sign-in, onboarding, document upload and approval only.

## Postman

All Postman artefacts live in [`postman/`](../postman):

| File | Use |
|---|---|
| `DeliGo Ride-Sharing API.postman_collection.json` (collection name **DeliGo Ride-Sharing API**) | The single source of truth. The eight top-level folders are panel-based: Getting Started, Shared Authentication, Customer, Driver, TVDE Operator, Fleet Manager, Admin and Shared Resources. Part 6, Part 7, Part 8 and Part 9 requests live inside the relevant panel. |
| `DeliGo-TVDE-Local.postman_environment.json` (environment name **DeliGo-TVDE-Local**) | Shared local environment with seeded credentials, `baseUrl`, all tokens, ids and fixed development OTP. Part 8 adds assignment ids and `part8*` variables; Part 9 adds eligibility fixture ids and `part9*` variables. |

Each panel contains its own logins and role-specific tokens. For manual use, run the panel you are
testing and use the setup requests inside it. The deterministic automated runs are:

```powershell
npm run postman:verify:part9 # Part 9 duplicate-free audit
npm run test:postman:part8   # Part 8 folders with fixtures and cleanup
npm run test:postman:part9   # Part 9 folders with fixtures and cleanup
npm run test:postman:full    # entire unified collection
```

Part 8 documentation is in [`Documents/Part-8/`](../Documents/Part-8/README.md). Part 9
(Driver Eligibility Management) documentation is in
[`Documents/Part-9/`](../Documents/Part-9/README.md). Part 10 (Driver Eligibility & Dispatch
Integration) documentation is in [`Documents/Part-10/`](../Documents/Part-10/README.md). The Part 6
Driver-initiated request also needs `ALLOW_DRIVER_INITIATED_ASSOCIATION=true` on the local server.
