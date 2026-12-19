# 09 – Postman

Collection: `postman/DeliGo Ride-Sharing API.postman_collection.json`
Environment: `postman/DeliGo-TVDE-Local.postman_environment.json`

## Folder

`16 - Part 16 Fare Calculation & Pricing`

Requests (in order):

1. `00 - Admin creates DRAFT pricing config` (POST `/admin/pricing/configs`)
2. `01 - Admin lists pricing configs` (GET `/admin/pricing/configs`)
3. `02 - Admin updates pricing draft config` (PATCH `/admin/pricing/configs/:part16ConfigId`)
4. `03 - Admin requests pricing config activation` (POST `/admin/pricing/configs/:part16ConfigId/activate`)
5. `04 - Super Admin approves pricing activation` (POST `/admin/approvals/:part16ApprovalId/approve`)
6. `05 - Admin reads active pricing config` (GET `/admin/pricing/configs/:part16ConfigId`)
7. `06 - Admin reads pricing history` (GET `/admin/pricing/history?pricingConfigId=...`)
8. `07 - Admin reads pricing monitoring` (GET `/admin/pricing/monitoring`)
9. `08 - Customer estimates fare (creates FareQuote)` (POST `/pricing/estimate`)
10. `09 - Customer retrieves own quote` (GET `/pricing/quotes/:part16QuoteId`)
11. `10 - Customer accepts quote` (POST `/pricing/quotes/:part16QuoteId/accept`)
12. `11 - Customer reads completed Ride fare` (GET `/rides/:part16RideId/fare`)
13. `12 - Admin reads completed Ride fare` (GET `/admin/rides/:part16RideId/fare`)
14. `13 - Admin creates fare adjustment` (POST `/admin/rides/:part16RideId/fare-adjustments`)
15. `14 - Admin lists fare adjustments` (GET `/admin/rides/:part16RideId/fare-adjustments`)
16. `15 - Customer cannot create fare adjustment` (POST `/admin/rides/:part16RideId/fare-adjustments`, expects 403)

The folder-level pre-request script falls back to `part13AdminToken`, `superAdminToken`,
`part13CustomerToken` (or `adminToken`/`customerToken`) and `part13RideId` when the dedicated
Part 16 variables are empty, so a full collection run works after the shared authentication and
Part 13 flow. For a standalone run, populate the dedicated variables with
`postman/part16-fixture-setup.ts` (local throwaway DB only):

```powershell
npx ts-node --transpile-only postman/part16-fixture-setup.ts
```

The script prints `part16AdminToken`, `part16SuperAdminToken`, `part16CustomerToken`,
`part16RideId` and `part16Run`; copy them into the Postman environment. It creates local Admin/
Super Admin/Customer sessions directly (bypassing interactive MFA/OTP) and one completed Ride with
an authoritative final fare. Run the local API with `ADMIN_STEP_UP_ENFORCED=false` (or supply a
step-up token) for local Postman testing, as for the other Admin folders.

## Environment variables

The folder writes: `part16AdminToken`, `part16SuperAdminToken`, `part16CustomerToken`,
`part16ConfigId`, `part16ApprovalId`, `part16ApprovalHash`, `part16QuoteId`, `part16RideId`,
`part16AdjustmentId`, `part16Run`. The environment file includes placeholders for these keys so a
fresh import works.

## Newman (local throwaway only)

```powershell
$env:DATABASE_URL = 'postgresql://postgres:postgrespassword@127.0.0.1:5433/throwaway_postman?schema=public'
$env:DIRECT_URL = $env:DATABASE_URL
$env:ADMIN_STEP_UP_ENFORCED = 'false'
npx prisma migrate deploy
npm run seed:dev
npx ts-node --transpile-only postman/part16-fixture-setup.ts
# copy the printed JSON values into DeliGo-TVDE-Local environment
npm run dev
npx newman run "postman/DeliGo Ride-Sharing API.postman_collection.json" ^
  -e "postman/DeliGo-TVDE-Local.postman_environment.json" ^
  --folder "16 - Part 16 Fare Calculation & Pricing"
```

Do not run against production or a shared database.
