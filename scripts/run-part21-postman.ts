/**
 * Runs the Part 21 Cancellation & Refund Management folder of the unified Postman collection with
 * Newman against an in-process API, a local throwaway database and the mock payment provider.
 *
 * Run: `npm run test:postman:part21`.
 */
import './helpers/isolated-redis-db';
import './helpers/part21-env';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  RUN,
  cleanup,
  expectStatus,
  makeManager,
  serverUrl,
  start,
} from './helpers/part19-fixtures';
import {
  arrive,
  book,
  cancelAs,
  changePolicy,
  createPolicy,
  deliverEvents,
  fixedFee,
  locateDriver,
  makeFleet,
  makeRider,
  makeStaff,
  refundLines,
  removeCancellations,
} from './helpers/part21-fixtures';

const ROOT = path.resolve(__dirname, '..');
const POSTMAN = path.join(ROOT, 'postman');
const COLLECTION = path.join(POSTMAN, 'DeliGo Ride-Sharing API.postman_collection.json');
const ENVIRONMENT = path.join(POSTMAN, 'DeliGo-TVDE-Local.postman_environment.json');
const FOLDER = '21 - Part 21 Cancellation & Refund Management';

const environment = JSON.parse(fs.readFileSync(ENVIRONMENT, 'utf8')) as {
  values: Array<{ key: string; value: string; type?: string; enabled?: boolean }>;
};
const setEnv = (key: string, value: string): void => {
  const existing = environment.values.find((entry) => entry.key === key);
  if (existing) existing.value = value;
  else environment.values.push({ key, value, type: 'default', enabled: true });
};

const runNewman = (environmentFile: string): Promise<number> =>
  new Promise((resolve) => {
    const args = ['--yes', 'newman', 'run', COLLECTION, '-e', environmentFile, '--folder', FOLDER];
    args.push('--working-dir', POSTMAN, '--color', 'off', '--timeout-request', '30000');
    const child = spawn(
      'npx',
      args.map((arg) => `"${arg}"`),
      { cwd: ROOT, shell: true, stdio: 'inherit' },
    );
    child.on('close', (code) => resolve(code ?? 1));
  });

async function main(): Promise<number> {
  await start();
  const { maker, checker, superAdmin } = await makeStaff();
  const fleet = await makeFleet('p21-postman');
  const manager = await makeManager('p21-postman', fleet.operatorId, ['DRIVER_VIEW']);
  const rider = await makeRider('p21-postman');

  const policies = [
    { applicableRideStatuses: ['DRIVER_ARRIVING'], requiresApproval: true },
    {
      scenario: 'CUSTOMER_NO_SHOW',
      applicableActor: 'DRIVER',
      waitingPeriodSeconds: 300,
      ...fixedFee('5.00'),
    },
    { scenario: 'DRIVER_NO_SHOW', applicableActor: 'CUSTOMER', waitingPeriodSeconds: 600 },
  ];
  for (const policy of policies) {
    expectStatus(
      await changePolicy(superAdmin, await createPolicy(superAdmin, policy), 'activate'),
      200,
    );
  }

  // A Customer has one active Ride at a time, so the cases that stay open get their own.
  const completed = await book({ status: 'COMPLETED', fleet, rider });
  const ride = await book({ status: 'DRIVER_ASSIGNED', fleet, rider });
  const pending = await book({ status: 'DRIVER_ARRIVING', fleet });
  expectStatus(await cancelAs(pending.rider, pending.rideId), 202);
  const noShow = await book({ status: 'DRIVER_ARRIVING', fleet });
  await arrive(noShow, 10);
  const late = await book({ status: 'DRIVER_ASSIGNED', fleet });
  await locateDriver(late.driver!.driverId, 38.9);

  setEnv('part21Run', RUN);
  setEnv('part21CustomerToken', rider.token);
  setEnv('part21LateCustomerToken', late.rider.token);
  setEnv('part21DriverToken', ride.driver!.token);
  setEnv('part21NoShowDriverToken', noShow.driver!.token);
  setEnv('part21OperatorToken', fleet.token);
  setEnv('part21ManagerToken', manager.token);
  setEnv('part21AdminToken', maker.token);
  setEnv('part21CheckerToken', checker.token);
  setEnv('part21SuperAdminToken', superAdmin.token);
  setEnv('part21RideId', ride.rideId);
  setEnv('part21PendingRideId', pending.rideId);
  setEnv('part21NoShowRideId', noShow.rideId);
  setEnv('part21LateRideId', late.rideId);
  setEnv('part21CompletedRideId', completed.rideId);
  // Gives every request its own client address, so rate limits do not hide the real answers.
  setEnv('fullE2E', 'true');
  setEnv('baseUrl', `${serverUrl()}/api/v1`);
  setEnv('serverUrl', serverUrl());

  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'deligo-part21-postman-'));
  const environmentFile = path.join(directory, 'environment.json');
  fs.writeFileSync(environmentFile, JSON.stringify(environment), 'utf8');
  // Stands in for the outbox worker: the refund of a cancelled Ride starts from its event.
  let delivery: Promise<void> = Promise.resolve();
  const worker = setInterval(() => {
    delivery = delivery.then(deliverEvents);
  }, 500);
  try {
    const code = await runNewman(environmentFile);
    clearInterval(worker);
    await delivery;
    assert.deepEqual(await refundLines(ride.rideId), [
      'PENDING 2.00 PAYMENT_GATEWAY',
      'SUCCEEDED 16.00 PAYMENT_GATEWAY',
    ]);
    assert.deepEqual(await refundLines(completed.rideId), [
      'CANCELLED 3.00 PAYMENT_GATEWAY',
      'SUCCEEDED 5.00 PAYMENT_GATEWAY',
    ]);
    return code;
  } finally {
    clearInterval(worker);
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err: unknown) => {
    console.error('Postman run failed:', err);
    process.exitCode = 1;
  })
  .then(() => removeCancellations())
  .then(() => cleanup())
  .catch((err: unknown) => {
    console.error('Postman cleanup failed:', err);
    process.exitCode = 1;
  })
  .finally(() => process.exit());
