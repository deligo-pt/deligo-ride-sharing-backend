import './helpers/isolated-redis-db';
import './helpers/part20-env';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { FleetManagerPermission } from '@prisma/client';
import prisma from '../src/config/db';
import { relayOutboxEvents } from '../src/modules/events/outbox.relay';
import { registerDomainEventSubscribers } from '../src/modules/events/subscribers';
import { lastClosedPeriod } from '../src/modules/operator-finance/configuration.service';
import {
  MOCK_SETTLEMENT_SIGNATURE_HEADER,
  mockSettlementGateway as provider,
} from '../src/modules/operator-finance/gateway/settlement.gateway.registry';
import { OperatorImpactService } from '../src/modules/operator-finance/impact.service';
import { OperatorFinanceMaintenanceService } from '../src/modules/operator-finance/operator-finance.maintenance.service';
import { OperatorFinanceReconciliationService } from '../src/modules/operator-finance/operator-finance.reconciliation.service';
import { OperatorRevenueService } from '../src/modules/operator-finance/revenue.service';
import { OperatorSettlementProcessingService as Processing } from '../src/modules/operator-finance/settlement.processing.service';
import { OperatorSettlementScheduleService as Schedule } from '../src/modules/operator-finance/settlement.schedule.service';
import { SYSTEM_ACTOR } from '../src/modules/earning/earning.state';
import { OperatorSettlementService } from '../src/modules/operator-finance/settlement.service';
import {
  RUN,
  approveRequest,
  call,
  expectStatus,
  key,
  ledgerBalance,
  makeAdmin,
  makeCustomer,
  makeManager,
  makeRide,
  makeSuperAdmin,
  test,
  type Account,
  type ApiResult,
} from './helpers/part19-fixtures';
import {
  DAY,
  REASON,
  availableRevenue,
  confirmedRevenue,
  eventsOf,
  financeFlags,
  iban,
  makeFleet,
  notified,
  reloadRevenue,
  runPart20Suite,
  seedConfiguration,
  settlementFlags,
  withFlags,
  type Fleet,
} from './helpers/part20-fixtures';

runPart20Suite('Part 20 settlements test', async () => {
  const codes = [
    'admin:operator-finance:view',
    'admin:settlement:view',
    'admin:settlement:approve',
    'admin:settlement:reject',
    'admin:settlement:retry',
    'admin:settlement-config:manage',
    'admin:settlement-destination:verify',
    'admin:operator-hold:create',
    'admin:operator-hold:release',
    'admin:operator-agreement:manage',
    'admin:financial-adjustment:create',
    'admin:financial-adjustment:approve',
    'admin:approval:view',
  ];
  const maker = await makeAdmin('maker', codes);
  const checker = await makeAdmin('checker', codes);
  const powerless = await makeAdmin('powerless', []);
  const superAdmin = await makeSuperAdmin('super');
  const customer = await makeCustomer('customer');

  const addDestination = async (fleet: Fleet, account = iban()): Promise<string> => {
    const created = await call('POST', '/operator/finance/destinations', fleet.token, {
      accountHolderName: 'Test Operator Lda',
      legalEntityName: 'Test Operator Lda',
      iban: account,
    });
    expectStatus(created, 201);
    return created.body.data.destination.id;
  };
  const decide = (id: string, action: string, token = maker.token): Promise<ApiResult> =>
    call('POST', `/admin/operator-settlement-destinations/${id}/${action}`, token, {
      reason: REASON,
    });
  const verifiedDestination = async (fleet: Fleet, account = iban()): Promise<string> => {
    const id = await addDestination(fleet, account);
    expectStatus(await decide(id, 'verify'), 200);
    return id;
  };
  const patchDestination = (fleet: Fleet, id: string, body: object): Promise<ApiResult> =>
    call('PATCH', `/operator/finance/destinations/${id}`, fleet.token, body);
  /** An Operator that can be settled, with one available revenue per amount, oldest first. */
  const readyFleet = async (...amounts: number[]): Promise<Fleet> => {
    const fleet = await makeFleet(`f-${crypto.randomBytes(4).toString('hex')}`);
    await seedConfiguration(fleet.operatorId);
    await verifiedDestination(fleet);
    for (const [index, amount] of amounts.entries()) {
      await availableRevenue(
        fleet,
        amount,
        new Date(Date.now() - (amounts.length - index) * 3_600_000),
      );
    }
    return fleet;
  };
  const ask = (fleet: Fleet, body: object = {}, headers = key()): Promise<ApiResult> =>
    call('POST', '/operator/finance/settlements', fleet.token, body, headers);
  const requested = async (fleet: Fleet, body: object = {}): Promise<string> => {
    const result = await ask(fleet, body);
    expectStatus(result, 201);
    return result.body.data.settlement.id;
  };
  const askApproval = (id: string, token = maker.token): Promise<ApiResult> =>
    call('POST', `/admin/operator-settlements/${id}/approve`, token, { reason: REASON });
  const approve = async (id: string): Promise<void> =>
    expectStatus(await approveRequest(await askApproval(id), checker), 200);
  const approved = async (fleet: Fleet, body: object = {}): Promise<string> => {
    const id = await requested(fleet, body);
    await approve(id);
    return id;
  };
  const retry = (id: string): Promise<ApiResult> =>
    call('POST', `/admin/operator-settlements/${id}/retry`, maker.token, { reason: REASON });
  const settlementOf = (id: string) =>
    prisma.operatorSettlement.findUniqueOrThrow({ where: { id } });
  const statusOf = async (id: string): Promise<string> => (await settlementOf(id)).settlementStatus;
  const summaryOf = async (account: Account) =>
    (await call('GET', '/operator/finance/summary', account.token)).body.data.summary;
  const revenuesOf = (fleet: Fleet) =>
    prisma.operatorRevenue.findMany({
      where: { operatorId: fleet.operatorId },
      orderBy: { rideCompletedAt: 'asc' },
    });
  const allocationsOf = async (settlementId: string): Promise<string[]> =>
    (await prisma.operatorSettlementAllocation.findMany({ where: { settlementId } })).map(
      (row) => row.status,
    );
  const cancel = (fleet: Fleet, id: string): Promise<ApiResult> =>
    call('POST', `/operator/finance/settlements/${id}/cancel`, fleet.token);
  const configure = (operatorId: string, body: object, token = maker.token): Promise<ApiResult> =>
    call('PUT', `/admin/operators/${operatorId}/finance/settlement-configuration`, token, {
      settlementFrequency: 'WEEKLY',
      settlementDay: 1,
      minimumSettlementAmount: '10.00',
      automaticSettlement: true,
      approvalRequired: true,
      reason: REASON,
      ...body,
    });

  // ----------------------------------------------------------------------- destinations (§15)
  await test('a settlement account is validated, encrypted, masked and never returned in full', async () => {
    const fleet = await makeFleet('destination');
    const account = iban();
    const wrong = account.slice(0, -1) + ((Number(account.slice(-1)) + 1) % 10);
    for (const body of [
      { iban: wrong },
      { iban: account, bic: 'NOPE' },
      { iban: account, verificationStatus: 'VERIFIED' },
      { iban: account, currency: 'USD' },
    ]) {
      const result = await call('POST', '/operator/finance/destinations', fleet.token, {
        accountHolderName: 'Test Operator Lda',
        ...body,
      });
      expectStatus(result, 422);
    }
    const id = await addDestination(fleet, account);
    expectStatus(
      await call('POST', '/operator/finance/destinations', fleet.token, {
        accountHolderName: 'Test Operator Lda',
        iban: account,
      }),
      409,
      'OPERATOR_DESTINATION_DUPLICATE',
    );
    const list = await call('GET', '/operator/finance/destinations', fleet.token);
    const overview = await call('GET', `/admin/operators/${fleet.operatorId}/finance`, maker.token);
    const stored = await prisma.operatorSettlementDestination.findUniqueOrThrow({ where: { id } });
    for (const { text } of [list, overview]) {
      assert.equal(text.includes(account), false);
      assert.equal(text.includes(stored.encryptedAccountDetails), false);
      assert.equal(text.includes(stored.accountFingerprint), false);
    }
    assert.equal(JSON.stringify(stored).includes(account), false);
    assert.equal(stored.verificationStatus, 'PENDING_VERIFICATION');
    assert.match(stored.maskedAccountDetails, new RegExp(`${account.slice(-4)}$`));
  });

  await test('verification, rejection, suspension and changes follow the life cycle', async () => {
    const fleet = await makeFleet('destination-cycle');
    const id = await addDestination(fleet);
    const current = () => prisma.operatorSettlementDestination.findUniqueOrThrow({ where: { id } });
    expectStatus(
      await patchDestination(fleet, id, { isDefault: true }),
      409,
      'OPERATOR_DESTINATION_NOT_VERIFIED',
    );
    expectStatus(await decide(id, 'verify', powerless.token), 403);
    expectStatus(await decide(id, 'verify', fleet.token), 403);
    expectStatus(await decide(id, 'verify'), 200);
    assert.deepEqual(
      [(await current()).verificationStatus, (await current()).isDefault],
      ['VERIFIED', true],
    );
    expectStatus(await decide(id, 'verify'), 409, 'OPERATOR_DESTINATION_INVALID_TRANSITION');
    expectStatus(await decide(id, 'suspend'), 200);
    assert.equal((await current()).isDefault, false);
    expectStatus(await decide(id, 'verify'), 200);
    const changed = await patchDestination(fleet, id, { iban: iban() });
    expectStatus(changed, 200);
    assert.equal(changed.body.data.destination.verificationStatus, 'PENDING_VERIFICATION');
    expectStatus(await decide(id, 'reject'), 200);
    expectStatus(await patchDestination(fleet, id, { isDefault: true, bankName: 'Other' }), 422);
    const stranger = await makeFleet('stranger');
    expectStatus(
      await patchDestination(stranger, id, { verificationStatus: 'DEACTIVATED' }),
      404,
      'OPERATOR_DESTINATION_NOT_FOUND',
    );
    expectStatus(await patchDestination(fleet, id, { verificationStatus: 'DEACTIVATED' }), 200);
    expectStatus(await patchDestination(fleet, id, { bankName: 'Other' }), 404);
    assert.equal(
      await prisma.operatorFinanceHistory.count({ where: { subjectId: id } }),
      9,
      'every change is recorded',
    );
    assert.equal(await notified(fleet.user.id, 'Settlement destination updated'), true);
    const manager = await makeManager('destination-manager', fleet.operatorId, [
      'OPERATOR_FINANCE_VIEW',
      'OPERATOR_SETTLEMENT_VIEW',
    ]);
    expectStatus(
      await call('POST', '/operator/finance/destinations', manager.token, {
        accountHolderName: 'Test Manager',
        iban: iban(),
      }),
      403,
    );
  });

  // ---------------------------------------------------------------------- configuration (§10)
  await test('the settlement configuration is validated, versioned and audited', async () => {
    const fleet = await makeFleet('configuration');
    for (const body of [
      { settlementDay: 8 },
      { settlementDay: undefined },
      { settlementFrequency: 'DAILY' },
      { settlementFrequency: 'MONTHLY', settlementDay: 29 },
      { settlementFrequency: 'ON_DEMAND', settlementDay: undefined },
      { minimumSettlementAmount: '-1' },
      { reason: 'short' },
    ]) {
      expectStatus(await configure(fleet.operatorId, body), 422);
    }
    expectStatus(await configure(fleet.operatorId, {}, powerless.token), 403);
    expectStatus(await configure(fleet.operatorId, {}), 200);
    expectStatus(await configure(fleet.operatorId, { settlementDay: 5 }), 200);
    const later = new Date(Date.now() + 5 * DAY).toISOString();
    expectStatus(
      await configure(fleet.operatorId, {
        settlementFrequency: 'MONTHLY',
        settlementDay: 15,
        effectiveFrom: later,
      }),
      200,
    );
    const rows = await prisma.operatorSettlementConfiguration.findMany({
      where: { operatorId: fleet.operatorId },
      orderBy: { createdAt: 'asc' },
    });
    assert.equal(rows.length, 3);
    assert.equal(rows[0].effectiveUntil?.getTime(), rows[1].effectiveFrom.getTime());
    assert.equal(rows[1].effectiveUntil?.toISOString(), later);
    const overview = await call('GET', `/admin/operators/${fleet.operatorId}/finance`, maker.token);
    assert.equal(overview.body.data.finance.settlementConfiguration.settlementDay, 5);
    assert.equal(
      await prisma.adminAuditLog.count({
        where: { eventType: 'operator_finance.configuration.changed', actorUserId: maker.user.id },
      }),
      3,
    );
  });

  await test('closed periods follow Lisbon calendar days, summer time included', () => {
    const effectiveFrom = new Date('2026-01-01T00:00:00Z');
    const closed = (settlementFrequency: string, settlementDay: number | null, now: string) => {
      const period = lastClosedPeriod(
        { settlementFrequency: settlementFrequency as 'DAILY', settlementDay, effectiveFrom },
        new Date(now),
      );
      return period && [period.periodStart.toISOString(), period.periodEnd.toISOString()];
    };
    assert.deepEqual(closed('DAILY', null, '2026-03-30T10:00:00Z'), [
      '2026-03-29T00:00:00.000Z',
      '2026-03-29T23:00:00.000Z',
    ]);
    assert.deepEqual(closed('WEEKLY', 1, '2026-07-08T10:00:00Z'), [
      '2026-06-28T23:00:00.000Z',
      '2026-07-05T23:00:00.000Z',
    ]);
    assert.deepEqual(closed('BIWEEKLY', 1, '2026-01-21T10:00:00Z'), [
      '2026-01-05T00:00:00.000Z',
      '2026-01-19T00:00:00.000Z',
    ]);
    assert.deepEqual(closed('MONTHLY', 15, '2026-02-20T10:00:00Z'), [
      '2026-01-15T00:00:00.000Z',
      '2026-02-15T00:00:00.000Z',
    ]);
    assert.equal(closed('ON_DEMAND', null, '2026-02-20T10:00:00Z'), null);
    assert.equal(closed('CONTRACT_SPECIFIC', null, '2026-02-20T10:00:00Z'), null);
    assert.equal(closed('BIWEEKLY', 1, '2026-01-02T10:00:00Z'), null);
    return Promise.resolve();
  });

  // ------------------------------------------------------------------------ requests (§28.4)
  await test('a full settlement is requested, approved by two people, transferred and booked once', async () => {
    const fleet = await readyFleet(40, 60);
    const id = await requested(fleet);
    let settlement = await settlementOf(id);
    assert.equal(settlement.settlementStatus, 'PENDING_REVIEW');
    assert.match(settlement.settlementReference, /^OST-/);
    assert.deepEqual(
      [
        settlement.grossRevenue,
        settlement.platformCommission,
        settlement.deductions,
        settlement.adjustments,
        settlement.settlementAmount,
      ].map(String),
      ['125', '25', '0', '0', '100'],
    );
    let summary = await summaryOf(fleet);
    assert.deepEqual(
      [summary.availableForSettlement, summary.reservedForSettlement, summary.outstandingBalance],
      ['0.00', '100.00', '100.00'],
    );
    const request = await askApproval(id);
    assert.ok((await approveRequest(request, maker)).status >= 400, 'one person is not enough');
    expectStatus(await approveRequest(request, checker), 200);
    assert.equal(await statusOf(id), 'APPROVED');
    assert.equal(await Processing.submit(id), true);
    assert.equal(await Processing.submit(id), false);
    settlement = await settlementOf(id);
    assert.equal(settlement.settlementStatus, 'SUCCEEDED');
    assert.ok(settlement.providerReference && settlement.processedAt && settlement.completedAt);
    assert.deepEqual(
      (await revenuesOf(fleet)).map((row) => [row.revenueStatus, String(row.settledAmount)]),
      [
        ['SETTLED', '40'],
        ['SETTLED', '60'],
      ],
    );
    assert.deepEqual(await allocationsOf(id), ['CONSUMED', 'CONSUMED']);
    assert.equal(await ledgerBalance('OPERATOR_PAYABLE', [id]), '-100');
    assert.equal(await ledgerBalance('OPERATOR_SETTLEMENT_CLEARING', [id]), '100');
    summary = await summaryOf(fleet);
    assert.deepEqual([summary.settledAmount, summary.outstandingBalance], ['100.00', '0.00']);
    assert.deepEqual(await eventsOf(id), [
      'operator.settlement.created',
      'operator.settlement.approved',
      'operator.settlement.succeeded',
    ]);
    const detail = await call('GET', `/operator/finance/settlements/${id}`, fleet.token);
    assert.deepEqual(
      detail.body.data.settlement.history.map((row: { action: string }) => row.action),
      [
        'CREATED',
        'SUBMITTED_FOR_REVIEW',
        'APPROVED',
        'SUBMITTED',
        'PROVIDER_REFERENCE_STORED',
        'SUCCEEDED',
      ],
    );
    assert.equal(detail.text.includes('accountFingerprint'), false);
    assert.equal(await notified(fleet.user.id, 'Settlement completed'), true);
    assert.equal(
      await prisma.notification.count({
        where: { userId: fleet.user.id, title: 'Settlement completed' },
      }),
      1,
    );
    const statement = (await call('GET', '/operator/finance/reports', fleet.token)).body.data
      .report;
    assert.deepEqual(
      [
        statement.statement.newOperatorRevenue,
        statement.statement.completedSettlements,
        statement.statement.closingBalance,
      ],
      ['100.00', '100.00', '0.00'],
    );
  });

  await test('a partial settlement takes the oldest revenue first and leaves the rest available', async () => {
    const fleet = await readyFleet(40, 60);
    await withFlags(settlementFlags, { partialEnabled: false }, async () =>
      expectStatus(
        await ask(fleet, { amount: '50.00' }),
        422,
        'OPERATOR_SETTLEMENT_PARTIAL_NOT_ENABLED',
      ),
    );
    const id = await approved(fleet, { amount: '50.00' });
    await Processing.submit(id);
    assert.deepEqual(
      (await revenuesOf(fleet)).map((row) => [row.revenueStatus, String(row.settledAmount)]),
      [
        ['SETTLED', '40'],
        ['PARTIALLY_SETTLED', '10'],
      ],
    );
    assert.equal((await summaryOf(fleet)).availableForSettlement, '50.00');
    const rest = await approved(fleet);
    await Processing.submit(rest);
    assert.equal((await settlementOf(rest)).settlementAmount.toFixed(2), '50.00');
    assert.equal((await summaryOf(fleet)).outstandingBalance, '0.00');
    expectStatus(await ask(fleet), 409, 'OPERATOR_SETTLEMENT_INSUFFICIENT_BALANCE');
  });

  await test('every condition of a settlement is checked before anything is reserved', async () => {
    const fleet = await makeFleet('conditions');
    await availableRevenue(fleet, 40);
    expectStatus(await ask(fleet), 422, 'OPERATOR_SETTLEMENT_CONFIGURATION_REQUIRED');
    await seedConfiguration(fleet.operatorId, { minimumSettlementAmount: '30' });
    expectStatus(await ask(fleet), 422, 'OPERATOR_DESTINATION_REQUIRED');
    const destination = await addDestination(fleet);
    expectStatus(await ask(fleet), 409, 'OPERATOR_DESTINATION_NOT_VERIFIED');
    await decide(destination, 'verify');
    expectStatus(await ask(fleet, {}, {}), 400, 'OPERATOR_FINANCE_IDEMPOTENCY_KEY_REQUIRED');
    expectStatus(
      await ask(fleet, { amount: '40.01' }),
      409,
      'OPERATOR_SETTLEMENT_INSUFFICIENT_BALANCE',
    );
    expectStatus(await ask(fleet, { amount: '29.99' }), 422, 'OPERATOR_SETTLEMENT_BELOW_MINIMUM');
    for (const amount of ['0', '-5', '1.001', 'ten']) {
      expectStatus(await ask(fleet, { amount }), 422);
    }
    const settings: Array<[object, number, string]> = [
      [{ enabled: false }, 403, 'OPERATOR_SETTLEMENT_DISABLED'],
      [{ selfServiceEnabled: false }, 403, 'OPERATOR_SETTLEMENT_SELF_SERVICE_DISABLED'],
      [{ provider: 'NONE' }, 503, 'OPERATOR_SETTLEMENT_PROVIDER_UNAVAILABLE'],
    ];
    for (const [change, status, code] of settings) {
      await withFlags(settlementFlags, change, async () =>
        expectStatus(await ask(fleet), status, code),
      );
    }
    await withFlags(financeFlags, { payableRecognition: 'UNCONFIRMED' }, async () =>
      expectStatus(await ask(fleet), 403, 'OPERATOR_PAYABLE_NOT_RECOGNISED'),
    );
    const setStatus = (status: 'SUSPENDED' | 'APPROVED') =>
      prisma.tvdeOperator.update({ where: { id: fleet.operatorId }, data: { status } });
    await setStatus('SUSPENDED');
    expectStatus(await ask(fleet), 403, 'OPERATOR_SETTLEMENT_OPERATOR_NOT_ELIGIBLE');
    assert.equal(
      (await summaryOf(fleet)).outstandingBalance,
      '40.00',
      'a suspended Operator is still owed its revenue and still sees it',
    );
    await setStatus('APPROVED');

    const agreement = await prisma.operatorCommercialAgreement.findFirstOrThrow({
      where: { operatorId: fleet.operatorId },
    });
    const setAgreement = async (action: string): Promise<void> =>
      expectStatus(
        await call('POST', `/admin/operator-agreements/${agreement.id}/${action}`, maker.token, {
          reason: REASON,
        }),
        200,
      );
    await setAgreement('suspend');
    expectStatus(await ask(fleet), 409, 'OPERATOR_SETTLEMENT_AGREEMENT_NOT_VALID');
    await setAgreement('activate');

    const hold = await call(
      'POST',
      `/admin/operators/${fleet.operatorId}/finance/holds`,
      maker.token,
      { holdType: 'COMPLIANCE', reason: REASON },
    );
    expectStatus(await ask(fleet), 409, 'OPERATOR_SETTLEMENT_ON_HOLD');
    const release = await call(
      'POST',
      `/admin/operators/${fleet.operatorId}/finance/holds/${hold.body.data.hold.id}/release`,
      maker.token,
      { reason: REASON },
    );
    expectStatus(await approveRequest(release, checker), 200);
    assert.equal(
      await prisma.operatorSettlement.count({ where: { operatorId: fleet.operatorId } }),
      0,
    );
    await requested(fleet);
  });

  await test('the same key returns the same settlement; concurrent requests reserve the money once', async () => {
    const fleet = await readyFleet(50);
    const headers = key();
    const results = await Promise.all([1, 2, 3].map(() => ask(fleet, {}, headers)));
    assert.deepEqual(results.map((result) => result.status).sort(), [200, 200, 201]);
    assert.equal(new Set(results.map((row) => row.body.data.settlement.id)).size, 1);
    expectStatus(
      await ask(fleet, { amount: '10.00' }, headers),
      409,
      'OPERATOR_FINANCE_IDEMPOTENCY_CONFLICT',
    );
    expectStatus(await ask(fleet), 409, 'OPERATOR_SETTLEMENT_ALREADY_IN_PROGRESS');

    const other = await readyFleet(50);
    const racing = await Promise.all([1, 2, 3, 4].map(() => ask(other)));
    assert.deepEqual(racing.map((result) => result.status).sort(), [201, 409, 409, 409]);
    const [revenue] = await revenuesOf(other);
    assert.equal(String(revenue.reservedAmount), '50');
    // Even code that forgets the lock cannot open a second settlement.
    const [open] = await prisma.operatorSettlement.findMany({
      where: { operatorId: other.operatorId },
    });
    await assert.rejects(
      prisma.operatorSettlement.create({
        data: {
          ...open,
          id: undefined,
          createdAt: undefined,
          updatedAt: undefined,
          settlementReference: `X-${RUN}`,
          idempotencyKey: `X-${RUN}`,
          calculationSnapshot: {},
          destinationSnapshot: {},
        },
      }),
      { code: 'P2002' },
    );
  });

  await test('cancelling before the transfer releases the reservation; later it is refused', async () => {
    const fleet = await readyFleet(30);
    const id = await requested(fleet);
    const stranger = await readyFleet();
    expectStatus(await cancel(stranger, id), 404, 'OPERATOR_SETTLEMENT_NOT_FOUND');
    await withFlags(settlementFlags, { selfServiceEnabled: false }, async () =>
      expectStatus(await cancel(fleet, id), 403),
    );
    expectStatus(await cancel(fleet, id), 200);
    assert.deepEqual(await allocationsOf(id), ['RELEASED']);
    assert.equal((await summaryOf(fleet)).availableForSettlement, '30.00');
    expectStatus(await cancel(fleet, id), 409, 'OPERATOR_SETTLEMENT_NOT_CANCELLABLE');

    const second = await approved(fleet);
    provider.queue('PENDING');
    await Processing.submit(second);
    expectStatus(await cancel(fleet, second), 409, 'OPERATOR_SETTLEMENT_NOT_CANCELLABLE');
    assert.equal((await summaryOf(fleet)).processingSettlement, '30.00');
  });

  // ------------------------------------------------------------------------- approval (§14)
  await test('a rejection releases the money and only holders of the permission decide', async () => {
    const fleet = await readyFleet(30);
    const id = await requested(fleet);
    for (const token of [powerless.token, fleet.token, customer.token]) {
      expectStatus(await askApproval(id, token), 403);
      expectStatus(
        await call('POST', `/admin/operator-settlements/${id}/reject`, token, { reason: REASON }),
        403,
      );
    }
    expectStatus(await call('POST', `/admin/operator-settlements/${id}/reject`, maker.token), 422);
    const rejected = await call('POST', `/admin/operator-settlements/${id}/reject`, maker.token, {
      reason: REASON,
    });
    expectStatus(rejected, 200);
    assert.equal(await statusOf(id), 'REJECTED');
    assert.deepEqual(await allocationsOf(id), ['RELEASED']);
    expectStatus(await askApproval(id), 409, 'OPERATOR_SETTLEMENT_INVALID_TRANSITION');
    assert.equal((await summaryOf(fleet)).availableForSettlement, '30.00');
    assert.equal(
      await prisma.adminAuditLog.count({
        where: { resourceId: id, eventType: 'operator_finance.settlement.rejected' },
      }),
      1,
    );
    assert.equal(await notified(fleet.user.id, 'Settlement rejected'), true);
  });

  await test('concurrent approvals of one settlement count once', async () => {
    const fleet = await readyFleet(30);
    const id = await requested(fleet);
    const request = await askApproval(id);
    const results = await Promise.all([
      approveRequest(request, checker),
      approveRequest(request, superAdmin),
      approveRequest(request, checker),
    ]);
    assert.ok(results.filter((result) => result.status === 200).length >= 1);
    assert.equal(
      await prisma.operatorSettlementHistory.count({
        where: { settlementId: id, action: 'APPROVED' },
      }),
      1,
    );
    assert.equal((await eventsOf(id)).filter((name) => name.endsWith('approved')).length, 1);
  });

  await test('the approval mode decides who must approve, and a contract can only ask for more', async () => {
    const mode = async (
      change: object,
      approvalRequired: boolean,
      amount = 30,
    ): Promise<string> => {
      const fleet = await readyFleet(amount);
      await prisma.operatorSettlementConfiguration.updateMany({
        where: { operatorId: fleet.operatorId },
        data: { approvalRequired },
      });
      let id = '';
      await withFlags(settlementFlags, change, async () => {
        id = await requested(fleet);
      });
      return id;
    };
    const threshold = { approvalMode: 'THRESHOLD', autoApprovalMaxAmount: 30 };
    assert.equal(await statusOf(await mode({}, false)), 'PENDING_REVIEW');
    assert.equal(await statusOf(await mode({ approvalMode: 'AUTOMATIC' }, false)), 'APPROVED');
    assert.equal(await statusOf(await mode({ approvalMode: 'AUTOMATIC' }, true)), 'PENDING_REVIEW');
    assert.equal(await statusOf(await mode({ approvalMode: 'CONTRACT' }, false)), 'APPROVED');
    assert.equal(await statusOf(await mode({ approvalMode: 'CONTRACT' }, true)), 'PENDING_REVIEW');
    assert.equal(await statusOf(await mode(threshold, false)), 'APPROVED');
    assert.equal(await statusOf(await mode(threshold, false, 31)), 'PENDING_REVIEW');
    assert.equal(
      await statusOf(await mode({ approvalMode: 'AUTOMATIC', superAdminMinAmount: 30 }, false)),
      'PENDING_REVIEW',
    );
    await withFlags(settlementFlags, { approvalMode: 'SUPER_ADMIN' }, async () => {
      const id = await requested(await readyFleet(30));
      const request = await askApproval(id);
      expectStatus(await approveRequest(request, checker), 403, 'ADMIN_APPROVAL_NOT_ELIGIBLE');
      assert.equal(await statusOf(id), 'PENDING_REVIEW');
      expectStatus(await approveRequest(request, superAdmin), 200);
      assert.equal(await statusOf(id), 'APPROVED');
    });
  });

  // --------------------------------------------------------------------- transfer (§16, §17)
  await test('a confirmed failure releases the money, and a retry is the same logical transfer', async () => {
    const fleet = await readyFleet(35);
    const id = await approved(fleet);
    provider.queue('FAILED');
    await Processing.submit(id);
    const failed = await settlementOf(id);
    assert.deepEqual([failed.settlementStatus, failed.failureCode], ['FAILED', 'ACCOUNT_REJECTED']);
    assert.equal((await summaryOf(fleet)).availableForSettlement, '35.00');
    assert.equal(await ledgerBalance('OPERATOR_PAYABLE', [id]), '0');
    assert.equal(await notified(fleet.user.id, 'Settlement failed'), true);
    assert.equal(await notified(superAdmin.user.id, 'Operator settlement failed'), true);

    expectStatus(
      await call('POST', `/admin/operator-settlements/${id}/retry`, powerless.token, {
        reason: REASON,
      }),
      403,
    );
    const retried = await retry(id);
    expectStatus(retried, 200);
    assert.equal(retried.body.data.settlement.settlementStatus, 'SUCCEEDED');
    const attempts = await prisma.operatorSettlementAttempt.findMany({
      where: { settlementId: id },
      orderBy: { attemptNumber: 'asc' },
    });
    assert.deepEqual(
      attempts.map((row) => [row.attemptNumber, row.responseStatus]),
      [
        [1, 'FAILED'],
        [2, 'SUCCEEDED'],
      ],
    );
    assert.equal(new Set(attempts.map((row) => row.idempotencyKey)).size, 1);
    assert.equal(await ledgerBalance('OPERATOR_PAYABLE', [id]), '-35');
    expectStatus(await retry(id), 409, 'OPERATOR_SETTLEMENT_NOT_RETRYABLE');
  });

  await test('a retry is refused when the money was used in the meantime', async () => {
    const fleet = await readyFleet(35);
    const id = await approved(fleet);
    provider.queue('FAILED');
    await Processing.submit(id);
    const next = await approved(fleet);
    expectStatus(await retry(id), 409, 'OPERATOR_SETTLEMENT_ALREADY_IN_PROGRESS');
    await Processing.submit(next);
    expectStatus(await retry(id), 409, 'OPERATOR_SETTLEMENT_NOT_RETRYABLE');
    assert.equal(await statusOf(id), 'FAILED');
  });

  await test('an uncertain answer keeps the money reserved until the provider confirms, and is sent once', async () => {
    const fleet = await readyFleet(35);
    const id = await approved(fleet);
    const sent = provider.sentCount();
    provider.queue('TIMEOUT');
    await Processing.submit(id);
    assert.equal(await statusOf(id), 'REQUIRES_REVIEW');
    assert.deepEqual(await allocationsOf(id), ['ACTIVE']);
    assert.equal((await summaryOf(fleet)).processingSettlement, '35.00');
    expectStatus(await ask(fleet), 409, 'OPERATOR_SETTLEMENT_ALREADY_IN_PROGRESS');
    await OperatorFinanceReconciliationService.run();
    const finding = () =>
      prisma.operatorFinanceReconciliationRecord.findFirstOrThrow({
        where: { check: 'UNCERTAIN_SETTLEMENT', subjectId: id },
      });
    assert.equal((await finding()).status, 'OPEN');
    // The provider had received it: a retry finds that out and sends nothing.
    const result = await retry(id);
    assert.equal(result.body.data.settlement.settlementStatus, 'SUCCEEDED');
    assert.equal(provider.sentCount(), sent + 1);
    await OperatorFinanceReconciliationService.run();
    assert.equal((await finding()).status, 'RESOLVED');

    const lost = await approved(await readyFleet(35));
    provider.queue('LOST');
    await Processing.submit(lost);
    assert.equal(await statusOf(lost), 'REQUIRES_REVIEW');
    assert.equal(await Processing.reconcile(lost), false, 'unknown is never treated as failed');
    assert.equal(await statusOf(lost), 'REQUIRES_REVIEW');
    expectStatus(await retry(lost), 200);
    assert.equal(await statusOf(lost), 'SUCCEEDED');
    assert.equal(provider.sentCount(), sent + 2);
  });

  await test('a provider that never answers is given up on after the timeout', async () => {
    const id = await approved(await readyFleet(35));
    const createTransfer = provider.createTransfer.bind(provider);
    provider.createTransfer = () => new Promise(() => undefined);
    try {
      await withFlags(settlementFlags, { providerTimeoutMs: 50 }, async () => {
        await Processing.submit(id);
      });
    } finally {
      provider.createTransfer = createTransfer;
    }
    assert.equal(await statusOf(id), 'REQUIRES_REVIEW');
  });

  await test('a worker that stops before or after the provider answered neither loses nor repeats a transfer', async () => {
    const crash = async (outcome: 'SUCCEEDED' | 'LOST'): Promise<string> => {
      const id = await approved(await readyFleet(35));
      const createTransfer = provider.createTransfer.bind(provider);
      // The process ends inside the call: nothing after it runs.
      provider.createTransfer = async (instruction) => {
        if (outcome === 'SUCCEEDED') await createTransfer(instruction);
        return new Promise(() => undefined);
      };
      void Processing.submit(id);
      while ((await statusOf(id)) !== 'PROCESSING') {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
      provider.createTransfer = createTransfer;
      return id;
    };
    const received = await crash('SUCCEEDED');
    assert.equal(await Processing.submit(received), false, 'it is never submitted twice');
    assert.equal(await Processing.reconcile(received), true);
    assert.equal(await statusOf(received), 'SUCCEEDED');

    const lost = await crash('LOST');
    assert.equal(await Processing.reconcile(lost), false);
    await prisma.operatorSettlement.update({
      where: { id: lost },
      data: { processedAt: new Date(Date.now() - DAY) },
    });
    await Processing.reconcileInFlight();
    assert.equal(await statusOf(lost), 'REQUIRES_REVIEW');
    assert.deepEqual(await allocationsOf(lost), ['ACTIVE']);
  });

  await test('an account that changed after approval withdraws the approval', async () => {
    const fleet = await readyFleet(35);
    const id = await approved(fleet);
    const { payoutDestinationId } = await settlementOf(id);
    expectStatus(
      await patchDestination(fleet, payoutDestinationId, { iban: iban() }),
      409,
      'OPERATOR_DESTINATION_IN_USE',
    );
    expectStatus(await decide(payoutDestinationId, 'suspend'), 200);
    const sent = provider.sentCount();
    assert.equal(await Processing.submit(id), false);
    const returned = await settlementOf(id);
    assert.deepEqual(
      [returned.settlementStatus, returned.reviewReason, returned.approvedBy],
      ['PENDING_REVIEW', 'DESTINATION_SUSPENDED', null],
    );
    assert.equal(provider.sentCount(), sent);
    expectStatus(await askApproval(id), 409, 'OPERATOR_SETTLEMENT_NOT_APPROVABLE');

    // Two approvals cannot be mixed: a request made before a change is stale.
    const other = await readyFleet(35);
    const waiting = await requested(other);
    const request = await askApproval(waiting);
    await prisma.operatorSettlementDestination.updateMany({
      where: { operatorId: other.operatorId },
      data: { accountFingerprint: 'changed' },
    });
    expectStatus(await approveRequest(request, checker), 409, 'ADMIN_APPROVAL_STALE');
  });

  await test('a refund or hold after the reservation stops the settlement before it is sent', async () => {
    const fleet = await readyFleet(80);
    const id = await approved(fleet);
    const [revenue] = await revenuesOf(fleet);
    await prisma.paymentRefund.create({
      data: {
        paymentId: revenue.paymentId,
        provider: 'MOCK',
        amount: '50.00',
        currency: 'EUR',
        status: 'SUCCEEDED',
        idempotencyKey: crypto.randomUUID(),
      },
    });
    await OperatorImpactService.syncPayment(revenue.paymentId);
    assert.equal(await statusOf(id), 'CANCELLED');
    assert.equal((await summaryOf(fleet)).availableForSettlement, '40.00');

    const held = await readyFleet(80);
    const blocked = await approved(held);
    const hold = await call(
      'POST',
      `/admin/operators/${held.operatorId}/finance/holds`,
      maker.token,
      { holdType: 'COMPLIANCE', reason: REASON },
    );
    expectStatus(hold, 201);
    assert.equal(await Processing.submit(blocked), false);
    assert.equal((await settlementOf(blocked)).reviewReason, 'OPERATOR_ON_HOLD');
  });

  await test('a refund after the settlement is recovered from the next one', async () => {
    const fleet = await readyFleet(80);
    const first = await approved(fleet);
    await Processing.submit(first);
    const [settled] = await revenuesOf(fleet);
    await prisma.paymentRefund.create({
      data: {
        paymentId: settled.paymentId,
        provider: 'MOCK',
        amount: '100.00',
        currency: 'EUR',
        status: 'SUCCEEDED',
        idempotencyKey: crypto.randomUUID(),
      },
    });
    await OperatorImpactService.syncPayment(settled.paymentId);
    assert.equal((await reloadRevenue(settled.id)).revenueStatus, 'REVERSED');
    assert.equal((await summaryOf(fleet)).outstandingBalance, '-80.00');
    await availableRevenue(fleet, 60);
    expectStatus(await ask(fleet), 409, 'OPERATOR_SETTLEMENT_INSUFFICIENT_BALANCE');
    await availableRevenue(fleet, 50);
    const second = await approved(fleet);
    await Processing.submit(second);
    assert.equal((await settlementOf(second)).settlementAmount.toFixed(2), '30.00');
    assert.equal((await summaryOf(fleet)).outstandingBalance, '0.00');
    await OperatorFinanceReconciliationService.run();
    assert.equal(
      await prisma.operatorFinanceReconciliationRecord.count({
        where: { operatorId: fleet.operatorId },
      }),
      0,
    );
  });

  await test('a completed settlement can be reversed once, by two people', async () => {
    const fleet = await readyFleet(45);
    const id = await approved(fleet);
    const reverse = (): Promise<ApiResult> =>
      call(
        'POST',
        `/admin/operators/${fleet.operatorId}/finance/adjustments`,
        maker.token,
        { adjustmentType: 'SETTLEMENT_REVERSAL', settlementId: id, reason: REASON },
        key(),
      );
    expectStatus(await reverse(), 422, 'OPERATOR_ADJUSTMENT_INVALID');
    await Processing.submit(id);
    const request = await reverse();
    expectStatus(await reverse(), 422, 'OPERATOR_ADJUSTMENT_INVALID');
    expectStatus(await approveRequest(request, checker), 200);
    const { adjustmentId } = request.body.data.approval;
    assert.equal(await ledgerBalance('OPERATOR_PAYABLE', [adjustmentId]), '45');
    assert.equal(await ledgerBalance('OPERATOR_SETTLEMENT_CLEARING', [adjustmentId]), '-45');
    const summary = await summaryOf(fleet);
    assert.deepEqual(
      [summary.availableForSettlement, summary.outstandingBalance],
      ['45.00', '45.00'],
    );
    assert.equal(await statusOf(id), 'SUCCEEDED', 'the historical settlement is unchanged');
    const again = await approved(fleet);
    await Processing.submit(again);
    assert.equal((await summaryOf(fleet)).outstandingBalance, '0.00');
  });

  // ------------------------------------------------------------------------ webhooks (§28.6)
  const webhook = (body: object, secret = settlementFlags.webhookSecret!): Promise<ApiResult> => {
    const raw = JSON.stringify(body);
    return call('POST', '/webhooks/operator-settlements/status', undefined, raw, {
      'content-type': 'application/json',
      [MOCK_SETTLEMENT_SIGNATURE_HEADER]: crypto
        .createHmac('sha256', secret)
        .update(raw)
        .digest('hex'),
    });
  };

  await test('only a signed webhook counts, once, and late or wrong ones never move money', async () => {
    const inFlight = async (): Promise<{ id: string; reference: string }> => {
      const id = await approved(await readyFleet(33));
      provider.queue('PENDING');
      await Processing.submit(id);
      return { id, reference: (await settlementOf(id)).settlementReference };
    };
    const { id, reference } = await inFlight();
    const event = {
      eventId: `${RUN}-1`,
      eventType: 'transfer.paid',
      idempotencyKey: reference,
      status: 'SUCCEEDED',
      amount: '33.00',
    };
    expectStatus(await webhook(event, 'wrong'), 401, 'OPERATOR_SETTLEMENT_WEBHOOK_INVALID');
    expectStatus(
      await call('POST', '/webhooks/operator-settlements/status', undefined, event),
      401,
    );
    assert.equal(await statusOf(id), 'PROCESSING');
    const results = await Promise.all([webhook(event), webhook(event), webhook(event)]);
    results.forEach((result) => expectStatus(result, 200));
    assert.equal(results.filter((result) => result.body.data.duplicate).length, 2);
    assert.equal(await statusOf(id), 'SUCCEEDED');
    assert.equal(await ledgerBalance('OPERATOR_PAYABLE', [id]), '-33');

    // Out of order: the older "pending" changes nothing, a contradiction is only flagged.
    await webhook({ ...event, eventId: `${RUN}-2`, status: 'PENDING' });
    assert.equal((await settlementOf(id)).reviewReason, null);
    await webhook({ ...event, eventId: `${RUN}-3`, status: 'FAILED' });
    const contradicted = await settlementOf(id);
    assert.deepEqual(
      [contradicted.settlementStatus, contradicted.reviewReason],
      ['SUCCEEDED', 'PROVIDER_REPORTED_FAILED'],
    );
    assert.equal(await ledgerBalance('OPERATOR_PAYABLE', [id]), '-33');

    const wrong = await inFlight();
    await webhook({
      ...event,
      eventId: `${RUN}-4`,
      idempotencyKey: wrong.reference,
      amount: '32.00',
    });
    const review = await settlementOf(wrong.id);
    assert.deepEqual(
      [review.settlementStatus, review.reviewReason],
      ['REQUIRES_REVIEW', 'PROVIDER_AMOUNT_MISMATCH'],
    );
    await webhook({
      ...event,
      eventId: `${RUN}-5`,
      idempotencyKey: wrong.reference,
      status: 'FAILED',
      amount: null,
      failureCode: 'RETURNED',
    });
    assert.equal(await statusOf(wrong.id), 'FAILED');
    // Success reported after the failure: a person has to look, and a retry could pay twice.
    await webhook({ ...event, eventId: `${RUN}-6`, idempotencyKey: wrong.reference });
    expectStatus(await retry(wrong.id), 409, 'OPERATOR_SETTLEMENT_NOT_RETRYABLE');
    expectStatus(await webhook({ ...event, eventId: `${RUN}-7`, idempotencyKey: 'unknown' }), 200);
    const unknown = await prisma.operatorSettlementWebhookEvent.findFirstOrThrow({
      where: { eventId: `${RUN}-7` },
    });
    assert.equal(unknown.outcome, 'UNKNOWN_SETTLEMENT');
  });

  // -------------------------------------------------------------------------- access (§28.5)
  await test('settlements are visible to their Operator, its permitted managers and permitted admins', async () => {
    const fleet = await readyFleet(20);
    const stranger = await readyFleet(20);
    const id = await requested(fleet);
    await requested(stranger);
    const list = await call('GET', '/operator/finance/settlements', fleet.token);
    assert.deepEqual(
      list.body.data.settlements.map((row: { id: string }) => row.id),
      [id],
    );
    expectStatus(
      await call('GET', `/operator/finance/settlements/${id}`, stranger.token),
      404,
      'OPERATOR_SETTLEMENT_NOT_FOUND',
    );
    const manager = (label: string, permission: FleetManagerPermission): Promise<Account> =>
      makeManager(label, fleet.operatorId, [permission]);
    const allowed = await manager('settlements', 'OPERATOR_SETTLEMENT_VIEW');
    const denied = await manager('finance-only', 'OPERATOR_FINANCE_VIEW');
    const seen = await call('GET', '/fleet/finance/settlements', allowed.token);
    assert.equal(seen.body.data.settlements.length, 1);
    expectStatus(await call('GET', '/fleet/finance/settlements', denied.token), 403);
    for (const token of [allowed.token, denied.token, customer.token]) {
      expectStatus(await call('POST', '/operator/finance/settlements', token, {}, key()), 403);
      expectStatus(await askApproval(id, token), 403);
    }
    for (const path of ['/admin/operator-settlements', `/admin/operator-settlements/${id}`]) {
      expectStatus(await call('GET', path, powerless.token), 403);
      expectStatus(await call('GET', path, fleet.token), 403);
      expectStatus(await call('GET', path, superAdmin.token), 200);
    }
    const detail = await call('GET', `/admin/operator-settlements/${id}`, maker.token);
    assert.equal(detail.body.data.settlement.allocations.length, 1);
    assert.equal(detail.text.includes('accountFingerprint'), false);
    const filtered = await call(
      'GET',
      `/admin/operator-settlements?operatorId=${fleet.operatorId}&settlementStatus=PENDING_REVIEW`,
      maker.token,
    );
    assert.equal(filtered.body.meta.total, 1);
  });

  // ----------------------------------------------------------- automatic settlements and jobs
  await test('a closed period is settled once, and one below the minimum is carried over', async () => {
    const fleet = await readyFleet();
    const poor = await readyFleet();
    const twoDaysAgo = new Date(Date.now() - 2 * DAY);
    await availableRevenue(fleet, 40, twoDaysAgo);
    await availableRevenue(fleet, 7);
    await availableRevenue(poor, 5, twoDaysAgo);
    await prisma.operatorSettlementConfiguration.updateMany({
      where: { operatorId: { in: [fleet.operatorId, poor.operatorId] } },
      data: {
        settlementFrequency: 'DAILY',
        automaticSettlement: true,
        minimumSettlementAmount: 10,
      },
    });
    const periodOf = (operatorId: string) =>
      prisma.operatorSettlementPeriod.findFirst({ where: { operatorId } });
    await withFlags(settlementFlags, { automaticEnabled: false }, async () => {
      assert.equal(await Schedule.closePeriods(), 0);
      assert.deepEqual(await Schedule.duePeriods(), []);
    });
    await Promise.all([Schedule.closePeriods(), Schedule.closePeriods()]);
    assert.equal(
      await prisma.operatorSettlementPeriod.count({ where: { operatorId: fleet.operatorId } }),
      1,
    );
    const due = (await Schedule.duePeriods()).filter((row) =>
      [fleet.operatorId, poor.operatorId].includes(row.operatorId),
    );
    assert.equal(due.length, 2);
    await Promise.all([...due, ...due].map((period) => Schedule.settlePeriod(period)));
    const settled = await periodOf(fleet.operatorId);
    assert.equal(settled?.status, 'SETTLED');
    const settlement = await settlementOf(settled.settlementId!);
    assert.equal(
      settlement.settlementAmount.toFixed(2),
      '40.00',
      'revenue after the period waits for the next one',
    );
    assert.equal(settlement.requestedBy, null);
    const skipped = await periodOf(poor.operatorId);
    assert.deepEqual(
      [skipped?.status, skipped?.lastErrorCode],
      ['SKIPPED', 'OPERATOR_SETTLEMENT_BELOW_MINIMUM'],
    );
    assert.equal((await summaryOf(poor)).availableForSettlement, '5.00');
    assert.equal(await notified(fleet.user.id, 'Settlement period closed'), true);
  });

  await test('a period that cannot be settled yet stays due until the obstacle is gone', async () => {
    const fleet = await readyFleet();
    await availableRevenue(fleet, 40, new Date(Date.now() - 2 * DAY));
    await prisma.operatorSettlementConfiguration.updateMany({
      where: { operatorId: fleet.operatorId },
      data: { settlementFrequency: 'DAILY', automaticSettlement: true },
    });
    const { id } = await prisma.operatorFinancialHold.create({
      data: { operatorId: fleet.operatorId, holdType: 'COMPLIANCE', reason: REASON },
    });
    await Schedule.closePeriods();
    const settle = async () => {
      const period = await prisma.operatorSettlementPeriod.findFirstOrThrow({
        where: { operatorId: fleet.operatorId },
      });
      await Schedule.settlePeriod(period);
      return prisma.operatorSettlementPeriod.findUniqueOrThrow({ where: { id: period.id } });
    };
    const waiting = await settle();
    assert.deepEqual(
      [waiting.status, waiting.lastErrorCode],
      ['PENDING', 'OPERATOR_SETTLEMENT_ON_HOLD'],
    );
    await prisma.operatorFinancialHold.update({ where: { id }, data: { status: 'RELEASED' } });
    assert.equal((await settle()).status, 'SETTLED');
  });

  await test('the maintenance job carries a settlement through, runs twice safely and writes daily reports', async () => {
    const fleet = await readyFleet(25);
    const missed = await makeRide({ ...fleet.ride, completedAt: new Date(Date.now() - DAY) });
    const id = await approved(fleet);
    await prisma.operatorRevenue.findFirstOrThrow({ where: { operatorId: fleet.operatorId } });
    const [first, second] = await Promise.all([
      OperatorFinanceMaintenanceService.run(),
      OperatorFinanceMaintenanceService.run(),
    ]);
    assert.ok(first || second, 'one of the workers had the lease');
    assert.equal(await statusOf(id), 'SUCCEEDED');
    assert.equal(await ledgerBalance('OPERATOR_PAYABLE', [id]), '-25');
    assert.ok(await prisma.operatorRevenue.findUnique({ where: { rideId: missed } }));

    await prisma.operatorSettlement.update({
      where: { id },
      data: { notifiedStatus: 'PROCESSING', updatedAt: new Date(Date.now() - 120_000) },
    });
    await OperatorFinanceMaintenanceService.sendMissedNotices();
    assert.equal((await settlementOf(id)).notifiedStatus, 'SUCCEEDED');

    const tomorrow = new Date(Date.now() + DAY);
    await OperatorFinanceMaintenanceService.generateDailyReports(tomorrow);
    await OperatorFinanceMaintenanceService.generateDailyReports(tomorrow);
    const reports = await prisma.operatorFinanceReport.findMany({
      where: { operatorId: fleet.operatorId, periodStart: { gt: new Date(Date.now() - DAY) } },
    });
    assert.equal(reports.length, 1);
    const { statement } = reports[0].data as { statement: Record<string, string> };
    assert.equal(statement.completedSettlements, '25.00');
  });

  await test('settlement events that failed to be delivered are delivered later, without a second effect', async () => {
    registerDomainEventSubscribers();
    const fleet = await readyFleet(25);
    const id = await approved(fleet);
    await Processing.submit(id);
    await prisma.outboxEvent.updateMany({
      where: { aggregateId: id },
      data: { attempts: 1, lastError: 'worker stopped', availableAt: new Date(Date.now() - 1000) },
    });
    await relayOutboxEvents(1000);
    await relayOutboxEvents(1000);
    assert.equal(
      await prisma.outboxEvent.count({ where: { aggregateId: id, publishedAt: null } }),
      0,
    );
    assert.equal(await ledgerBalance('OPERATOR_PAYABLE', [id]), '-25');
  });

  // ------------------------------------------------------------------- reconciliation (§9.3)
  await test('reconciliation finds each kind of difference, blocks settlements and clears itself', async () => {
    const fleet = await readyFleet(25, 30);
    const [revenue] = await revenuesOf(fleet);
    const findings = async (): Promise<string[]> => {
      await OperatorFinanceReconciliationService.run();
      return (
        await prisma.operatorFinanceReconciliationRecord.findMany({
          where: { operatorId: fleet.operatorId, status: { not: 'RESOLVED' } },
        })
      )
        .map((row) => row.check)
        .sort();
    };
    assert.deepEqual(await findings(), []);
    await prisma.operatorRevenue.update({
      where: { id: revenue.id },
      data: { adjustments: '3', reservedAmount: '2' },
    });
    assert.deepEqual(await findings(), ['ADJUSTMENT_MISMATCH', 'PAYABLE_BALANCE_MISMATCH']);
    expectStatus(await ask(fleet), 409, 'OPERATOR_SETTLEMENT_RECONCILIATION_REQUIRED');
    assert.equal(await notified(superAdmin.user.id, 'Reconciliation discrepancy'), true);
    await prisma.operatorRevenue.update({
      where: { id: revenue.id },
      data: { adjustments: '0', reservedAmount: '0' },
    });
    assert.deepEqual(await findings(), []);

    const unposted = await confirmedRevenue(fleet).then(({ id }) => id);
    await withFlags(financeFlags, { payableRecognition: 'UNCONFIRMED' }, async () => {
      const waiting = await confirmedRevenue(fleet);
      await prisma.operatorRevenue.update({
        where: { id: waiting.id },
        data: { ledgerPostedAt: new Date() },
      });
      assert.deepEqual(await findings(), ['MISSING_LEDGER_POSTING', 'PAYABLE_BALANCE_MISMATCH']);
      await withFlags(financeFlags, { escalateAfterRuns: 1 }, async () => void (await findings()));
      const escalated = await prisma.operatorFinanceReconciliationRecord.findFirstOrThrow({
        where: { subjectId: waiting.id, check: 'MISSING_LEDGER_POSTING' },
      });
      assert.equal(escalated.status, 'ESCALATED');
      await prisma.operatorRevenue.update({
        where: { id: waiting.id },
        data: { ledgerPostedAt: null },
      });
    });
    assert.equal(await ledgerBalance('OPERATOR_PAYABLE', [unposted]), '80');
    assert.deepEqual(await findings(), []);
  });

  await test('history, attempts and allocations are append-only, and a settlement keeps its calculation', async () => {
    const fleet = await readyFleet(25);
    const id = await approved(fleet);
    await Processing.submit(id);
    const where = { settlementId: id };
    await assert.rejects(prisma.operatorSettlementHistory.deleteMany({ where }));
    await assert.rejects(
      prisma.operatorSettlementHistory.updateMany({ where, data: { action: 'X' } }),
    );
    for (const data of [
      { settlementAmount: '1' },
      { calculationSnapshot: {} },
      { destinationSnapshot: {} },
      { idempotencyKey: 'x' },
    ]) {
      await assert.rejects(prisma.operatorSettlement.update({ where: { id }, data }));
    }
    await assert.rejects(prisma.operatorSettlement.delete({ where: { id } }));
    const [revenue] = await revenuesOf(fleet);
    assert.equal(await OperatorRevenueService.confirm(revenue.id), false);
    await assert.rejects(
      OperatorSettlementService.create({
        operatorId: crypto.randomUUID(),
        idempotencyKey: crypto.randomUUID(),
        actor: SYSTEM_ACTOR,
      }),
    );
  });
});
