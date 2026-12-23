# Referral program: hosted-database rollout checklist

For whoever applies the referral work to the **hosted** Supabase database (Dev/Test data shared by
the team). Nothing in this branch has been applied to it. Everything below is run by a person, in
this order, after a backup.

> **Never run `prisma migrate dev`, `pnpm run seed:dev` or any `scripts/test-*.ts` against the hosted
> database.** The tests create and delete data and some change the program settings. They are for a
> throwaway local database only. The only Prisma command that belongs on the hosted database is
> `prisma migrate deploy`.

The referral program ships **switched off** and paying `0.00`. Applying the migrations and deploying
the code changes no behaviour a user can see, except that new sign-ups with a referral code are now
recorded as referrals. Money only moves after step 8.

## 0. What is being applied

> **Check this first.** This checklist was written for four referral migrations
> (`20261210180000` to `20261210210000`) that **no longer exist**. Commit `b85e420` squashed them,
> with the rest of the history, into `20261215135915_init`. Run `prisma migrate status` against the
> hosted database before anything else:
>
> - **Empty database:** `prisma migrate deploy` (step 3) builds everything.
> - **Database already on the squashed history:** `migrate deploy` applies only what is pending.
> - **Database migrated before the squash:** stop. `init` cannot create tables that already exist,
>   and marking it as applied is only safe if every table and column in it is already there. There
>   is no tested procedure for this case; agree a baselining plan first.

Where the referral objects are now:

| Migration | What it holds for referrals |
|---|---|
| `20261215135915_init` | `referrals`, `referral_program_config`, `referral_admin_events`, the wallet ledger columns, `users.customReferralCode` |
| `20261216090000_restore_db_invariants` | The wallet, referral and custom-code CHECKs, and the config row (program off) |

`migrate deploy` also applies every other pending migration, not only referral ones. The squashed
migrations do **not** convert empty USD wallets to EUR or record `LEGACY_NO_REWARD` referrals for
users who already have a `referrerId`. Run the two statements in 5.1 for that.

## 1. Before you start

- [ ] This branch is merged and a build is ready to deploy (API **and** the worker, see step 5).
- [ ] You know who is on call and when the window is. Plan for about 10 minutes.
- [ ] **A backup exists and you know how to restore it.** Take a Supabase backup / PITR point or a
      `pg_dump`, and write down its timestamp: ______________________ .
- [ ] You have the **direct** connection string (not the pooler) in a trusted shell, for the
      migration only.

## 2. Read-only pre-checks (expected results in bold)

Run these in the Supabase SQL editor.

```sql
-- 2.1 Is the ledger empty, as the migration assumes? (Anything else is fine, but know what it is.)
SELECT type, count(*) FROM wallet_transactions GROUP BY type;
-- Expected: **no rows**. If a row appears, its type must be REFERRAL_REWARD or ADJUSTMENT.

-- 2.2 Rows that would break the new CHECKs.
SELECT count(*) AS negative_wallets FROM wallets WHERE balance < 0;        -- **0**
SELECT count(*) AS zero_entries FROM wallet_transactions WHERE amount = 0; -- **0**

-- 2.3 Wallets that are not in euro and hold money or history. Only EMPTY USD wallets are relabelled;
--     the ledger refuses to pay into any other wallet.
SELECT w.id, w."userId", w.currency, w.balance
FROM wallets w
WHERE w.currency <> 'EUR'
  AND (w.balance <> 0 OR EXISTS (SELECT 1 FROM wallet_transactions t WHERE t."walletId" = w.id));
-- Expected: **no rows**. If there are rows, decide what to do with them before launch.

-- 2.4 How many attributions will be backfilled, and are there odd ones?
SELECT count(*) AS referred_users FROM users WHERE "referrerId" IS NOT NULL;
SELECT count(*) AS admin_referees FROM users
 WHERE "referrerId" IS NOT NULL AND role IN ('ADMIN', 'SUPER_ADMIN');   -- skipped on purpose
-- After step 4, referrals will equal referred_users minus admin_referees (and minus any self-pointer).

-- 2.5 Wallets whose balance does not equal their ledger (seeded dev data often does this).
SELECT w.id, w."userId", w.balance, COALESCE(SUM(t.amount), 0) AS ledger_sum
FROM wallets w LEFT JOIN wallet_transactions t ON t."walletId" = w.id
GROUP BY w.id, w."userId", w.balance
HAVING w.balance <> COALESCE(SUM(t.amount), 0);
-- Expected: no rows, or only dev wallets you recognise. A mismatch is not a blocker (new entries
-- build on the stored balance), but write down which ones, so a later mismatch is not a surprise.
```

Stop and ask for help if 2.2 returns anything other than 0.

## 3. Apply the migrations

```bash
# trusted shell; DATABASE_URL / DIRECT_URL point at the hosted database
pnpm exec prisma migrate deploy
```

Expected output lists the pending migrations and ends with `All migrations have been
successfully applied.` Then:

```bash
pnpm exec prisma migrate status      # "Database schema is up to date!"
```

If a migration fails, the error names the constraint. Do not edit the migration or the data in a
hurry: restore nothing, deploy nothing, and fix the offending rows first (step 2 tells you which).

## 4. Verify the schema and the backfill

The `referrals` checks below (the second and third queries) match only after you have run 5.1.

```sql
SELECT id, "isEnabled", "referrerRewardAmount", "refereeRewardAmount"
FROM referral_program_config;
-- Expected: one row 'default', isEnabled = false, 0.00, 0.00

SELECT status, count(*) FROM referrals GROUP BY status;
-- Expected: only LEGACY_NO_REWARD, and the total matches 2.4

SELECT count(*) AS referred_without_a_referral
FROM users u
WHERE u."referrerId" IS NOT NULL AND u.role NOT IN ('ADMIN', 'SUPER_ADMIN')
  AND u."referrerId" <> u.id
  AND NOT EXISTS (SELECT 1 FROM referrals r WHERE r."refereeId" = u.id);
-- Expected: **0**

SELECT conname FROM pg_constraint
WHERE conname IN ('wallets_balance_non_negative', 'wallet_transactions_amount_non_zero',
  'wallet_transactions_reward_has_referral', 'referrals_not_self', 'referrals_qualified_has_details',
  'referrals_rewarded_has_time', 'referrals_voided_has_reason', 'users_custom_referral_code_format');
-- Expected: 8 rows
```

## 5. Deploy the code, immediately after the migration

Deploy the **API and the worker** from this branch right after step 3.

- The worker is what runs the referral sweep (every 10 minutes: expires old referrals, pays any
  reward a crash left unpaid). It runs in the standalone worker (`pnpm run start:worker`) and in the
  API process when `ENABLE_WORKER` is on. Redis must be reachable. Look for the log line
  `Referral sweep scheduled` after each start.
- **Do not leave a gap between step 3 and this step.** The previous code creates wallets in USD
  and does not record referrals. Whatever it creates in the gap is repaired by step 5.1.

### 5.1 Repair anything the old code created in the gap

Run these once the new code is serving traffic. Both are safe to run more than once. They are also
the only backfill for data that existed before the migrations (step 0).

```sql
-- New wallets created in USD by the old code (empty ones only):
UPDATE wallets SET currency = 'EUR'
WHERE currency = 'USD' AND balance = 0
  AND NOT EXISTS (SELECT 1 FROM wallet_transactions t WHERE t."walletId" = wallets.id);

-- Sign-ups with a code that were not recorded as a referral:
INSERT INTO referrals
  (id, "referrerId", "refereeId", "codeUsed", "refereeRole", status, "expiresAt", "createdAt", "updatedAt")
SELECT gen_random_uuid()::text, u."referrerId", u.id, r."referralCode", u.role, 'LEGACY_NO_REWARD',
       u."createdAt", u."createdAt", now()
FROM users u JOIN users r ON r.id = u."referrerId"
WHERE u."referrerId" IS NOT NULL AND u."referrerId" <> u.id
  AND u.role NOT IN ('ADMIN', 'SUPER_ADMIN')
ON CONFLICT ("refereeId") DO NOTHING;
```

## 6. Smoke test with the program still OFF

Use real accounts on the hosted environment (not the seed). With a token for each:

- [ ] `GET /api/v1/admin/referrals/config` as an Admin: `isEnabled: false`, `0.00`, `0.00`.
- [ ] `GET /api/v1/referrals/me` as a Customer: a `referralCode`, `program.isActive: false`.
- [ ] `GET /api/v1/wallet/me`: `"0.00"`, `EUR`.
- [ ] Sign up a **new** test customer with that Customer's code. Then in SQL:
      `SELECT status FROM referrals ORDER BY "createdAt" DESC LIMIT 1;` is `PENDING`.
- [ ] `GET /api/v1/admin/referrals?status=PENDING` lists it.
- [ ] Complete a ride as that new customer (any fare). The referral must stay `PENDING`: the program
      is off, so nothing qualifies and nothing is paid.
- [ ] Optional: run the Postman folders `Referrals and wallet` (Customer, Driver) and `Referral
      program` (Admin). They keep the program switched off.

## 7. Decisions to make before launch

| Decision | Where | Note |
|---|---|---|
| Referrer reward (EUR) | `referrerRewardAmount` | Maximum accepted: 500.00 |
| Invited person's reward | `refereeRewardAmount` | `0.00` = referrer-only, which is how this was agreed to start |
| Minimum fare of the qualifying ride | `minQualifyingFare` | **Set it above 0.00.** Zero-fare rides never qualify, but a small positive minimum is the real protection against rides taken just to trigger a reward |
| Qualification window | `qualificationWindowDays` (default 30) | Applies to **new** sign-ups only |
| Reward limit per referrer | `maxRewardsPerReferrer` per `rewardCapWindowDays` (defaults 20 per 30 days) | Placeholders: confirm them |
| Pre-launch sign-ups | see 8.1 | Their windows have been running since they signed up |

## 8. Launch

### 8.1 People who signed up before launch

A referral is recorded at sign-up even while the program is off, and its window runs from then. The
sweep marks a referral `EXPIRED` once the window passes, **also while the program is off**. If
launch is more than the window after the deployment, early sign-ups have already expired.

Decide, then (optional) give pre-launch sign-ups a fresh window:

```sql
-- Referrals still waiting: window starts again at launch.
UPDATE referrals SET "expiresAt" = now() + interval '30 days' WHERE status = 'PENDING';

-- Only if the business agrees to re-open the ones that expired while the program was off:
UPDATE referrals SET status = 'PENDING', "expiresAt" = now() + interval '30 days'
WHERE status = 'EXPIRED' AND "createdAt" >= '<date of deployment>';
```

Referrals marked `LEGACY_NO_REWARD` (everything attributed before this work) never earn a reward.
That is by design.

### 8.2 Switch it on

As an Admin (Postman, or the admin panel):

```http
PATCH /api/v1/admin/referrals/config
{ "referrerRewardAmount": "5.00", "refereeRewardAmount": "0.00", "minQualifyingFare": "8.00",
  "isEnabled": true }
```

- [ ] The response shows the values you meant. (A program that is on with both rewards `0.00` is
      refused with `REFERRAL_NOTHING_TO_PAY`.)
- [ ] The change is recorded: `SELECT * FROM referral_admin_events ORDER BY "createdAt" DESC LIMIT 1;`
- [ ] Complete one real test ride as a referred test customer. Within seconds:
      the referral is `REWARDED`, the referrer's `GET /wallet/me` shows the reward, and
      `GET /admin/referrals/:id` shows one ledger entry per paid side.

## 9. Switching it off (the kill switch)

```http
PATCH /api/v1/admin/referrals/config
{ "isEnabled": false }
```

Takes effect on the next request. While off: nothing qualifies and nothing is paid. Referrals that
had already qualified stay `QUALIFIED` and are paid after you switch it back on. Rewards already
paid stay in the wallets. Use `PATCH /api/v1/admin/referrals/:id/void` to stop one referral that has
not been paid.

## 10. Watch it (first days)

```sql
-- Must always be empty: a wallet whose balance is not its ledger.
SELECT w.id, w.balance, COALESCE(SUM(t.amount), 0) AS ledger_sum
FROM wallets w LEFT JOIN wallet_transactions t ON t."walletId" = w.id
GROUP BY w.id, w.balance HAVING w.balance <> COALESCE(SUM(t.amount), 0) AND EXISTS (
  SELECT 1 FROM wallet_transactions x WHERE x."walletId" = w.id);

-- Qualified but unpaid for more than 15 minutes: the sweep should have paid these.
SELECT id, "qualifiedAt" FROM referrals
WHERE status = 'QUALIFIED' AND "qualifiedAt" < now() - interval '15 minutes';
-- (Expected empty while the program is on. Non-empty with the worker running means a payout keeps
--  failing: look for "[REFERRAL]" lines in the logs.)

-- What is happening to referrals.
SELECT status, count(*) FROM referrals GROUP BY status ORDER BY 1;
SELECT "voidReason", count(*) FROM referrals WHERE status = 'VOIDED' GROUP BY 1;

-- Money paid per day.
SELECT date_trunc('day', "createdAt") AS day, count(*), sum(amount)
FROM wallet_transactions WHERE type = 'REFERRAL_REWARD' GROUP BY 1 ORDER BY 1 DESC;

-- Heaviest earners, to spot farming.
SELECT w."userId", count(*) AS rewards, sum(t.amount) AS total
FROM wallet_transactions t JOIN wallets w ON w.id = t."walletId"
WHERE t.type = 'REFERRAL_REWARD' GROUP BY 1 ORDER BY total DESC LIMIT 20;

-- Everything an admin changed.
SELECT "createdAt", action, "actorId", "referralId", "targetUserId", details
FROM referral_admin_events ORDER BY "createdAt" DESC LIMIT 50;
```

Alert on the first two returning rows.

## 11. If something goes wrong

| Situation | Do this |
|---|---|
| Rewards look wrong or abusive | Switch the program off (step 9). Investigate. Void unpaid referrals. |
| One referral should not have been paid | Voiding does not take money back. A paid reward is a ledger entry; reverse it with a deliberate, recorded `ADJUSTMENT` entry (not a delete). |
| Payouts failing | Check the worker logs for `[REFERRAL]`, Redis, and the wallet currency of the user (a non-EUR wallet is refused). Switch off if it persists. |
| Need to undo the deployment | Redeploy the previous build **and switch the program off first**. The migrations are not reversed. Do not drop the new tables or columns. Check that the previous build still runs against the newer schema before relying on this. The old build will create USD wallets again: repeat 5.1 after any redeploy of it. |
| Last resort | Restore from the backup in step 1. Everything after the backup point is lost. |

## 12. Sign-off

- [ ] Backup taken and restore point recorded
- [ ] Pre-checks 2.1–2.5 reviewed
- [ ] Migrations applied, `migrate status` clean
- [ ] Verification queries in step 4 match
- [ ] API and worker deployed; `Referral sweep scheduled` seen in the logs
- [ ] Repairs in 5.1 run
- [ ] Smoke test in step 6 passed with the program off
- [ ] Amounts, minimum fare and limits agreed
- [ ] Pre-launch windows handled (8.1)
- [ ] Program switched on; one real ride paid correctly
- [ ] Monitoring queries (step 10) scheduled for the first week
