# DeliGo Ride-Sharing Documentation

| Folder | For | Start at |
|---|---|---|
| [`frontend/`](frontend/README.md) | Web and mobile developers calling the API | [Frontend implementation guide](frontend/README.md) |
| [`backend/`](backend/README.md) | Backend developers and whoever deploys the service | [Backend index](backend/README.md) |

## Registration and sign-in

The current guides are in [`frontend/`](frontend/README.md). Find your app and read that one guide.

| You are building | Read |
|---|---|
| Driver app | [Driver registration, from sign-up to approval](frontend/02-registration-and-approval/driver-app-registration-from-signup-to-approval.md) |
| Admin or Super Admin panel | [Reviewing registrations](frontend/02-registration-and-approval/admin-and-super-admin-reviewing-registrations.md) |
| TVDE Operator panel | [Operator sign-up and onboarding](frontend/02-registration-and-approval/tvde-operator-panel-signup-and-onboarding.md) |
| Customer app | [Customer authentication, profile and contact verification](frontend/02-registration-and-approval/customer-authentication-profile-and-contact-verification.md) |

| Also | Read |
|---|---|
| How the registration flows fit together | [Registration and approval overview](frontend/02-registration-and-approval/README.md) |
| Headers, tokens, response format, common errors | [Shared authentication and errors](frontend/shared-auth-and-errors.md) |

## Postman collection

All Postman artefacts live in [`postman/`](../postman):

| File | Use |
|---|---|
| `DeliGo Ride-Sharing API.postman_collection.json` (collection name **DeliGo Ride-Sharing API**) | The single source of truth. It has 16 top-level folders: Getting Started, Shared Authentication, Customer, Driver, TVDE Operator, Fleet Manager, Admin and Shared Resources, then one folder for each of Parts 13 to 19, and Remaining API Endpoints. Part 6, Part 7, Part 8 and Part 9 requests live inside the relevant panel. |
| `DeliGo-TVDE-Local.postman_environment.json` (environment name **DeliGo-TVDE-Local**) | Shared local environment with seeded credentials, `baseUrl`, all tokens, ids and fixed development OTP. Part 8 adds assignment ids and `part8*` variables; Part 9 adds eligibility fixture ids and `part9*` variables. |

Each panel contains its own logins and role-specific tokens. For manual use, run the panel you are
testing and use the setup requests inside it. The deterministic automated runs are:

```powershell
npm run postman:verify:part9 # Part 9 duplicate-free audit
npm run test:postman:part8   # Part 8 folders with fixtures and cleanup
npm run test:postman:part9   # Part 9 folders with fixtures and cleanup
npm run test:postman:full    # entire unified collection
```

Part 8 documentation is in [`docs/backend/modules/Part-8/`](backend/modules/Part-8/README.md). Part 9
(Driver Eligibility Management) documentation is in
[`docs/backend/modules/Part-9/`](backend/modules/Part-9/README.md). Part 10 (Driver Eligibility & Dispatch
Integration) documentation is in [`docs/backend/modules/Part-10/`](backend/modules/Part-10/README.md). The Part 6
Driver-initiated request also needs `ALLOW_DRIVER_INITIATED_ASSOCIATION=true` on the local server.
