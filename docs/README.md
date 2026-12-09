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
| `DeliGo Ride-Sharing API.postman_collection.json` (collection name **Registration & Approval**) | Registration, onboarding, KYC review and approval only. Run the Customer, Driver, Operator, Admin folders in that order. |
| `DeliGo-TVDE-Local.postman_environment.json` | Shared local environment with seeded credentials, `baseUrl`, tokens and the fixed development OTP. |
| `Part-6-Driver-Operator-Association.postman_collection.json` + `Part-6-Local.postman_environment.json` | Part 6 Driver–Operator association workflow. |
| `Part-7-Vehicle-Management.postman_collection.json` + `Part-7-Local.postman_environment.json` | Part 7 vehicle management workflow. |

The Registration & Approval collection is deliberately scoped: it contains no Part 6, Part 7 or
unrelated module requests.
