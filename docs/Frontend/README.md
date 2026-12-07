# Frontend Integration Guide

## Navigation

- About This Documentation
- Reading Paths by Panel
- Page Index
- Suggested Docmost Page Tree
- How API Pages Are Structured
- Conventions and Markers
- Documentation Status

Related Documentation: Getting Started, Authentication and Roles, API Error Handling, Known Backend Behaviours.

## About This Documentation

This is the frontend developer documentation for the DeliGo TVDE ride-sharing backend. It covers the Customer, Driver, TVDE Operator, Fleet Manager, Admin and Super Admin panels. It assumes that you do not know the backend.

- It is written from the backend source code (routes, validation schemas, controllers, services, the Prisma schema, middleware and socket handlers). The backend code is the source of truth. If this documentation and the code differ, the code wins: please tell the backend team.
- Where something could not be confirmed from the code, the page says **Not verified**. Where the backend team must decide or explain something, the page says **Needs backend confirmation**. Nothing is invented.
- The pages are plain Markdown for manual copy into Docmost. They contain no HTML, front matter, diagram code or repository links. Pages refer to each other by page title, for example "Related Documentation: Ride Management".

## Reading Paths by Panel

| I am building the... | Read in this order |
|---|---|
| Customer app or site | Getting Started, Authentication and Roles, Customer Panel Guide, Ride Management, Fare and Pricing, Real-time Communication (Socket.IO), Common Workflows |
| Driver app | Getting Started, Authentication and Roles, Driver Panel Guide, Driver and KYC, Vehicle Management, Ride Management, Real-time Communication (Socket.IO), Common Workflows |
| TVDE Operator portal | Getting Started, Authentication and Roles, TVDE Operator Panel Guide, Operator Onboarding, File Upload, Fleet Management |
| Fleet Manager portal | Getting Started, Authentication and Roles, Fleet Manager Panel Guide, Fleet Management |
| Admin back office | Getting Started, Authentication and Roles, Admin Panel Guide, then the module pages for each feature |
| Super Admin back office | Admin Panel Guide, Super Admin Panel Guide, User and Profile |

Everybody should also read API Error Handling and Known Backend Behaviours.

## Page Index

**Getting Started**

| Page | Content |
|---|---|
| Frontend Integration Guide | This page: index and conventions. |
| Getting Started | Backend overview, base URLs and environment, request conventions, pagination, authentication overview, local test accounts. |

**Authentication and Shared Resources**

| Page | Content |
|---|---|
| Authentication and Roles | Roles, portals, authorization, sign-in flows, tokens, cookies, sessions, password recovery, all authentication endpoints. |
| Shared Resources | Which shared APIs exist, which roles can use them, health check and API root. |
| API Error Handling | Error format, status codes, how to handle each kind of error. |
| Known Backend Behaviours | A one-page index of behaviours that a client could easily get wrong, and open questions. |

**Panel Guides** (navigation and workflow guides: they list capabilities, modules, APIs, permissions and status changes, and point to the module pages)

| Page | Content |
|---|---|
| Customer Panel Guide | Customer features, workflows and permissions. |
| Driver Panel Guide | Driver features, workflows and permissions. |
| TVDE Operator Panel Guide | Operator features, onboarding wizard and permissions. |
| Fleet Manager Panel Guide | Fleet Manager features (shared APIs only) and permissions. |
| Admin Panel Guide | Admin features, workflows and permissions. |
| Super Admin Panel Guide | What only a Super Admin can do. |

**Module Pages** (the full API reference for each feature)

| Page | Content |
|---|---|
| User and Profile | Profile, contacts, user administration, administrator invitations. |
| Driver and KYC | Driver dashboard, eligibility, KYC, Admin review of Drivers and Operators. |
| Vehicle Management | Operator/Fleet Manager vehicle management, document versions, expiry and Admin review. |
| Ride Management | Nearby drivers, request, list, accept, status, cancel, share, ownership rules. |
| Fare and Pricing | Fare estimate and pricing rules. |
| Recurring Rides | Recurring ride profiles and the scheduler. |
| Operator Onboarding | The six onboarding steps and the Operator application. |
| Fleet Management | Driver–Operator association APIs, Fleet Manager permissions, assignment model. |
| Promotions and Coupons | Promo codes. |
| Notifications | Inbox, push token, broadcast, test SMS. |
| Safety and SOS | SOS alerts and emergency contacts. |
| Reviews and Ratings | Ride reviews and reviews about me. |
| Support | Support tickets. |
| Finance and Ledger | Ledger summary. |
| Analytics | Dashboard, trends, CSV export. |
| File Upload | Single and multiple file upload. |

**Real-time and Workflows**

| Page | Content |
|---|---|
| Real-time Communication (Socket.IO) | Connection, authentication, rooms, events, payloads, reconnection, errors. |
| Common Workflows | End-to-end API sequences and status transitions. |

## Suggested Docmost Page Tree

Create one Docmost page per file and use the title in the first heading of the file as the page title.

| Level | Page |
|---|---|
| 1 | Frontend Integration Guide |
| 2 | Getting Started |
| 2 | Authentication and Roles |
| 2 | Shared Resources |
| 2 | API Error Handling |
| 2 | Known Backend Behaviours |
| 2 | Panel Guides (a parent page you create) |
| 3 | Customer Panel Guide, Driver Panel Guide, TVDE Operator Panel Guide, Fleet Manager Panel Guide, Admin Panel Guide, Super Admin Panel Guide |
| 2 | Modules (a parent page you create) |
| 3 | The sixteen module pages listed above |
| 2 | Real-time Communication (Socket.IO) |
| 2 | Common Workflows |

The file names in the repository are `README.md`, `GETTING-STARTED.md`, `SHARED-AUTHENTICATION.md`, `SHARED-RESOURCES.md`, `API-ERROR-HANDLING.md`, `KNOWN-BACKEND-BEHAVIOURS.md`, `CUSTOMER.md`, `DRIVER.md`, `TVDE-OPERATOR.md`, `FLEET-MANAGER.md`, `ADMIN.md`, `SUPER-ADMIN.md`, `REALTIME-SOCKETIO.md`, `WORKFLOWS.md` and one `MODULE-*.md` file per module.

## How API Pages Are Structured

Every endpoint in a module page has the same layout.

| Part | Where on the page |
|---|---|
| API name | The heading. |
| Method and endpoint | The first table. |
| Purpose | The first table. |
| Used by (panels) | The first table. |
| Authentication and required role | The first table. |
| Path parameters, query parameters, request headers | The first table. |
| Request body and field descriptions (required or optional) | The JSON example and the "Request fields" or "Query parameter details" table. |
| Success response | "Success response". |
| Possible errors | "Possible error responses". |
| Validation rules | "Validation rules (backend)": what the backend refuses with `422` or `400`. |
| Business rules | "Business rules (backend)": what the backend service logic decides. |
| Side effects | "Side effects": notifications, records, background jobs. |
| Frontend integration notes | "Frontend integration notes (recommendations)": suggestions for the client. These are advice, not backend behaviour. |

The `Postman` row names the request in the repository's Postman collection, for manual testing.

## Conventions and Markers

| Marker | Meaning |
|---|---|
| Backend validation | A rule enforced by the backend with an error response. |
| Business rule | A rule enforced by the backend service logic. |
| Frontend recommendation | Advice for the client. The backend does not enforce it. |
| Not verified | The code did not confirm this. Do not rely on it without asking. |
| Needs backend confirmation | An open question for the backend team. The main ones are collected in Known Backend Behaviours. |

Examples in these pages come from the backend code and the seed data. Ids, tokens and addresses are placeholders. Passwords are never printed: use the seed output.

## Documentation Status

- Written against the backend source on the `Mesbah---Part-6-Driver-Operator-Association` branch, including the full Part 6 Driver–Operator association module.
- Local port: the backend code default and `.env.example` use port `3000`, while the shipped Postman `baseUrl` and `serverUrl` use `localhost:5000`. A developer's own `.env` may set a different `PORT`, so do not treat either value as a universal default. Either set `PORT=5000` in the backend `.env`, or change the Postman `baseUrl` and `serverUrl` to the port the backend really uses. A `connection refused` error almost always means that the two ports differ. See Getting Started.
- Socket.IO events are documented from the socket code. Their end-to-end behaviour was not exercised against a running server.
- Known gaps: Fleet Manager **membership** creation/suspension and vehicle assignment APIs do not exist. Driver–Operator associations and Fleet Manager permission management are available (Part 6). See Fleet Management and Known Backend Behaviours.
