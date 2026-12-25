import './helpers/isolated-redis-db';
import './helpers/part19-env';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { config } from '../src/config';
import prisma from '../src/config/db';
import { EarningIntegrationService } from '../src/modules/earning/earning.integration.service';
import { EarningReconciliationService } from '../src/modules/earning/earning.reconciliation.service';
import { EarningService } from '../src/modules/earning/earning.service';
import {
  MOCK_PAYOUT_SIGNATURE_HEADER,
  mockPayoutGateway as provider,
} from '../src/modules/payout/gateway/mock-payout.gateway';
import { PayoutProcessingService } from '../src/modules/payout/payout.processing.service';
import { PayoutService } from '../src/modules/payout/payout.service';
import {
  RUN,
  refundRide,
  approveRequest,
  associate,
  availableEarning,
  call,
  expectStatus,
  key,
  ledgerBalance,
  makeAdmin,
  makeCustomer,
  makeDriver,
  makeManager,
  makeOperator,
  runSuite,
  seedPolicy,
  test,
  type ApiResult,
  type TestDriver,
} from './helpers/part19-fixtures';

type Mutable<T> = { -readonly [K in keyof T]: T[K] };
const flags = config.driverPayouts as Mutable<typeof config.driverPayouts>;
const earningFlags = config.driverEarnings as Mutable<typeof config.driverEarnings>;
const REASON = 'Checked against the bank statement';

/** A valid Portuguese IBAN for a made-up account number. */
const iban = (): string => {
  const account = Array.from({ length: 21 }, () => crypto.randomInt(10)).join('');
  const rest = [...`${account}252900`].reduce(
    (value, digit) => (value * 10 + Number(digit)) % 97,
    0,
  );
  return `PT${String(98 - rest).padStart(2, '0')}${account}`;
};

runSuite('Part 19 payouts test', async () => {
  const operatorA = await makeOperator('operator-a');
  const operatorB = await makeOperator('operator-b');
  await seedPolicy(operatorA.operatorId);
  await seedPolicy(operatorB.operatorId);
  const codes = [
    'admin:payout:view',
    'admin:payout:approve',
    'admin:payout:reject',
    'admin:payout:retry',
    'admin:payout:override',
    'admin:payout-destination:verify',
    'admin:approval:view',
    'admin:financial-adjustment:create',
    'admin:financial-adjustment:approve',
  ];
  const maker = await makeAdmin('maker', codes);
  const checker = await makeAdmin('checker', codes);
  const powerless = await makeAdmin('powerless', []);
  const customer = await makeCustomer('customer');

  const verifiedDestination = async (driver: TestDriver, account = iban()): Promise<string> => {
    const created = await call('POST', '/driver/payout-destinations', driver.token, {
      accountHolderName: 'Test Driver',
      iban: account,
    });
    expectStatus(created, 201);
    const { id } = created.body.data.destination;
    expectStatus(
      await call('POST', `/admin/payout-destinations/${id}/verify`, maker.token, {
        reason: REASON,
      }),
      200,
    );
    return id;
  };
  /** A Driver with a verified account and one available earning per amount. */
  const readyDriver = async (...amounts: number[]): Promise<TestDriver> => {
    const driver = await makeDriver(
      `d-${crypto.randomBytes(4).toString('hex')}`,
      operatorA.operatorId,
    );
    await verifiedDestination(driver);
    for (const amount of amounts)
      await availableEarning(driver.driverId, operatorA.operatorId, amount);
    return driver;
  };
  const ask = (driver: TestDriver, body: object = {}, headers = key()): Promise<ApiResult> =>
    call('POST', '/driver/payouts', driver.token, body, headers);
  const requested = async (driver: TestDriver, body: object = {}): Promise<string> => {
    const result = await ask(driver, body);
    expectStatus(result, 201);
    return result.body.data.payout.id;
  };
  const approvePayout = async (id: string): Promise<void> => {
    const result = await call('POST', `/admin/payouts/${id}/approve`, maker.token, {
      reason: REASON,
    });
    expectStatus(await approveRequest(result, checker), 200);
  };
  const approved = async (driver: TestDriver, body: object = {}): Promise<string> => {
    const id = await requested(driver, body);
    await approvePayout(id);
    return id;
  };
  const payoutOf = (id: string) => prisma.driverPayout.findUniqueOrThrow({ where: { id } });
  const summaryOf = async (driver: TestDriver) =>
    (await call('GET', '/driver/earnings/summary', driver.token)).body.data.summary;
  const eventsOf = async (aggregateId: string): Promise<string[]> =>
    (
      await prisma.outboxEvent.findMany({ where: { aggregateId }, orderBy: { occurredAt: 'asc' } })
    ).map((row) => row.eventName);
  const earningsOf = (driver: TestDriver) =>
    prisma.driverEarning.findMany({
      where: { driverId: driver.driverId },
      orderBy: { rideCompletedAt: 'asc' },
    });

  // ------------------------------------------------------------------------ destinations
  await test('a payout account is validated, encrypted, masked and never returned in full', async () => {
    const driver = await makeDriver('destination', operatorA.operatorId);
    const account = iban();
    const create = (body: object) =>
      call('POST', '/driver/payout-destinations', driver.token, {
        accountHolderName: 'Test Driver',
        ...body,
      });
    const wrong = account.slice(0, -1) + ((Number(account.slice(-1)) + 1) % 10);
    for (const bad of [
      { iban: wrong },
      { iban: 'PT50' },
      { iban: account, bic: 'X' },
      { iban: account, currency: 'USD' },
    ]) {
      const refused = await create(bad);
      assert.ok([400, 422].includes(refused.status), JSON.stringify(bad) + refused.text);
    }
    const created = await create({ iban: account.replace(/(.{4})/g, '$1 '), bic: 'cgdiptpl' });
    expectStatus(created, 201);
    assert.ok(!created.text.includes(account));
    assert.equal(created.body.data.destination.verificationStatus, 'PENDING_VERIFICATION');
    assert.ok(created.body.data.destination.maskedAccount.endsWith(account.slice(-4)));
    expectStatus(await create({ iban: account }), 409, 'PAYOUT_DESTINATION_DUPLICATE');
    const { id } = created.body.data.destination;
    const row = await prisma.driverPayoutDestination.findUniqueOrThrow({ where: { id } });
    assert.ok(!JSON.stringify(row).includes(account));
    for (const data of [{ accountHolderName: 'Someone Else' }, { accountLast4: '0000' }]) {
      // The trigger's message arrives either in the error itself (raw adapter error) or, when
      // Prisma maps restrict_violation to a foreign key error, only in the adapter's cause.
      await assert.rejects(
        () => prisma.driverPayoutDestination.update({ where: { id }, data }),
        (error: { message?: string; meta?: unknown }) =>
          /immutable/.test(`${error.message} ${JSON.stringify(error.meta)}`),
      );
    }
    const unchanged = await prisma.driverPayoutDestination.findUniqueOrThrow({ where: { id } });
    assert.equal(unchanged.accountHolderName, row.accountHolderName);
    assert.equal(unchanged.accountLast4, row.accountLast4);
    expectStatus(
      await call('POST', `/driver/payout-destinations/${id}/default`, driver.token),
      409,
      'PAYOUT_DESTINATION_NOT_VERIFIED',
    );
    const adminView = await call('GET', `/admin/payout-destinations/${id}`, maker.token);
    expectStatus(adminView, 200);
    assert.ok(!adminView.text.includes(account));
  });

  await test('administrators verify, suspend and reject; every change is kept in history', async () => {
    const driver = await makeDriver('decisions', operatorA.operatorId);
    const first = await verifiedDestination(driver);
    const second = await verifiedDestination(driver);
    const defaults = async () =>
      (await call('GET', '/driver/payout-destinations', driver.token)).body.data.destinations
        .filter((row: { isDefault: boolean }) => row.isDefault)
        .map((row: { id: string }) => row.id);
    assert.deepEqual(await defaults(), [first], 'the first verified account is the default');
    expectStatus(
      await call('POST', `/driver/payout-destinations/${second}/default`, driver.token),
      200,
    );
    assert.deepEqual(await defaults(), [second]);
    expectStatus(
      await call('POST', `/admin/payout-destinations/${second}/suspend`, maker.token, {
        reason: REASON,
      }),
      200,
    );
    assert.deepEqual(await defaults(), []);
    expectStatus(
      await call('POST', `/admin/payout-destinations/${second}/reject`, maker.token, {
        reason: REASON,
      }),
      200,
    );
    expectStatus(
      await call('POST', `/admin/payout-destinations/${second}/verify`, maker.token, {
        reason: REASON,
      }),
      409,
      'PAYOUT_DESTINATION_INVALID_TRANSITION',
    );
    expectStatus(await call('DELETE', `/driver/payout-destinations/${second}`, driver.token), 200);
    expectStatus(await call('DELETE', `/driver/payout-destinations/${second}`, driver.token), 404);
    const history = (await call('GET', `/admin/payout-destinations/${second}`, maker.token)).body
      .data.destination.history;
    assert.deepEqual(
      history.map((row: { action: string }) => row.action),
      ['CREATED', 'VERIFIED', 'MADE_DEFAULT', 'SUSPENDED', 'REJECTED', 'DEACTIVATED'],
    );
    const other = await makeDriver('stranger', operatorA.operatorId);
    expectStatus(await call('DELETE', `/driver/payout-destinations/${first}`, other.token), 404);
    expectStatus(await call('GET', '/admin/payout-destinations?status=VERIFIED', maker.token), 200);
    expectStatus(
      await call('POST', `/admin/payout-destinations/${first}/suspend`, powerless.token, {
        reason: REASON,
      }),
      403,
    );
  });

  // ---------------------------------------------------------------------------- requests
  await test('payouts are refused while disabled, not the platform’s duty, or without a provider', async () => {
    const driver = await readyDriver(10);
    flags.enabled = false;
    expectStatus(await ask(driver), 403, 'PAYOUT_DISABLED');
    flags.enabled = true;
    earningFlags.payoutResponsibility = 'OPERATOR';
    expectStatus(await ask(driver), 403, 'PAYOUT_NOT_PLATFORM_RESPONSIBILITY');
    earningFlags.payoutResponsibility = 'PLATFORM';
    flags.provider = 'NONE';
    expectStatus(await ask(driver), 503, 'PAYOUT_PROVIDER_UNAVAILABLE');
    flags.provider = 'MOCK';
  });

  await test('a request needs a key, a verified account, enough balance and the configured limits', async () => {
    const driver = await readyDriver(20);
    expectStatus(
      await call('POST', '/driver/payouts', driver.token, {}),
      400,
      'PAYOUT_IDEMPOTENCY_KEY_REQUIRED',
    );
    expectStatus(await ask(driver, { amount: '20.01' }), 409, 'PAYOUT_INSUFFICIENT_BALANCE');
    expectStatus(await ask(driver, { amount: '0.50' }), 422, 'PAYOUT_BELOW_MINIMUM');
    flags.maxAmount = 15;
    expectStatus(await ask(driver), 422, 'PAYOUT_ABOVE_MAXIMUM');
    flags.maxAmount = 1000;
    flags.partialPayoutsEnabled = false;
    expectStatus(await ask(driver, { amount: '10.00' }), 422, 'PAYOUT_PARTIAL_NOT_ENABLED');
    flags.partialPayoutsEnabled = true;
    for (const amount of ['-1', '0', '1.001', 'abc'])
      assert.ok([400, 422].includes((await ask(driver, { amount })).status), amount);

    const bare = await makeDriver('bare', operatorA.operatorId);
    await availableEarning(bare.driverId, operatorA.operatorId, 10);
    expectStatus(await ask(bare), 422, 'PAYOUT_DESTINATION_REQUIRED');
    const pending = await call('POST', '/driver/payout-destinations', bare.token, {
      accountHolderName: 'Test Driver',
      iban: iban(),
    });
    expectStatus(
      await ask(bare, { destinationId: pending.body.data.destination.id }),
      409,
      'PAYOUT_DESTINATION_NOT_VERIFIED',
    );
    const other = await prisma.driverPayoutDestination.findFirstOrThrow({
      where: { driverId: driver.driverId },
    });
    expectStatus(await ask(bare, { destinationId: other.id }), 404, 'PAYOUT_DESTINATION_NOT_FOUND');
    await prisma.driverProfile.update({
      where: { id: driver.driverId },
      data: { accountStatus: 'SUSPENDED' },
    });
    const refused = await ask(driver);
    assert.equal(refused.status, 403);
  });

  await test('a request reserves the money at once; the same key returns the same payout', async () => {
    const driver = await readyDriver(30, 20);
    const headers = key();
    const first = await ask(driver, { amount: '35.00' }, headers);
    expectStatus(first, 201);
    const { payout } = first.body.data;
    assert.equal(payout.payoutStatus, 'PENDING_REVIEW');
    assert.match(payout.payoutReference, /^PAY-/);
    const again = await ask(driver, { amount: '35.00' }, headers);
    expectStatus(again, 200);
    assert.equal(again.body.data.payout.id, payout.id);
    expectStatus(
      await ask(driver, { amount: '36.00' }, headers),
      409,
      'PAYOUT_IDEMPOTENCY_CONFLICT',
    );
    expectStatus(await ask(driver, { amount: '5.00' }), 409, 'PAYOUT_ALREADY_IN_PROGRESS');
    const summary = await summaryOf(driver);
    assert.equal(summary.availableBalance, '15.00');
    assert.equal(summary.reservedPayoutAmount, '35.00');
    const allocations = await prisma.driverPayoutAllocation.findMany({
      where: { payoutId: payout.id },
      orderBy: { amount: 'desc' },
    });
    assert.deepEqual(
      allocations.map((row) => row.amount.toFixed(2)),
      ['30.00', '5.00'],
      'oldest earning first',
    );
    assert.ok((await eventsOf(payout.id)).includes('payout.requested'));
  });

  await test('ten simultaneous requests never reserve more than the balance', async () => {
    const driver = await readyDriver(50);
    flags.maxOpenRequests = 10;
    const results = await Promise.all(
      Array.from({ length: 10 }, () => ask(driver, { amount: '20.00' })),
    );
    flags.maxOpenRequests = 1;
    assert.equal(results.filter((result) => result.status === 201).length, 2);
    assert.ok(
      results.every(
        (result) => result.status === 201 || result.body.code === 'PAYOUT_INSUFFICIENT_BALANCE',
      ),
    );
    const [earning] = await earningsOf(driver);
    assert.equal(earning.reservedAmount.toFixed(2), '40.00');
  });

  await test('earnings of different Operators are never paid together', async () => {
    const driver = await readyDriver(10);
    await prisma.driverOperatorAssociation.updateMany({
      where: { driverProfileId: driver.driverId },
      data: { status: 'TERMINATED' },
    });
    await associate(driver.driverId, operatorB.operatorId);
    await availableEarning(driver.driverId, operatorB.operatorId, 25);
    const ambiguous = await ask(driver);
    expectStatus(ambiguous, 422, 'PAYOUT_OPERATOR_CONTEXT_REQUIRED');
    const id = await requested(driver, { operatorId: operatorB.operatorId });
    const payout = await payoutOf(id);
    assert.equal(payout.requestedAmount.toFixed(2), '25.00');
    assert.equal(payout.operatorId, operatorB.operatorId);
  });

  await test('cancelling works only before submission, only when enabled, and returns the money', async () => {
    const driver = await readyDriver(12);
    const id = await requested(driver);
    flags.cancellationEnabled = false;
    expectStatus(
      await call('POST', `/driver/payouts/${id}/cancel`, driver.token),
      403,
      'PAYOUT_CANCELLATION_DISABLED',
    );
    flags.cancellationEnabled = true;
    const stranger = await makeDriver('canceller', operatorA.operatorId);
    expectStatus(await call('POST', `/driver/payouts/${id}/cancel`, stranger.token), 404);
    expectStatus(await call('POST', `/driver/payouts/${id}/cancel`, driver.token), 200);
    expectStatus(
      await call('POST', `/driver/payouts/${id}/cancel`, driver.token),
      409,
      'PAYOUT_NOT_CANCELLABLE',
    );
    assert.equal((await summaryOf(driver)).availableBalance, '12.00');
  });

  // ---------------------------------------------------------------------------- approval
  await test('approval takes two administrators; a rejection returns the money', async () => {
    const driver = await readyDriver(18);
    const id = await requested(driver);
    const request = await call('POST', `/admin/payouts/${id}/approve`, maker.token, {
      reason: REASON,
    });
    expectStatus(request, 202);
    const { approvalId, payloadHash } = request.body.data.approval;
    const self = await call('POST', `/admin/approvals/${approvalId}/approve`, maker.token, {
      expectedPayloadHash: payloadHash,
    });
    assert.ok(self.status >= 400);
    assert.equal((await payoutOf(id)).payoutStatus, 'PENDING_REVIEW');
    expectStatus(
      await call('POST', `/admin/payouts/${id}/reject`, maker.token, { reason: REASON }),
      200,
    );
    assert.equal((await payoutOf(id)).payoutStatus, 'REJECTED');
    assert.equal((await summaryOf(driver)).availableBalance, '18.00');
    const late = await call('POST', `/admin/approvals/${approvalId}/approve`, checker.token, {
      expectedPayloadHash: payloadHash,
    });
    assert.ok(late.status >= 400, 'a stale approval does nothing');
    assert.equal((await payoutOf(id)).payoutStatus, 'REJECTED');
    assert.ok((await eventsOf(id)).includes('payout.rejected'));
    expectStatus(
      await call('POST', `/admin/payouts/${id}/approve`, maker.token, { reason: REASON }),
      409,
      'PAYOUT_INVALID_TRANSITION',
    );
  });

  await test('threshold and automatic modes approve without a person only within their rule', async () => {
    flags.approvalMode = 'THRESHOLD';
    flags.autoApprovalMaxAmount = 20;
    assert.equal((await payoutOf(await requested(await readyDriver(20)))).payoutStatus, 'APPROVED');
    assert.equal(
      (await payoutOf(await requested(await readyDriver(20.8)))).payoutStatus,
      'PENDING_REVIEW',
    );
    flags.approvalMode = 'AUTOMATIC';
    assert.equal((await payoutOf(await requested(await readyDriver(48)))).payoutStatus, 'APPROVED');
    flags.approvalMode = 'ADMIN';
  });

  await test('the optional Operator review comes first, is scoped, and does not replace the administrator', async () => {
    const reviewer = await makeManager('reviewer', operatorA.operatorId, [
      'PAYOUT_VIEW',
      'PAYOUT_REVIEW',
    ]);
    const viewer = await makeManager('viewer', operatorA.operatorId, ['PAYOUT_VIEW']);
    const driver = await readyDriver(22);
    flags.operatorReviewEnabled = true;
    const id = await requested(driver);
    const review = (token: string, decision = 'APPROVE') =>
      call('POST', `/operator/driver-payouts/${id}/review`, token, { decision, reason: REASON });
    expectStatus(
      await call('POST', `/admin/payouts/${id}/approve`, maker.token, { reason: REASON }),
      409,
      'PAYOUT_OPERATOR_REVIEW_PENDING',
    );
    expectStatus(await review(viewer.token), 403);
    expectStatus(await review(operatorB.token), 404);
    expectStatus(await review(reviewer.token), 200);
    assert.equal((await payoutOf(id)).payoutStatus, 'PENDING_REVIEW');
    expectStatus(await review(operatorA.token), 409);
    await approvePayout(id);
    assert.equal((await payoutOf(id)).payoutStatus, 'APPROVED');
    flags.operatorReviewEnabled = false;
    expectStatus(await review(operatorA.token), 403, 'PAYOUT_OPERATOR_REVIEW_DISABLED');
    expectStatus(await call('GET', `/operator/driver-payouts/${id}`, viewer.token), 200);
    expectStatus(await call('GET', `/operator/driver-payouts/${id}`, operatorB.token), 404);
    const list = await call('GET', '/operator/driver-payouts?limit=100', operatorA.token);
    assert.ok(
      list.body.data.payouts.every(
        (row: { operatorId: string }) => row.operatorId === operatorA.operatorId,
      ),
    );
  });

  // -------------------------------------------------------------------------- processing
  await test('a successful payout is sent once, settles the earnings and posts a balanced journal', async () => {
    const driver = await readyDriver(30, 20);
    const id = await approved(driver, { amount: '40.00' });
    const before = provider.sentCount();
    await Promise.all([1, 2, 3, 4].map(() => PayoutProcessingService.submit(id)));
    assert.equal(provider.sentCount(), before + 1);
    const payout = await payoutOf(id);
    assert.equal(payout.payoutStatus, 'SUCCEEDED');
    assert.equal(payout.paidAmount.toFixed(2), '40.00');
    assert.ok(payout.providerReference);
    const [first, second] = await earningsOf(driver);
    assert.equal(first.earningStatus, 'PAID');
    assert.equal(second.earningStatus, 'PARTIALLY_PAID');
    assert.equal(await ledgerBalance('DRIVER_PAYABLE', [id]), '-40');
    assert.equal(await ledgerBalance('DRIVER_PAYOUT_CLEARING', [id]), '40');
    const summary = await summaryOf(driver);
    assert.equal(summary.availableBalance, '10.00');
    assert.equal(summary.paidEarnings, '40.00');
    assert.deepEqual(await eventsOf(id), [
      'payout.requested',
      'payout.approved',
      'payout.succeeded',
    ]);
    assert.equal(await prisma.wallet.count({ where: { userId: driver.user.id } }), 0);
  });

  await test('a confirmed failure returns the money, and a retry reuses the same payout and reference', async () => {
    const driver = await readyDriver(24);
    const id = await approved(driver);
    provider.queue('FAILED');
    await PayoutProcessingService.submit(id);
    const failed = await payoutOf(id);
    assert.equal(failed.payoutStatus, 'FAILED');
    assert.equal(failed.failureCode, 'ACCOUNT_REJECTED');
    assert.equal((await summaryOf(driver)).availableBalance, '24.00');
    assert.equal(await ledgerBalance('DRIVER_PAYABLE', [id]), '0');
    const retried = await call('POST', `/admin/payouts/${id}/retry`, maker.token, {
      reason: REASON,
    });
    expectStatus(retried, 200);
    assert.equal(retried.body.data.payout.payoutStatus, 'SUCCEEDED');
    const attempts = await prisma.driverPayoutAttempt.findMany({
      where: { payoutId: id },
      orderBy: { attemptNumber: 'asc' },
    });
    assert.deepEqual(
      attempts.map((row) => row.status),
      ['FAILED', 'SUCCEEDED'],
    );
    assert.equal(new Set(attempts.map((row) => row.idempotencyKey)).size, 1);
    expectStatus(
      await call('POST', `/admin/payouts/${id}/retry`, maker.token, { reason: REASON }),
      409,
      'PAYOUT_NOT_RETRYABLE',
    );
  });

  await test('a failed payout cannot be retried with money that was already paid another way', async () => {
    const driver = await readyDriver(24);
    const id = await approved(driver);
    provider.queue('FAILED');
    await PayoutProcessingService.submit(id);
    const second = await approved(driver);
    await PayoutProcessingService.submit(second);
    expectStatus(
      await call('POST', `/admin/payouts/${id}/retry`, maker.token, { reason: REASON }),
      409,
      'PAYOUT_INSUFFICIENT_BALANCE',
    );
    assert.equal((await payoutOf(id)).payoutStatus, 'FAILED');
  });

  await test('a timeout is REQUIRES_REVIEW, never FAILED: money stays reserved and is never sent twice', async () => {
    const driver = await readyDriver(26);
    const id = await approved(driver);
    const before = provider.sentCount();
    provider.queue('TIMEOUT');
    await PayoutProcessingService.submit(id);
    assert.equal((await payoutOf(id)).payoutStatus, 'REQUIRES_REVIEW');
    const summary = await summaryOf(driver);
    assert.equal(summary.availableBalance, '0.00');
    assert.equal(summary.processingPayoutAmount, '26.00');
    expectStatus(
      await call('POST', `/driver/payouts/${id}/cancel`, driver.token),
      409,
      'PAYOUT_NOT_CANCELLABLE',
    );
    expectStatus(
      await call('POST', `/admin/payouts/${id}/reject`, maker.token, { reason: REASON }),
      409,
      'PAYOUT_INVALID_TRANSITION',
    );
    const retried = await call('POST', `/admin/payouts/${id}/retry`, maker.token, {
      reason: REASON,
    });
    assert.equal(
      retried.body.data.payout.payoutStatus,
      'SUCCEEDED',
      'the provider had completed it',
    );
    assert.equal(provider.sentCount(), before + 1);
  });

  await test('a provider that never answers is cut off by the configured timeout', async () => {
    const driver = await readyDriver(26);
    const id = await approved(driver);
    const original = provider.createTransfer.bind(provider);
    flags.providerTimeoutMs = 50;
    provider.createTransfer = () => new Promise(() => undefined);
    await PayoutProcessingService.submit(id);
    provider.createTransfer = original;
    flags.providerTimeoutMs = 15_000;
    assert.equal((await payoutOf(id)).payoutStatus, 'REQUIRES_REVIEW');
  });

  await test('a transfer the provider never received is sent again only after it confirms that', async () => {
    const driver = await readyDriver(26);
    const id = await approved(driver);
    const before = provider.sentCount();
    provider.queue('LOST');
    await PayoutProcessingService.submit(id);
    assert.equal((await payoutOf(id)).payoutStatus, 'REQUIRES_REVIEW');
    assert.equal(provider.sentCount(), before);
    const retried = await Promise.all(
      [1, 2, 3].map(() =>
        call('POST', `/admin/payouts/${id}/retry`, maker.token, { reason: REASON }),
      ),
    );
    assert.ok(retried.some((result) => result.status === 200));
    assert.equal((await payoutOf(id)).payoutStatus, 'SUCCEEDED');
    assert.equal(provider.sentCount(), before + 1);
    assert.equal(await prisma.ledgerTransaction.count({ where: { sourceId: id } }), 1);
  });

  await test('an uncertain payout is not sent again to an account or a Driver that may not be paid', async () => {
    const driver = await readyDriver(26);
    const id = await approved(driver);
    const before = provider.sentCount();
    provider.queue('LOST');
    await PayoutProcessingService.submit(id);
    const retry = () => call('POST', `/admin/payouts/${id}/retry`, maker.token, { reason: REASON });
    const account = (await payoutOf(id)).payoutDestinationId;
    const decide = async (action: string): Promise<void> =>
      expectStatus(
        await call('POST', `/admin/payout-destinations/${account}/${action}`, maker.token, {
          reason: REASON,
        }),
        200,
      );
    await decide('suspend');
    expectStatus(await retry(), 409, 'PAYOUT_NOT_RETRYABLE');
    await decide('verify');
    const profile = { where: { id: driver.driverId } };
    await prisma.driverProfile.update({ ...profile, data: { accountStatus: 'SUSPENDED' } });
    expectStatus(await retry(), 409, 'PAYOUT_NOT_RETRYABLE');
    assert.equal((await payoutOf(id)).payoutStatus, 'REQUIRES_REVIEW');
    assert.equal(provider.sentCount(), before, 'nothing was sent');
    await prisma.driverProfile.update({ ...profile, data: { accountStatus: 'ACTIVE' } });
    expectStatus(await retry(), 200);
    assert.equal((await payoutOf(id)).payoutStatus, 'SUCCEEDED');
  });

  await test('the reconciliation job settles pending transfers and escalates the ones left unanswered', async () => {
    const old = { processedAt: new Date(Date.now() - 5 * 60_000) };
    const driver = await readyDriver(14);
    const id = await approved(driver);
    provider.queue('PENDING');
    await PayoutProcessingService.submit(id);
    assert.equal((await payoutOf(id)).payoutStatus, 'PROCESSING');
    await prisma.driverPayout.update({ where: { id }, data: old });
    await PayoutProcessingService.reconcileInFlight();
    assert.equal((await payoutOf(id)).payoutStatus, 'PROCESSING', 'still pending, not yet overdue');
    provider.settle((await payoutOf(id)).payoutReference, 'SUCCEEDED');
    await PayoutProcessingService.reconcileInFlight();
    assert.equal((await payoutOf(id)).payoutStatus, 'SUCCEEDED');

    const silent = await approved(await readyDriver(14));
    provider.queue('PENDING');
    await PayoutProcessingService.submit(silent);
    await prisma.driverPayout.update({
      where: { id: silent },
      data: { processedAt: new Date(Date.now() - 86_400_000) },
    });
    await PayoutProcessingService.reconcileInFlight();
    assert.equal((await payoutOf(silent)).payoutStatus, 'REQUIRES_REVIEW');
    await EarningReconciliationService.run();
    assert.equal(
      await prisma.driverFinanceReconciliationRecord.count({
        where: { subjectId: silent, check: 'UNCERTAIN_PAYOUT', status: 'OPEN' },
      }),
      1,
    );
  });

  // ---------------------------------------------------------------------------- webhooks
  await test('only a signed webhook counts, once, and a wrong amount goes to review', async () => {
    const send = (body: object, secret = flags.webhookSecret!) => {
      const raw = JSON.stringify(body);
      return call('POST', '/webhooks/payouts/mock', undefined, raw, {
        'content-type': 'application/json',
        [MOCK_PAYOUT_SIGNATURE_HEADER]: crypto
          .createHmac('sha256', secret)
          .update(raw)
          .digest('hex'),
      });
    };
    const inFlight = async (): Promise<{ id: string; reference: string }> => {
      const id = await approved(await readyDriver(33));
      provider.queue('PENDING');
      await PayoutProcessingService.submit(id);
      return { id, reference: (await payoutOf(id)).payoutReference };
    };
    const { id, reference } = await inFlight();
    const event = {
      eventId: `${RUN}-1`,
      eventType: 'transfer.paid',
      idempotencyKey: reference,
      status: 'SUCCEEDED',
      amount: '33.00',
    };
    expectStatus(await send(event, 'wrong-secret'), 401, 'PAYOUT_WEBHOOK_INVALID');
    assert.equal((await payoutOf(id)).payoutStatus, 'PROCESSING');
    const results = await Promise.all([send(event), send(event), send(event)]);
    results.forEach((result) => expectStatus(result, 200));
    assert.equal(results.filter((result) => result.body.data.duplicate === false).length, 1);
    assert.equal((await payoutOf(id)).payoutStatus, 'SUCCEEDED');
    assert.equal(await prisma.ledgerTransaction.count({ where: { sourceId: id } }), 1);
    // A later contradiction moves nothing and is flagged for a person.
    expectStatus(await send({ ...event, eventId: `${RUN}-2`, status: 'FAILED' }), 200);
    const flagged = await payoutOf(id);
    assert.equal(flagged.payoutStatus, 'SUCCEEDED');
    assert.equal(flagged.reviewReason, 'PROVIDER_REPORTED_FAILED');

    const wrong = await inFlight();
    expectStatus(
      await send({
        ...event,
        eventId: `${RUN}-3`,
        idempotencyKey: wrong.reference,
        amount: '32.00',
      }),
      200,
    );
    assert.equal((await payoutOf(wrong.id)).payoutStatus, 'REQUIRES_REVIEW');
    expectStatus(await call('POST', '/webhooks/payouts/unknown', undefined, {}), 503);
  });

  // --------------------------------------------------------------------------- overrides
  const override = async (id: string, outcome: string): Promise<void> => {
    const result = await call('POST', `/admin/payouts/${id}/override`, maker.token, {
      outcome,
      reason: REASON,
      evidenceReference: 'BANK-CASE-1001',
    });
    expectStatus(await approveRequest(result, checker), 200);
  };

  await test('an uncertain payout can be settled either way by two administrators with evidence', async () => {
    for (const outcome of ['SUCCEEDED', 'FAILED']) {
      const driver = await readyDriver(17);
      const id = await approved(driver);
      const bad = await call('POST', `/admin/payouts/${id}/override`, maker.token, {
        outcome,
        reason: REASON,
        evidenceReference: 'BANK-1',
      });
      expectStatus(bad, 409, 'PAYOUT_OVERRIDE_INVALID');
      provider.queue('TIMEOUT');
      await PayoutProcessingService.submit(id);
      await override(id, outcome);
      assert.equal((await payoutOf(id)).payoutStatus, outcome);
      assert.equal(
        (await summaryOf(driver)).availableBalance,
        outcome === 'FAILED' ? '17.00' : '0.00',
      );
      assert.equal(await ledgerBalance('DRIVER_PAYABLE', [id]), outcome === 'FAILED' ? '0' : '-17');
    }
  });

  await test('a transfer the bank returned is reversed in the ledger and owed again, but not retried', async () => {
    const driver = await readyDriver(19);
    const id = await approved(driver);
    await PayoutProcessingService.submit(id);
    await override(id, 'FAILED');
    const payout = await payoutOf(id);
    assert.equal(payout.payoutStatus, 'FAILED');
    assert.equal(payout.paidAmount.toFixed(2), '0.00');
    const [earning] = await earningsOf(driver);
    assert.equal(earning.earningStatus, 'AVAILABLE');
    assert.equal((await summaryOf(driver)).availableBalance, '19.00');
    const entries = await prisma.ledgerTransaction.findMany({
      where: { OR: [{ sourceId: id }, { reversalOf: { sourceId: id } }] },
    });
    assert.equal(entries.length, 2);
    expectStatus(
      await call('POST', `/admin/payouts/${id}/retry`, maker.token, { reason: REASON }),
      409,
      'PAYOUT_NOT_RETRYABLE',
    );
    const next = await approved(driver);
    await PayoutProcessingService.submit(next);
    assert.equal((await payoutOf(next)).payoutStatus, 'SUCCEEDED');
  });

  // ------------------------------------------------------------- changes around a payout
  await test('money refunded after a payout is a debt that the next payout recovers', async () => {
    const driver = await readyDriver(40);
    await PayoutProcessingService.submit(await approved(driver));
    const [paid] = await earningsOf(driver);
    await refundRide(paid.rideId, `${RUN}-debt`, '25.00');
    assert.equal((await summaryOf(driver)).availableBalance, '-20.00');
    expectStatus(await ask(driver), 409, 'PAYOUT_INSUFFICIENT_BALANCE');
    await availableEarning(driver.driverId, operatorA.operatorId, 60);
    const id = await approved(driver);
    assert.equal((await payoutOf(id)).requestedAmount.toFixed(2), '40.00');
    await PayoutProcessingService.submit(id);
    assert.equal((await summaryOf(driver)).availableBalance, '0.00');
    assert.ok((await earningsOf(driver)).every((earning) => earning.earningStatus === 'PAID'));
  });

  await test('an approved payout is not sent once its earning, Driver or account changed', async () => {
    const reduced = await readyDriver(40);
    const first = await approved(reduced);
    const [earning] = await earningsOf(reduced);
    await refundRide(earning.rideId, `${RUN}-late`, '50.00');
    await PayoutProcessingService.submit(first);
    assert.equal((await payoutOf(first)).payoutStatus, 'PENDING_REVIEW');
    assert.equal((await payoutOf(first)).reviewReason, 'EARNING_CHANGED_AFTER_RESERVATION');
    expectStatus(
      await call('POST', `/admin/payouts/${first}/approve`, maker.token, { reason: REASON }),
      409,
    );
    expectStatus(
      await call('POST', `/admin/payouts/${first}/reject`, maker.token, { reason: REASON }),
      200,
    );

    const suspended = await readyDriver(40);
    const second = await approved(suspended);
    await prisma.driverProfile.update({
      where: { id: suspended.driverId },
      data: { accountStatus: 'SUSPENDED' },
    });
    await EarningIntegrationService.onDriverAccountStatusChanged({ driverId: suspended.driverId });
    assert.equal((await payoutOf(second)).payoutStatus, 'PENDING_REVIEW');
    expectStatus(
      await call('POST', `/admin/payouts/${second}/approve`, maker.token, { reason: REASON }),
      403,
      'PAYOUT_DRIVER_NOT_ELIGIBLE',
    );

    const moved = await readyDriver(40);
    const third = await approved(moved);
    const { payoutDestinationId } = await payoutOf(third);
    expectStatus(
      await call('DELETE', `/driver/payout-destinations/${payoutDestinationId}`, moved.token),
      409,
      'PAYOUT_DESTINATION_IN_USE',
    );
    expectStatus(
      await call('POST', `/admin/payout-destinations/${payoutDestinationId}/suspend`, maker.token, {
        reason: REASON,
      }),
      200,
    );
    await PayoutProcessingService.submit(third);
    assert.equal((await payoutOf(third)).payoutStatus, 'PENDING_REVIEW');
  });

  await test('a reserved earning cannot be put on hold; a held one cannot be paid', async () => {
    const driver = await readyDriver(10);
    const [earning] = await earningsOf(driver);
    const hold = () =>
      EarningService.hold(earning.id, { userId: maker.user.id, role: 'ADMIN' }, REASON, () =>
        Promise.resolve(),
      );
    const id = await requested(driver);
    await assert.rejects(hold, { code: 'EARNING_NOT_HOLDABLE' });
    expectStatus(await call('POST', `/driver/payouts/${id}/cancel`, driver.token), 200);
    await hold();
    expectStatus(await ask(driver), 409, 'PAYOUT_INSUFFICIENT_BALANCE');
  });

  await test('stale reservations of finished payouts are released, and only those', async () => {
    const driver = await readyDriver(10);
    const id = await requested(driver);
    assert.equal(await PayoutService.recoverStaleReservations(), 0);
    await prisma.driverPayout.update({ where: { id }, data: { payoutStatus: 'CANCELLED' } });
    assert.equal(await PayoutService.recoverStaleReservations(), 1);
    assert.equal(await PayoutService.recoverStaleReservations(), 0);
    assert.equal((await summaryOf(driver)).availableBalance, '10.00');
  });

  // ------------------------------------------------------------------------- history, access
  await test('Drivers see only their own payouts, masked; administrators see attempts and history', async () => {
    const driver = await readyDriver(11);
    const id = await approved(driver);
    assert.ok(
      (await PayoutProcessingService.processApproved()) >= 1,
      'the job sends approved payouts',
    );
    const list = await call('GET', '/driver/payouts?status=SUCCEEDED', driver.token);
    expectStatus(list, 200);
    assert.equal(list.body.data.payouts.length, 1);
    const detail = await call('GET', `/driver/payouts/${id}`, driver.token);
    expectStatus(detail, 200);
    assert.match(detail.body.data.payout.destination.maskedAccount, /\*\*/);
    assert.equal(detail.body.data.payout.earnings.length, 1);
    const stranger = await makeDriver('reader', operatorA.operatorId);
    expectStatus(
      await call('GET', `/driver/payouts/${id}`, stranger.token),
      404,
      'PAYOUT_NOT_FOUND',
    );
    const admin = await call('GET', `/admin/payouts/${id}`, maker.token);
    expectStatus(admin, 200);
    assert.equal(admin.body.data.payout.attempts.length, 1);
    assert.ok(admin.body.data.payout.history.length >= 5);
    expectStatus(await call('GET', `/admin/payouts?driverId=${driver.driverId}`, maker.token), 200);
    await assert.rejects(() =>
      prisma.driverPayoutHistory.updateMany({ where: { payoutId: id }, data: { action: 'X' } }),
    );
  });

  await test('every payout route refuses the wrong role and the missing permission', async () => {
    for (const path of [
      '/driver/payouts',
      '/driver/payout-destinations',
      '/operator/driver-payouts',
      '/admin/payouts',
      '/admin/payout-destinations',
    ]) {
      expectStatus(await call('GET', path), 401);
      expectStatus(await call('GET', path, customer.token), 403);
    }
    expectStatus(await call('GET', '/admin/payouts', powerless.token), 403);
    for (const action of ['approve', 'reject', 'retry', 'override']) {
      expectStatus(
        await call('POST', `/admin/payouts/any/${action}`, powerless.token, { reason: REASON }),
        403,
      );
    }
  });

  await test('after everything, reconciliation finds no money that disagrees', async () => {
    await EarningReconciliationService.run();
    const open = await prisma.driverFinanceReconciliationRecord.findMany({
      where: {
        status: { not: 'RESOLVED' },
        check: { notIn: ['UNCERTAIN_PAYOUT', 'REFUND_REVIEW_REQUIRED'] },
      },
    });
    assert.deepEqual(
      open.map((row) => [row.check, row.subjectType, row.expectedValue, row.actualValue]),
      [],
    );
  });
});
