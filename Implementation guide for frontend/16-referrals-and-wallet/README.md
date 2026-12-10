# 16 — Referrals and Wallet

This folder covers the referral program and the wallet it pays into: what a signed-in user sees of
their own referrals and wallet, and what an Admin can see and change.

Shared headers, envelopes and error handling are in [shared-auth-and-errors.md](../shared-auth-and-errors.md).
All paths start with `/api/v1`.

## 1. Guides

| Guide | Who it is for |
|---|---|
| [Customer, Driver and Operator apps: referrals and wallet](user-apps-referrals-and-wallet.md) | The share screen, the referral list, the wallet balance and history |
| [Admin panel: referral program](admin-panel-referral-program.md) | Program settings, referral oversight, voiding, custom (vanity) codes |

## 2. Endpoint map

### Any signed-in Customer, Driver, Operator or Fleet Manager

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/v1/referrals/me` | The code to share, the program in force, stats, wallet balance |
| GET | `/api/v1/referrals/me/list` | The people I referred (paginated, privacy-safe) |
| GET | `/api/v1/wallet/me` | My wallet balance |
| GET | `/api/v1/wallet/me/transactions` | My wallet history (paginated) |

Admin and Super Admin accounts have no referral code to share and no wallet: these four routes
answer `403` for them.

### Admin and Super Admin

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/v1/admin/referrals` | List and filter referrals |
| GET | `/api/v1/admin/referrals/:id` | One referral, with its ledger entries and admin actions |
| PATCH | `/api/v1/admin/referrals/:id/void` | Cancel a referral that has not been paid |
| GET | `/api/v1/admin/referrals/config` | Read the program settings |
| PATCH | `/api/v1/admin/referrals/config` | Switch the program on or off and change its settings |
| PATCH | `/api/v1/admin/users/:userId/referral-code` | Assign or remove a custom (vanity) referral code |

Sign-up with a referral code is unchanged: `referralCode` on the customer, driver and operator
sign-up requests (see folder 01). It now also accepts a custom code.

## 3. How the program works

```text
new user signs up with a code ──► referral PENDING (the clock starts: qualification window)
        │
        │ the new user's first qualifying ride is completed
        ▼
   QUALIFIED ──► the reward is paid to the wallet(s) ──► REWARDED
        │
        └─ otherwise: EXPIRED (window ran out), or VOIDED (cancelled before payment)
```

- A referral is recorded at sign-up **even while the program is switched off**, so people who join
  before launch can still qualify (their window keeps running from sign-up).
- **Qualifying ride:** the referred person's first ride that is completed while the program is on,
  within their window, with a final fare above 0.00 and at least the program's minimum fare. A
  referred customer qualifies by riding; a referred driver qualifies by driving. A ride where the
  referrer is on the other side (a referrer driving their own referee) never counts.
- **Payout:** the referrer is credited, and the referred person too when the program has a referee
  reward above 0.00. The amounts are the ones in force when the referral qualified.
- **Limit:** a referrer can earn at most `limit.maxRewards` rewards per `limit.windowDays` days.
- The program can be switched off at any time. While it is off nothing qualifies and nothing is paid;
  referrals that already qualified wait, and are paid once it is switched back on.
- The wallet is a balance and a history. **Nothing spends or withdraws it yet.**

### Referral statuses

| `status` | Meaning | Show the user |
|---|---|---|
| `PENDING` | Signed up with the code; has not qualified yet | "Waiting for their first ride" (and `expiresAt`) |
| `QUALIFIED` | Qualified; the reward is being paid (normally seconds) | "Reward on its way" |
| `REWARDED` | The reward is in the wallet | "Earned" with `rewardAmount` |
| `EXPIRED` | The window ran out before a qualifying ride | "Expired" |
| `VOIDED` | Cancelled before payment | "Not rewarded" (see `statusReason`) |
| `LEGACY_NO_REWARD` | Joined before the program existed; never rewarded | "Joined before the program" |

## 4. Money

Every amount in these endpoints is a **string with exactly two decimals** (`"5.00"`), in
**EUR**. Show it as is, or parse it with a decimal type; never as a binary float. Request bodies
accept a JSON number or a string, with at most 2 decimals.

## 5. Referral codes

| Kind | Shape | Who sets it |
|---|---|---|
| Generated | `DL` + 6 letters/digits, for example `DLBY2A34` | The system, at sign-up |
| Custom | 4–20 of `A–Z`, `0–9`, `-`, starting and ending with a letter or digit, for example `DELIGO2026` | An Admin, for partners and influencers |

A user can have both. Both work at sign-up, in any letter case. Removing or replacing a custom code
never breaks the generated one, and referrals already made keep counting. `GET /referrals/me` tells
the app which code to show: `referralCode` (the custom code when there is one).

## 6. Errors specific to this folder

| Status | `code` | When | What to do |
|---|---|---|---|
| `400` | `REFERRAL_NOTHING_TO_PAY` | Switching the program on (or leaving it on) with both rewards at 0.00 | Set a reward above 0.00, or keep it off |
| `400` | `REFERRAL_CODE_NOT_ALLOWED_FOR_ROLE` | Custom code for an Admin or Super Admin account | Choose a Customer, Driver, Operator or Fleet Manager |
| `404` | `NOT_FOUND` | Unknown referral or user id | Reload the list |
| `409` | `REFERRAL_NOT_VOIDABLE` | Voiding a referral that is already paid, expired, voided or legacy | Reload; it can no longer be voided |
| `409` | `REFERRAL_CODE_TAKEN` | The custom code belongs to someone else | Choose another code |
| `422` | `VALIDATION_ERROR` | Bad query or body (format, range, reserved prefix, unknown field) | Map `errorSources[].path` to the field |

Plus the common `401` / `403` in [shared-auth-and-errors.md](../shared-auth-and-errors.md#8-common-error-codes).
