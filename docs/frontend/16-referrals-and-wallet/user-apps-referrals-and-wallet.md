# Customer, Driver and Operator Apps: Referrals and Wallet

For the app developers. All paths start with `/api/v1`. Every route needs a Bearer token and is open
to `CUSTOMER`, `DRIVER`, `TVDE_OPERATOR` and `FLEET_MANAGER`. Admin and Super Admin get `403`.
Concepts, statuses and errors are in the [folder index](README.md).

## 1. The share screen: `GET /api/v1/referrals/me`

`200`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Referral summary retrieved successfully",
  "data": {
    "referralCode": "DELIGO2026",
    "generatedCode": "DLBY2A34",
    "customCode": "DELIGO2026",
    "program": {
      "isActive": true,
      "currency": "EUR",
      "referrerRewardAmount": "5.00",
      "refereeRewardAmount": "2.50",
      "minQualifyingFare": "8.00",
      "qualificationWindowDays": 30,
      "limit": { "maxRewards": 20, "windowDays": 30, "used": 3 }
    },
    "stats": {
      "total": 7, "pending": 2, "qualified": 0, "rewarded": 3,
      "expired": 1, "voided": 1, "noReward": 0,
      "totalEarned": "15.00", "currency": "EUR"
    },
    "wallet": { "balance": "15.00", "currency": "EUR" }
  }
}
```

| Field | Meaning |
|---|---|
| `referralCode` | **The code to show and share.** The custom code when an Admin assigned one, otherwise the generated one |
| `generatedCode`, `customCode` | Both codes (`customCode` is `null` for most users). Either works at sign-up |
| `program.isActive` | `false` while the program is switched off (or pays nothing). Hide reward amounts and show a neutral message |
| `program.referrerRewardAmount` | What the user earns per referral |
| `program.refereeRewardAmount` | What the invited person earns. `"0.00"` means "referrer only": do not advertise a welcome reward |
| `program.minQualifyingFare` | The invited person's ride must cost at least this |
| `program.qualificationWindowDays` | How long the invited person has to take that ride |
| `program.limit` | At most `maxRewards` rewards per `windowDays` days; `used` is how many the user already got in that window |
| `stats` | Counts of this user's referrals by status. `total` is all of them; `noReward` counts the `LEGACY_NO_REWARD` ones |
| `stats.totalEarned` | Everything credited to this user as referral rewards (as referrer and as invited person) |
| `wallet` | The current balance (same as `GET /wallet/me`) |

`GET /profile/me` still returns the **generated** code in `referralCode`. For a share screen always
use `GET /referrals/me`.

Copy for the share screen: the reward text must come from `program`, never be hard-coded. Amounts
change by Admin decision at any time.

## 2. The list: `GET /api/v1/referrals/me/list`

Newest first. Query:

| Param | Rule |
|---|---|
| `page` | Integer ≥ 1, default `1` |
| `limit` | Integer 1–100, default `20` |
| `status` | Optional: `PENDING`, `QUALIFIED`, `REWARDED`, `EXPIRED`, `VOIDED`, `LEGACY_NO_REWARD` |

`200`, with `meta: { page, limit, total, totalPage }`:

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Referrals retrieved successfully",
  "meta": { "page": 1, "limit": 20, "total": 2, "totalPage": 1 },
  "data": {
    "referrals": [
      {
        "id": "b1a4…",
        "displayName": "Maria S.",
        "role": "CUSTOMER",
        "status": "REWARDED",
        "statusReason": null,
        "rewardAmount": "5.00",
        "currency": "EUR",
        "joinedAt": "2026-12-01T09:12:55.601Z",
        "expiresAt": null,
        "qualifiedAt": "2026-12-03T18:01:10.000Z",
        "rewardedAt": "2026-12-03T18:01:11.000Z"
      },
      {
        "id": "c7d2…",
        "displayName": "Joao",
        "role": "DRIVER",
        "status": "PENDING",
        "statusReason": null,
        "rewardAmount": null,
        "currency": "EUR",
        "joinedAt": "2026-12-08T10:00:00.000Z",
        "expiresAt": "2027-01-07T10:00:00.000Z",
        "qualifiedAt": null,
        "rewardedAt": null
      }
    ]
  }
}
```

| Field | Meaning |
|---|---|
| `id` | The referral id. An opaque id for keys and links to `wallet` entries; not a user id |
| `displayName` | First name plus the initial of the last name (`Maria S.`), a first name alone, `New user` if they have no name yet, or `Former user` if the account was deleted |
| `role` | `CUSTOMER`, `DRIVER`, `TVDE_OPERATOR` or `FLEET_MANAGER`: what the person signed up as |
| `status` | See the [status table](README.md#referral-statuses) |
| `statusReason` | `"LIMIT_REACHED"` when the referral ended because the user reached their reward limit; otherwise `null`. Show "Reward limit reached" for it, and nothing for other cancelled referrals |
| `rewardAmount` | What this referral earns the user: set once it is `QUALIFIED` or `REWARDED`, otherwise `null` |
| `joinedAt` | When the person signed up |
| `expiresAt` | When the invited person's window ends. Only for `PENDING`; otherwise `null` |

For privacy the list never contains an email, phone number, user id, the last name, or anything
about the person's rides. Do not try to add them from other calls.

## 3. The wallet: `GET /api/v1/wallet/me`

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Wallet retrieved successfully",
  "data": { "balance": "15.00", "currency": "EUR", "updatedAt": "2026-12-03T18:01:11.000Z" }
}
```

A user who never earned anything gets `balance: "0.00"` and `updatedAt: null`. The balance is the sum
of the history below, always. **It cannot be spent or withdrawn yet**; label it as a reward balance.

## 4. The history: `GET /api/v1/wallet/me/transactions`

Newest first. Query: `page`, `limit` (as above) and optional `type` (`REFERRAL_REWARD` or
`ADJUSTMENT`). `meta` is `{ page, limit, total, totalPage }`.

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Wallet transactions retrieved successfully",
  "meta": { "page": 1, "limit": 20, "total": 1, "totalPage": 1 },
  "data": {
    "transactions": [
      {
        "id": "9f3e…",
        "type": "REFERRAL_REWARD",
        "amount": "5.00",
        "currency": "EUR",
        "balanceAfter": "15.00",
        "description": "Referral reward",
        "referralId": "b1a4…",
        "createdAt": "2026-12-03T18:01:11.000Z"
      }
    ]
  }
}
```

| Field | Meaning |
|---|---|
| `type` | `REFERRAL_REWARD`, or `ADJUSTMENT` (a manual correction) |
| `amount` | Signed: positive credits the wallet, negative debits it |
| `balanceAfter` | The balance right after this entry (`null` on very old entries) |
| `description` | Text written for the wallet owner; show it as is |
| `referralId` | For `REFERRAL_REWARD`: the referral it paid, matching `id` in the list. Otherwise `null` |

## 5. Screens to build

1. **Invite screen** — `referralCode` with copy and share buttons; the reward text from `program`
   (when `program.isActive`); the stats and the balance.
2. **My referrals** — the list, with a status chip each. Use the status table in the index. For
   `PENDING` show "Waiting for their first ride" and, if useful, the days left to `expiresAt`.
3. **Wallet** — the balance and the history; link a `REFERRAL_REWARD` row to its referral by
   `referralId`.

Pull to refresh is enough: a reward appears within seconds of the ride completing, and the lists
have no push events.

## 6. Entering a code at sign-up

Nothing changes in the sign-up requests (`referralCode` is optional). The code may be a generated or
a custom code, in any letter case; leading and trailing spaces are ignored. An unknown code, or the
code of an account that is suspended, deactivated or deleted, is `400` with `Invalid referral code
provided`. Format it for the user as typed; do not validate its shape on the client, because custom
codes have no fixed prefix.

## 7. Errors

`401` without a token, `403` for an Admin account, `422` for a bad query (`limit=500`, an unknown
`status` or `type`). See the [folder index](README.md#6-errors-specific-to-this-folder).
