# Admin Panel: Referral Program

For the admin panel developer. All paths start with `/api/v1`. Every route needs a Bearer token for
an `ADMIN` with the permission below, or a `SUPER_ADMIN`. Concepts, statuses and errors are in the
[folder index](README.md).

| Endpoint | Permission |
|---|---|
| `GET /admin/referrals/config`, `GET /admin/referrals`, `GET /admin/referrals/:id` | `admin:promotion:view` |
| `PATCH /admin/referrals/config`, `PATCH /admin/referrals/:id/void`, `PATCH /admin/users/:userId/referral-code` | `admin:promotion:manage` |

The `ADMIN` role alone grants nothing; an `ADMIN` without the permission gets
`403 RBAC_PERMISSION_DENIED`. `SUPER_ADMIN` passes.

Money is always a string with two decimals, in EUR. Dates are ISO 8601 UTC.

## 1. Program settings

### `GET /api/v1/admin/referrals/config`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Referral program settings retrieved successfully",
  "data": {
    "config": {
      "isEnabled": false,
      "referrerRewardAmount": "0.00",
      "refereeRewardAmount": "0.00",
      "minQualifyingFare": "0.00",
      "qualificationWindowDays": 30,
      "maxRewardsPerReferrer": 20,
      "rewardCapWindowDays": 30,
      "currency": "EUR",
      "updatedAt": "2026-12-10T12:00:00.000Z"
    }
  }
}
```

| Setting | Meaning |
|---|---|
| `isEnabled` | The master switch. **Off by default.** While off nothing qualifies and nothing is paid |
| `referrerRewardAmount` | Paid to the person who invited |
| `refereeRewardAmount` | Paid to the invited person. `0.00` means referrer-only |
| `minQualifyingFare` | A qualifying ride's final fare must be at least this (and always above `0.00`) |
| `qualificationWindowDays` | How long a new sign-up has to take a qualifying ride. Applies to **new** sign-ups only |
| `maxRewardsPerReferrer` | At most this many rewards per referrer in the window below |
| `rewardCapWindowDays` | The window for the limit above, counted back from the moment of payment |

### `PATCH /api/v1/admin/referrals/config`

Send **only** the settings to change (at least one). Unknown fields are `422`.

```json
{ "isEnabled": true, "referrerRewardAmount": "5.00", "refereeRewardAmount": 2.5, "minQualifyingFare": "8.00" }
```

`200` returns `data.config` in the same shape as `GET`. Rules:

| Field | Rule |
|---|---|
| `isEnabled` | Boolean |
| `referrerRewardAmount`, `refereeRewardAmount` | `0.00`–`500.00`, a number or string, at most 2 decimals |
| `minQualifyingFare` | `0.00`–`10000.00`, at most 2 decimals |
| `qualificationWindowDays`, `rewardCapWindowDays` | Integer 1–365 |
| `maxRewardsPerReferrer` | Integer 1–10000 |

- **A program that is on must pay something:** the combined result with both rewards `0.00` and
  `isEnabled: true` is `400 REFERRAL_NOTHING_TO_PAY`. To stop paying, switch it off instead.
- **What a change affects.** A referral that has already qualified is paid the amounts it qualified
  with, whatever you change later. New amounts and the minimum fare apply to referrals that qualify
  after the change; the window applies to sign-ups after the change; the limit is checked at payment
  time against the current value.
- **Switching off is the kill switch.** Referrals that already qualified keep waiting and are paid
  when you switch back on.
- Sending values that equal the current ones changes nothing and records nothing.
- Two admins editing at once: each change is applied to the latest settings, and both survive if
  they touched different fields.
- Every change is recorded (who, old and new values).

Show a confirmation before saving a change to `isEnabled` or a reward amount: it moves money.

## 2. Referrals

### `GET /api/v1/admin/referrals`

Newest first. Query (all optional):

| Param | Rule |
|---|---|
| `page`, `limit` | `page` ≥ 1 (default `1`), `limit` 1–100 (default `20`) |
| `status` | `PENDING`, `QUALIFIED`, `REWARDED`, `EXPIRED`, `VOIDED`, `LEGACY_NO_REWARD` |
| `refereeRole` | `CUSTOMER`, `DRIVER`, `TVDE_OPERATOR`, `FLEET_MANAGER` |
| `referrerId`, `refereeId` | A user id |
| `search` | 2–100 characters: the code that was used (exact, any case), or part of the referrer's or the referee's email |
| `createdFrom`, `createdTo` | ISO 8601 UTC with `Z`; `createdFrom` must not be after `createdTo` |

`200`, with `meta: { page, limit, total, totalPage }`:

```json
{
  "data": {
    "referrals": [
      {
        "id": "b1a4…",
        "status": "REWARDED",
        "voidReason": null,
        "codeUsed": "DELIGO2026",
        "refereeRole": "CUSTOMER",
        "referrer": { "id": "…", "firstName": "Ana", "lastName": "Silva", "email": "ana@example.com", "role": "CUSTOMER", "status": "ACTIVE" },
        "referee":  { "id": "…", "firstName": "Maria", "lastName": "Santos", "email": "maria@example.com", "role": "CUSTOMER", "status": "ACTIVE" },
        "qualifyingRideId": "…",
        "referrerRewardAmount": "5.00",
        "refereeRewardAmount": "0.00",
        "rewardCurrency": "EUR",
        "expiresAt": "2027-01-02T09:12:55.601Z",
        "qualifiedAt": "2026-12-03T18:01:10.000Z",
        "rewardedAt": "2026-12-03T18:01:11.000Z",
        "createdAt": "2026-12-03T09:12:55.601Z",
        "updatedAt": "2026-12-03T18:01:11.000Z"
      }
    ]
  }
}
```

The reward amounts and `qualifyingRideId` are `null` until the referral qualifies.

`voidReason` values you may see: `REFERRER_NOT_ACTIVE`, `REFEREE_NOT_ACTIVE` (the account was not
active at payment time), `REFERRER_CAP_REACHED` (the referrer's limit), `NOTHING_TO_PAY`, and
`ADMIN_VOIDED` (an admin voided it; the reason text is in the referral's admin actions).

### `GET /api/v1/admin/referrals/:id`

The same object plus two lists. `404` if the id is unknown.

```json
{
  "data": {
    "referral": {
      "id": "b1a4…", "status": "REWARDED",
      "walletTransactions": [
        { "id": "…", "userId": "<referrer>", "type": "REFERRAL_REWARD", "amount": "5.00",
          "currency": "EUR", "balanceAfter": "15.00",
          "idempotencyKey": "referral:b1a4…:referrer", "createdAt": "…" }
      ],
      "adminEvents": [
        { "id": "…", "action": "REFERRAL_VOIDED", "actorId": "<admin>",
          "details": { "reason": "Self-referral ring", "previousStatus": "PENDING" }, "createdAt": "…" }
      ]
    }
  }
}
```

`walletTransactions` are the ledger entries this referral produced (one per paid side).
`adminEvents` are the admin actions taken on it, oldest first.

### `PATCH /api/v1/admin/referrals/:id/void`

Cancels a referral that has not been paid.

```json
{ "reason": "Self-referral ring" }
```

`reason`: 3–500 characters, required. `200`:

```json
{ "data": { "id": "b1a4…", "status": "VOIDED", "previousStatus": "PENDING" } }
```

| Case | Result |
|---|---|
| `PENDING` or `QUALIFIED` | Voided. It will never qualify or be paid |
| `REWARDED`, `EXPIRED`, `VOIDED`, `LEGACY_NO_REWARD` | `409 REFERRAL_NOT_VOIDABLE` |
| Unknown id | `404` |

A void cannot be undone, and **voiding a paid referral does not take the money back**: a paid reward
is a wallet entry, and reversing one is a separate manual adjustment. Disable the Void button for
anything other than `PENDING` or `QUALIFIED`, and ask for confirmation first. If a void and the
payout of the same referral happen at the same moment, exactly one of them wins: you may get a
`409` for a referral that was paid a second ago.

## 3. Custom (vanity) referral codes

### `PATCH /api/v1/admin/users/:userId/referral-code`

Give a partner or influencer a memorable code, or remove it.

```json
{ "code": "DELIGO2026" }
```

```json
{ "code": null }
```

`200`:

```json
{
  "data": {
    "userId": "…",
    "referralCode": "DLBY2A34",
    "customReferralCode": "DELIGO2026",
    "shareableCode": "DELIGO2026"
  }
}
```

| Rule | Detail |
|---|---|
| Format | 4–20 characters of `A–Z`, `0–9` and `-`; starts and ends with a letter or digit. Input is trimmed and upper-cased, so `deligo2026 ` is stored as `DELIGO2026` |
| Reserved prefixes | May not start with `DL` (generated codes), `DEV-`, `TEST-`, `ADMIN` or `SUPPORT` |
| Unique | Across all users, in any letter case. Taken is `409 REFERRAL_CODE_TAKEN` |
| Who | Customers, Drivers, Operators and Fleet Managers. An Admin or Super Admin account is `400 REFERRAL_CODE_NOT_ALLOWED_FOR_ROLE`; an unknown or deleted user is `404` |
| Remove | `{ "code": null }`. The user keeps their generated code. A deleted account's code can be removed, which frees it |
| Same code again | `200`, nothing changes, nothing is recorded |

What it does to sign-ups: a new user can enter the custom code instead of the generated one, in any
letter case. The generated code keeps working, and everyone who already signed up with either code
keeps their referral. After you remove or replace a custom code, it stops working for new sign-ups
and becomes free for someone else.

The code of an account that is later suspended, deactivated or deleted is refused at sign-up, as for
a generated code.

Validation (`422`) is reported per field; show `errorSources[].message` next to the input. Suggested
UI: a text input with an uppercase transform, live length counter (4–20), and the reserved prefixes
listed in the helper text.

## 4. Suggested screens

1. **Program settings** — the switch, the two amounts, the minimum fare, the three periods; a "what
   changes now" note under each. Show `updatedAt`.
2. **Referrals** — a table with the filters above; status chips; a row opens the detail.
3. **Referral detail** — both people, the dates, the ledger entries, the admin actions, and a Void
   button for `PENDING` and `QUALIFIED`.
4. **User detail** — a "Custom referral code" field (set / remove) on the user page. Users are
   listed by `GET /api/v1/users` (see folder 03).

## 5. Before launch

Reward amounts start at `0.00` and the program starts switched off. To launch: set the rewards and a
sensible `minQualifyingFare` (a minimum fare of `0.00` still refuses zero-fare rides, but a small
positive minimum is the real protection), then switch it on. Sign-ups made before launch are already
recorded and keep their own windows, which started at sign-up.
