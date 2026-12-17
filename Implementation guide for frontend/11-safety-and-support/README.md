# 11 — Safety and Support

This folder covers emergency contacts, SOS alerts, support tickets, ticket messages, Admin triage and
the realtime safety/chat events.

Shared rules are in [shared-auth-and-errors.md](../shared-auth-and-errors.md).

## 1. Guides

| Guide | Who it is for |
|---|---|
| [Customer app: safety and support](customer-app-safety-and-support.md) | Emergency contacts, SOS, tickets |
| [Driver app: safety and support](driver-app-safety-and-support.md) | Emergency contacts, SOS, tickets |
| [Admin panel: safety and support](admin-panel-safety-and-support.md) | Active SOS, resolve, ticket triage |
| [Shared: SOS and emergency contacts](shared-sos-and-emergency-contacts.md) | Safety rules and event payload |
| [Shared: support tickets](shared-support-tickets.md) | Ticket statuses, types, messages |
| [Shared: realtime events](shared-realtime-events.md) | Socket.IO rooms/events |

## 2. Endpoint map

| Method | Path | Access |
|---|---|---|
| GET, POST | `/api/v1/customers/me/emergency-contacts` | Customer |
| PATCH, DELETE | `/api/v1/customers/me/emergency-contacts/:contactId` | Customer |
| POST | `/api/v1/customers/me/emergency-contacts/:contactId/primary` | Customer |
| GET, POST | `/api/v1/support/emergency-contacts` | Any signed-in role (add and list only) |
| POST | `/api/v1/safety/sos` | Customer, Driver |
| GET | `/api/v1/safety/sos/active` | Admin |
| PATCH | `/api/v1/safety/sos/:id/resolve` | Admin |
| POST | `/api/v1/support/tickets` | Any signed-in role |
| GET | `/api/v1/support/tickets` | Any signed-in role |
| POST | `/api/v1/support/tickets/:id/messages` | Participant or Admin |
| PATCH | `/api/v1/support/admin/tickets/:id` | Admin |

## 3. SOS flow

```text
Customer/Driver POST /safety/sos
  -> EmergencyAlert ACTIVE
  -> Admin socket event sos_alert
  -> SMS to every saved emergency contact
  -> optional ride escalated to EMERGENCY
Admin PATCH /safety/sos/:id/resolve
```

## 4. Support ticket flow

```text
POST /support/tickets -> OPEN
POST /support/tickets/:id/messages -> IN_PROGRESS
Admin PATCH /support/admin/tickets/:id -> status/priority
```

## 5. Emergency contacts

Maximum set by the platform (default 3). Customers can edit, delete and choose a primary contact;
other roles can only add and list. See [shared rules](shared-sos-and-emergency-contacts.md#1-emergency-contacts).

## 6. UI rules

- SOS requires a location; `rideId` optional.
- Show the SOS confirmation and explain that emergency contacts will receive an SMS.
- Do not auto-resolve; only an Admin resolves.
- Resolved tickets reject new user messages; admins can still add.
