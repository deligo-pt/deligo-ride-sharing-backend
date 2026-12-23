# Part 13 - Roles & Permissions

## 1. Customer

- Creates rides with `customerId` derived only from the authenticated session.
- Reads/updates only their own rides.
- Can cancel at the customer-permitted stages.
- Can call tracking only for an active ride they own.
- Cannot call any Driver action.
- Ride responses omit internal `cancelledById` and `cancellationNote`; they keep public
  `cancelledByRole`, `cancellationReason`, `cancelledAt` and the optional fee reference.

## 2. Driver

- Sees only rides assigned to them (offers are a Dispatch concern).
- Can arrive/start/complete only a ride whose `driverProfileId` matches their profile.
- Can cancel only at the Driver-permitted stages.
- New assignments require centralized eligibility, an active account, an active Operator
  association, an approved vehicle and an active vehicle assignment.
- An already-running ride can be finished even if eligibility/account standing changes; the change
  blocks new offers, not the current trip.
- Ride responses omit internal `cancelledById` and `cancellationNote`.
- Accepting an offer cannot replace another Driver's active assignment; the attempt returns
  `409 RIDE_ALREADY_ASSIGNED`.

## 3. TVDE Operator

- Reads rides where `Ride.operatorId` is their Operator.
- For legacy rides with a null snapshot, falls back to the Driver's Operator association.
- Cannot read another Operator's ride: `403 RIDE_ACCESS_DENIED`.
- Receives a PII-masked view: no customer e-mail/phone, customer surname initial only, coordinates
  rounded to three decimals, `piiMasked: true`.

## 4. Fleet Manager

- Requires an `ACTIVE` `OperatorMember` under an `APPROVED` Operator.
- Requires the `DRIVER_VIEW` permission; without it the request is `403`.
- Scope and PII masking are the same as the TVDE Operator.
- Cannot read another Operator's ride.

## 5. Admin / Super Admin

- Platform-wide read, search, detail and history.
- Admin cancellation of any non-terminal ride; `IN_PROGRESS` requires the exceptional workflow and
  an approval reference.
- Operational reassignment.
- Every privileged write writes an `AuditLog` row with actor, role, before/after, IP and user agent.
- `SUPER_ADMIN` satisfies every `ADMIN` route.

## 6. IDOR protection

| Request | Behaviour |
|---|---|
| Customer reads another customer's ride | `404 RIDE_NOT_FOUND` (non-enumerable). |
| Driver reads another Driver's ride | `404 RIDE_NOT_FOUND`. |
| Operator/Fleet reads another Operator's existing ride | `403 RIDE_ACCESS_DENIED`. |
| Operator/Fleet reads a non-existent ride | `404 RIDE_NOT_FOUND`. |
| Customer calls a Driver action | `403` (role route) or `403 RIDE_DRIVER_NOT_ASSIGNED`. |
| Unprivileged user calls an Admin route | `403` (role route). |

## 7. Socket.IO rooms

`join_ride` verifies resource-level access before joining `ride_<id>`. The rule matches REST:
customer participant, assigned Driver, Admin/Super Admin, or the ride's Operator (Fleet Manager needs
`DRIVER_VIEW`). A denied socket receives an error and does not join.

## 8. Data minimisation

- Customers see their Driver's name, rating and vehicle; not the Driver's contact/compliance data.
- Drivers see the customer's first/last name and rating; not phone/e-mail.
- Operators/Fleet Managers get operational ride data with masked customer identity and coarse
  coordinates.
- Admin gets contact details and the internal cancellation note/actor because support needs them;
  access is audited for writes. Customer/Driver/Operator/Fleet projections never select
  `cancelledById` or `cancellationNote`.
- Customer/Driver cancellation responses are re-read through the role projection, not the raw row.
- No API returns raw Prisma models or internal compliance documents.
