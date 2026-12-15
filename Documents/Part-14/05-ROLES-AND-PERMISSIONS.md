# Part 14 - Roles & Permissions

## 1. Customer
Requests/cancels Rides through Part 13 and receives assignment updates. Cannot call matching/offer
admin APIs. No Customer identity, contact details or instructions are exposed in Driver offer
payloads.

## 2. Driver
- `GET /driver/dispatch/offers`, `POST .../:offerId/accept`, `POST .../:offerId/reject` operate only
  on offers whose `driverProfileId` belongs to the authenticated Driver (`403 OFFER_NOT_OWNED`
  otherwise).
- `GET /driver/dispatch/status` and `PATCH /driver/dispatch/availability` operate only on the
  authenticated Driver's own profile.
- Dispatch Socket.IO room `driver_dispatch_{driverProfileId}` is derived from the verified session's
  DriverProfile, never from a client-supplied id.
- Normal offer accept cannot replace another Driver's active assignment
  (`409 RIDE_ALREADY_ASSIGNED`).
- Driver cancellation may trigger reassignment only when explicitly configured and authorized.

## 3. TVDE_OPERATOR / FLEET_MANAGER
Part 14 exposes no extra Operator/Fleet endpoints (strict Part 14 §12 surface). Existing Part 13
Operator/Fleet ride read endpoints remain scoped through `resolveRideOperator`/`operatorRideScope`,
active membership and `DRIVER_VIEW` where applicable. Dispatch events/audit contain only minimal
necessary identifiers.

## 4. ADMIN / SUPER_ADMIN
All `/admin/dispatch/*` endpoints require `ADMIN` or `SUPER_ADMIN`; Drivers/other roles receive
`403`, unauthenticated requests `401`. Privileged retry, stop and reassignment are written to
platform audit logs (`DISPATCH_RETRIED`, `DISPATCH_STOPPED`, `RIDE_ASSIGNMENT_RELEASED`,
`RIDE_REASSIGNED`) with actor and reason. Admin session/attempt responses omit contact PII.

## 5. Socket.IO
- Handshake authentication requires a valid access token bound to an active session/account.
- Unauthorized `join_ride` attempts are denied with an `error` event.
- `driver_offer` is emitted only to the server-derived Driver dispatch room.
- Offer payloads contain minimal Customer PII (none of name/phone/email/instructions).

## 6. Correlation & observability
Correlation IDs propagate from HTTP `X-Correlation-Id` through session/offer/attempt history, events
and structured JSON logs with no PII or exact coordinates. Metrics cover dispatch count, success
rate, average assignment time, no-driver count, accept/reject/timeout rates, retries/reassignments,
stale location exclusions, worker errors, outbox backlog and reservation cleanup. The existing
`GET /api/v1/admin/rides/metrics` response includes the Part 14 snapshot under `data.dispatch` (no
extra endpoint added).
