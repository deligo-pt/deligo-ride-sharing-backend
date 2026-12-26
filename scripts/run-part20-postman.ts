/**
 * Runs the Part 20 Operator Revenue & Settlement folder of the unified Postman collection with
 * Newman against an in-process API, a local throwaway database and the mock settlement provider.
 *
 * Run: `npm run test:postman:part20`.
 */
import './helpers/isolated-redis-db';
import './helpers/part20-env';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import prisma from '../src/config/db';
import { mockSettlementGateway } from '../src/modules/operator-finance/gateway/settlement.gateway.registry';
import { OperatorSettlementProcessingService } from '../src/modules/operator-finance/settlement.processing.service';
import { RUN, cleanup, makeAdmin, makeManager, serverUrl, start } from './helpers/part19-fixtures';
import {
  availableRevenue,
  makeFleet,
  makeOperator,
  removeFinance,
} from './helpers/part20-fixtures';

const ROOT = path.resolve(__dirname, '..');
const POSTMAN = path.join(ROOT, 'postman');
const COLLECTION = path.join(POSTMAN, 'DeliGo Ride-Sharing API.postman_collection.json');
const ENVIRONMENT = path.join(POSTMAN, 'DeliGo-TVDE-Local.postman_environment.json');
const FOLDER = '20 - Part 20 Operator Revenue & Settlement';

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
  const fleet = await makeFleet('postman');
  await availableRevenue(fleet, 40);
  await availableRevenue(fleet, 60);
  const newOperator = await makeOperator('postman-new');
  const manager = await makeManager('postman', fleet.operatorId, [
    'OPERATOR_FINANCE_VIEW',
    'OPERATOR_SETTLEMENT_VIEW',
    'EARNING_VIEW',
  ]);
  const admin = await makeAdmin('postman-admin', [
    'admin:operator-finance:view',
    'admin:operator-agreement:manage',
    'admin:operator-hold:create',
    'admin:operator-hold:release',
    'admin:financial-adjustment:create',
    'admin:settlement:view',
    'admin:settlement:approve',
    'admin:settlement:reject',
    'admin:settlement:retry',
    'admin:settlement-config:manage',
    'admin:settlement-destination:verify',
  ]);
  const checker = await makeAdmin('postman-checker', [
    'admin:approval:view',
    'admin:operator-agreement:approve',
    'admin:operator-hold:release',
    'admin:financial-adjustment:approve',
    'admin:settlement:approve',
  ]);
  setEnv('part20OperatorToken', fleet.token);
  setEnv('part20ManagerToken', manager.token);
  setEnv('part20AdminToken', admin.token);
  setEnv('part20CheckerToken', checker.token);
  setEnv('part20OperatorId', fleet.operatorId);
  setEnv('part20NewOperatorId', newOperator.operatorId);
  setEnv('part20Run', RUN);
  // Gives every request its own client address, so rate limits do not hide the real answers.
  setEnv('fullE2E', 'true');
  setEnv('baseUrl', `${serverUrl()}/api/v1`);
  setEnv('serverUrl', serverUrl());

  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'deligo-part20-postman-'));
  const environmentFile = path.join(directory, 'environment.json');
  fs.writeFileSync(environmentFile, JSON.stringify(environment), 'utf8');
  // The first transfer fails, so the folder can show a retry.
  mockSettlementGateway.queue('FAILED');
  // Stands in for the maintenance worker, which sends approved settlements.
  const job = setInterval(() => void OperatorSettlementProcessingService.processApproved(), 500);
  try {
    const code = await runNewman(environmentFile);
    const settlements = await prisma.operatorSettlement.findMany({
      where: { operatorId: fleet.operatorId },
      orderBy: { requestedAt: 'asc' },
    });
    assert.deepEqual(
      settlements.map((row) => [row.settlementStatus, row.settlementAmount.toFixed(2)]),
      [
        ['CANCELLED', '20.00'],
        ['REJECTED', '20.00'],
        ['SUCCEEDED', '105.00'],
      ],
    );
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
  .then(() => removeFinance())
  .then(() => cleanup())
  .catch((err: unknown) => {
    console.error('Postman cleanup failed:', err);
    process.exitCode = 1;
  })
  .finally(() => process.exit());
