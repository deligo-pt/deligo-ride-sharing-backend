/**
 * Runs the Part 19 Driver Earnings & Payouts folder of the unified Postman collection with Newman
 * against an in-process API, a local throwaway database and the mock payout provider.
 *
 * Run: `npm run test:postman:part19`. With `--coverage` it runs the "Remaining API Endpoints"
 * folder instead, with one signed-in account per role: `npm run test:postman:coverage`.
 */
import './helpers/isolated-redis-db';
import './helpers/part19-env';

process.env.DRIVER_PAYOUT_OPERATOR_REVIEW_ENABLED = 'true';

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { S3Client } from '@aws-sdk/client-s3';
import prisma from '../src/config/db';
import { PayoutProcessingService } from '../src/modules/payout/payout.processing.service';
import {
  RUN,
  availableEarning,
  cleanup,
  makeAdmin,
  makeCustomer,
  makeDriver,
  makeManager,
  makeOperator,
  makeSuperAdmin,
  seedPolicy,
  serverUrl,
  start,
} from './helpers/part19-fixtures';

// The local-only guard refuses storage calls; here an upload succeeds without leaving the process.
if (process.argv.includes('--coverage')) {
  (S3Client.prototype as unknown as { send: unknown }).send = () => Promise.resolve({});
}

const ROOT = path.resolve(__dirname, '..');
const POSTMAN = path.join(ROOT, 'postman');
const COLLECTION = path.join(POSTMAN, 'DeliGo Ride-Sharing API.postman_collection.json');
const ENVIRONMENT = path.join(POSTMAN, 'DeliGo-TVDE-Local.postman_environment.json');
const COVERAGE = process.argv.includes('--coverage');
const FOLDER = COVERAGE ? '99 - Remaining API Endpoints' : '19 - Part 19 Driver Earnings & Payouts';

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
  const operator = await makeOperator('postman');
  const driver = await makeDriver('postman', operator.operatorId);
  if (COVERAGE) {
    const customer = await makeCustomer('postman');
    await prisma.customerProfile.create({
      data: { userId: customer.user.id, accountStatus: 'ACTIVE' },
    });
    const manager = await makeManager('postman', operator.operatorId, [
      'DRIVER_VIEW',
      'VEHICLE_VIEW',
    ]);
    const admin = await makeSuperAdmin('postman');
    setEnv('customerToken', customer.token);
    setEnv('driverToken', driver.token);
    setEnv('operatorToken', operator.token);
    setEnv('fleetManagerToken', manager.token);
    setEnv('superAdminToken', admin.token);
    setEnv('accessToken', customer.token);
  } else {
    await seedPolicy(operator.operatorId);
    await availableEarning(driver.driverId, operator.operatorId, 40);
    await availableEarning(driver.driverId, operator.operatorId, 60);
    const admin = await makeAdmin('postman-admin', [
      'admin:earning:view',
      'admin:earning:hold',
      'admin:earning:release',
      'admin:earning-policy:view',
      'admin:earning-policy:manage',
      'admin:financial-adjustment:create',
      'admin:payout:view',
      'admin:payout:approve',
      'admin:payout:reject',
      'admin:payout:retry',
      'admin:payout:override',
      'admin:payout-destination:verify',
    ]);
    const checker = await makeAdmin('postman-checker', [
      'admin:approval:view',
      'admin:earning:release',
      'admin:financial-adjustment:approve',
      'admin:payout:approve',
      'admin:payout:override',
    ]);
    setEnv('part19DriverToken', driver.token);
    setEnv('part19OperatorToken', operator.token);
    setEnv('part19AdminToken', admin.token);
    setEnv('part19CheckerToken', checker.token);
    setEnv('part19Run', RUN);
  }
  setEnv('runId', RUN);
  setEnv('authSessionId', randomUUID());
  setEnv('resetSessionId', randomUUID());
  // Gives every request its own client address, so rate limits do not hide the real answers.
  setEnv('fullE2E', 'true');
  setEnv('baseUrl', `${serverUrl()}/api/v1`);
  setEnv('serverUrl', serverUrl());

  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'deligo-part19-postman-'));
  const environmentFile = path.join(directory, 'environment.json');
  fs.writeFileSync(environmentFile, JSON.stringify(environment), 'utf8');
  // Stands in for the maintenance worker, which sends approved payouts.
  const job = setInterval(() => void PayoutProcessingService.processApproved(), 500);
  try {
    const code = await runNewman(environmentFile);
    if (!COVERAGE) {
      const payouts = await prisma.driverPayout.findMany({
        where: { driverId: driver.driverId },
        orderBy: { requestedAt: 'asc' },
      });
      assert.deepEqual(
        payouts.map((payout) => payout.payoutStatus),
        ['FAILED', 'REJECTED', 'CANCELLED'],
      );
    }
    return code;
  } finally {
    clearInterval(job);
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
  .then(() => cleanup())
  .catch((err: unknown) => {
    console.error('Postman cleanup failed:', err);
    process.exitCode = 1;
  })
  .finally(() => process.exit());
