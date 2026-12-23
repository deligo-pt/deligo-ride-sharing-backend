# 09 - Postman

Folder `18 - Part 18 Wallet & Transaction Management` in `postman/DeliGo Ride-Sharing API.postman_collection.json`:
24 requests, numbered `00`-`23`, each with a description and test script, no saved examples.

Environment keys (in `DeliGo-TVDE-Local.postman_environment.json`): `part18Run`,
`part18CustomerToken`, `part18AdminToken`, `part18CheckerToken`, `part18RideId`, `part18WalletId`,
`part18TopUpKey`, `part18TopUpTransactionId`, `part18AdjustmentKey`, `part18PaymentKey`,
`part18ApprovalId`, `part18ApprovalPayloadHash`. The runner fills tokens, ids and keys; requests fill
the rest.

Run: `npm run test:postman:part18` (starts the app in-process with the three wallet flags on, a
throwaway customer, two admins and a completed ride with a 12.00 fare; cleans up afterwards).
Audit: `npm run postman:verify:part18`.
