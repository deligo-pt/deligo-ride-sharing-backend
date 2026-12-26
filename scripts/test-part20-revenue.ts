import './helpers/isolated-redis-db';
import './helpers/part20-env';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { Prisma } from '@prisma/client';
import prisma from '../src/config/db';
import { EarningService } from '../src/modules/earning/earning.service';
import { relayOutboxEvents } from '../src/modules/events/outbox.relay';
import { registerDomainEventSubscribers } from '../src/modules/events/subscribers';
import { OperatorAgreementService } from '../src/modules/operator-finance/agreement.service';
import { OperatorImpactService } from '../src/modules/operator-finance/impact.service';
import { OperatorFinanceIntegrationService } from '../src/modules/operator-finance/operator-finance.integration.service';
import { OperatorFinanceMaintenanceService } from '../src/modules/operator-finance/operator-finance.maintenance.service';
import { OperatorFinanceReconciliationService } from '../src/modules/operator-finance/operator-finance.reconciliation.service';
import { OperatorRevenueService } from '../src/modules/operator-finance/revenue.service';
import { publishRefundDomainEvent } from '../src/modules/payment/payment.events';
import { enqueueOutboxEvent } from '../src/utils/outbox';
import {
  RUN,
  addFare,
  approveRequest,
  associate,
  call,
  component,
  expectStatus,
  key,
  ledgerBalance,
  makeAdmin,
  makeCustomer,
  makeDriver,
  makeManager,
  makeRide,
  makeSuperAdmin,
  seedPolicy,
  test,
  type Account,
  type ApiResult,
} from './helpers/part19-fixtures';
import {
  DAY,
  REASON,
  addDriver,
  availableRevenue,
  confirmedRevenue,
  eventsOf,
  financeFlags,
  makeFleet,
  makeOperator,
  notified,
  reloadRevenue,
  revenueOf,
  runPart20Suite,
  seedAgreement,
  withFlags,
} from './helpers/part20-fixtures';

const { generateForRide, confirm, makeAvailable } = OperatorRevenueService;
const money = (value: Prisma.Decimal | null | undefined): string | undefined => value?.toFixed(2);

const agreementBody = (overrides: object = {}): Record<string, unknown> => ({
  agreementName: `Agreement ${RUN}`,
  agreementType: 'COMMISSION_BASED',
  revenueModel: 'ELIGIBLE_FARE',
  platformCommissionType: 'PERCENTAGE',
  platformCommissionValue: '20',
  operatorShareType: 'REMAINDER',
  eligibleFareComponents: ['BASE_FARE'],
  effectiveFrom: new Date(Date.now() - 60_000).toISOString(),
  reason: REASON,
  ...overrides,
});

runPart20Suite('Part 20 agreements and revenue test', async () => {
  const codes = [
    'admin:operator-finance:view',
    'admin:operator-agreement:manage',
    'admin:operator-agreement:approve',
    'admin:operator-hold:create',
    'admin:operator-hold:release',
    'admin:financial-adjustment:create',
    'admin:financial-adjustment:approve',
    'admin:approval:view',
  ];
  const maker = await makeAdmin('maker', codes);
  const checker = await makeAdmin('checker', codes);
  const powerless = await makeAdmin('powerless', []);
  const superAdmin = await makeSuperAdmin('super');
  const customer = await makeCustomer('customer');

  const agreementOf = (id: string) =>
    prisma.operatorCommercialAgreement.findUniqueOrThrow({ where: { id } });
  const createAgreement = async (operatorId: string, overrides: object = {}): Promise<string> => {
    const result = await call('POST', '/admin/operator-agreements', maker.token, {
      operatorId,
      ...agreementBody(overrides),
    });
    expectStatus(result, 201);
    return result.body.data.agreement.id;
  };
  const submitAgreement = (id: string): Promise<ApiResult> =>
    call('POST', `/admin/operator-agreements/${id}/submit`, maker.token, { reason: REASON });
  const activeAgreement = async (operatorId: string, overrides: object = {}): Promise<string> => {
    const id = await createAgreement(operatorId, overrides);
    expectStatus(await approveRequest(await submitAgreement(id), checker), 200);
    return id;
  };
  const changeAgreement = (id: string, action: string, token = maker.token): Promise<ApiResult> =>
    call('POST', `/admin/operator-agreements/${id}/${action}`, token, { reason: REASON });
  const issueOf = async (rideId: string): Promise<string | undefined> =>
    (await prisma.operatorRevenueIssue.findUnique({ where: { rideId } }))?.code;
  const summaryOf = async (account: Account) =>
    (await call('GET', '/operator/finance/summary', account.token)).body.data.summary;

  // ------------------------------------------------------------------------- agreements (§28.1)
  await test('an agreement is drafted, submitted, approved by a second administrator and active', async () => {
    const operator = await makeOperator('agreement');
    const id = await createAgreement(operator.operatorId);
    assert.equal((await agreementOf(id)).agreementStatus, 'DRAFT');
    const submitted = await submitAgreement(id);
    expectStatus(submitted, 202);
    assert.equal(submitted.body.data.agreement.agreementStatus, 'PENDING_APPROVAL');
    const self = await approveRequest(submitted, maker);
    assert.ok(self.status >= 400, 'the maker cannot approve their own agreement');
    assert.equal((await agreementOf(id)).agreementStatus, 'PENDING_APPROVAL');
    expectStatus(await approveRequest(submitted, checker), 200);
    const active = await agreementOf(id);
    assert.equal(active.agreementStatus, 'ACTIVE');
    assert.equal(active.approvedBy, checker.user.id);
    assert.ok(active.effectiveFrom >= active.createdAt, 'an agreement is never retroactive');
    assert.equal(await notified(operator.user.id, 'Commercial agreement updated'), true);
    const audits = await prisma.adminAuditLog.findMany({
      where: { resourceId: id, module: 'operator-finance' },
    });
    assert.deepEqual(audits.map((row) => row.eventType).sort(), [
      'operator_finance.agreement.approved',
      'operator_finance.agreement.created',
      'operator_finance.agreement.submitted',
    ]);
  });

  await test('a rejected agreement returns to draft and never applies', async () => {
    const operator = await makeOperator('rejected');
    const id = await createAgreement(operator.operatorId);
    const { approvalId } = (await submitAgreement(id)).body.data.approval;
    expectStatus(
      await call('POST', `/admin/approvals/${approvalId}/reject`, checker.token, { note: REASON }),
      200,
    );
    const rejected = await agreementOf(id);
    assert.equal(rejected.agreementStatus, 'DRAFT');
    assert.equal(rejected.approvedBy, null);
    const again = (await submitAgreement(id)).body.data.approval;
    expectStatus(
      await call('POST', `/admin/approvals/${again.approvalId}/cancel`, maker.token, {
        reason: REASON,
      }),
      200,
    );
    assert.equal((await agreementOf(id)).agreementStatus, 'DRAFT');
  });

  await test('without the approval requirement a submitted agreement is active at once', () =>
    withFlags(financeFlags, { agreementApprovalRequired: false }, async () => {
      const operator = await makeOperator('direct');
      const id = await createAgreement(operator.operatorId);
      const result = await submitAgreement(id);
      expectStatus(result, 200);
      assert.equal(result.body.data.approval, null);
      assert.equal((await agreementOf(id)).agreementStatus, 'ACTIVE');
      expectStatus(await submitAgreement(id), 409, 'OPERATOR_AGREEMENT_INVALID_TRANSITION');
    }));

  await test('terms must be stated and must fit the agreement type', async () => {
    const operator = await makeOperator('terms');
    const invalid: object[] = [
      { platformCommissionValue: undefined },
      { platformCommissionValue: '101' },
      { platformCommissionValue: '-1' },
      { platformCommissionType: 'NONE', platformCommissionValue: undefined },
      { operatorShareType: 'PERCENTAGE' },
      { operatorShareValue: '10' },
      { fixedServiceFee: '5' },
      { agreementType: 'FIXED_FEE' },
      { agreementType: 'REVENUE_SHARE' },
      { agreementType: 'HYBRID' },
      { eligibleFareComponents: [] },
      { eligibleFareComponents: ['TIP'] },
      { currency: 'USD' },
      { reason: undefined },
      { unknown: true },
    ];
    for (const overrides of invalid) {
      const result = await call('POST', '/admin/operator-agreements', maker.token, {
        operatorId: operator.operatorId,
        ...agreementBody(overrides),
      });
      assert.equal(result.status, 422, JSON.stringify(overrides));
    }
    expectStatus(
      await call('POST', '/admin/operator-agreements', maker.token, {
        operatorId: crypto.randomUUID(),
        ...agreementBody(),
      }),
      404,
      'OPERATOR_FINANCE_OPERATOR_NOT_FOUND',
    );
  });

  await test('effective dates are validated when an agreement is written and when it starts', async () => {
    const operator = await makeOperator('dates');
    const past = new Date(Date.now() - DAY).toISOString();
    const future = new Date(Date.now() + 5 * DAY).toISOString();
    for (const dates of [
      { effectiveFrom: future, effectiveUntil: new Date(Date.now() + DAY).toISOString() },
      { effectiveUntil: past },
    ]) {
      expectStatus(
        await call('POST', '/admin/operator-agreements', maker.token, {
          operatorId: operator.operatorId,
          ...agreementBody(dates),
        }),
        422,
        'OPERATOR_AGREEMENT_DATES_INVALID',
      );
    }
    const id = await createAgreement(operator.operatorId, {
      effectiveUntil: new Date(Date.now() + DAY).toISOString(),
    });
    await prisma.operatorCommercialAgreement.update({
      where: { id },
      data: { effectiveUntil: new Date(Date.now() - 1000), effectiveFrom: new Date(past) },
    });
    expectStatus(await submitAgreement(id), 422, 'OPERATOR_AGREEMENT_DATES_INVALID');

    const planned = await activeAgreement(operator.operatorId, { effectiveFrom: future });
    assert.equal((await agreementOf(planned)).effectiveFrom.toISOString(), future);
    const rideId = await makeRide({
      driverId: (await makeDriver('early', operator.operatorId)).driverId,
      operatorId: operator.operatorId,
    });
    assert.equal(await generateForRide(rideId), null);
    assert.equal(await issueOf(rideId), 'AGREEMENT_NOT_FOUND');
  });

  await test('two agreements cannot apply to the same Ride types at the same time', async () => {
    const operator = await makeOperator('overlap');
    await activeAgreement(operator.operatorId, { applicableRideTypes: ['STANDARD'] });
    await activeAgreement(operator.operatorId, { applicableRideTypes: ['PREMIUM'] });
    for (const applicableRideTypes of [[], ['PREMIUM', 'XL']]) {
      const id = await createAgreement(operator.operatorId, { applicableRideTypes });
      expectStatus(await submitAgreement(id), 409, 'OPERATOR_AGREEMENT_OVERLAP');
    }
    // An overlap that appears while the approval waits makes the approval stale.
    const waiting = await createAgreement(operator.operatorId, { applicableRideTypes: ['XL'] });
    const submitted = await submitAgreement(waiting);
    await seedAgreement(operator.operatorId, { applicableRideTypes: ['XL'] });
    expectStatus(await approveRequest(submitted, checker), 409, 'ADMIN_APPROVAL_STALE');
  });

  await test('a new version ends the earlier one, keeps history and leaves recorded revenue alone', async () => {
    const fleet = await makeFleet('versions');
    const before = await confirmedRevenue(fleet);
    const v1 = await agreementOf(before.commercialAgreementId);
    const created = await call(
      'POST',
      `/admin/operator-agreements/${v1.id}/versions`,
      maker.token,
      agreementBody({ platformCommissionValue: '50' }),
    );
    expectStatus(created, 201);
    const v2 = created.body.data.agreement;
    assert.equal(v2.version, 2);
    assert.equal(v2.agreementKey, v1.agreementKey);
    expectStatus(await approveRequest(await submitAgreement(v2.id), checker), 200);
    const [ended, active] = [await agreementOf(v1.id), await agreementOf(v2.id)];
    assert.equal(ended.effectiveUntil?.getTime(), active.effectiveFrom.getTime());

    const late = await confirmedRevenue(fleet, { completedAt: new Date(Date.now() - DAY) });
    const now = await confirmedRevenue(fleet);
    assert.deepEqual(
      [late.agreementVersion, money(late.operatorRevenue)],
      [1, '80.00'],
      'a Ride uses the version that applied when it completed',
    );
    assert.deepEqual([now.agreementVersion, money(now.operatorRevenue)], [2, '50.00']);
    assert.equal(await generateForRide(before.rideId), null);
    const unchanged = await reloadRevenue(before.id);
    assert.equal(money(unchanged.operatorRevenue), '80.00');
    assert.deepEqual(unchanged.agreementSnapshot, before.agreementSnapshot);

    assert.equal(await OperatorAgreementService.expire(v1.id), true);
    assert.equal(await OperatorAgreementService.expire(v1.id), false);
    assert.equal((await agreementOf(v1.id)).agreementStatus, 'EXPIRED');
    const detail = await call('GET', `/admin/operator-agreements/${v2.id}`, maker.token);
    assert.deepEqual(
      detail.body.data.agreement.versions.map((row: { version: number }) => row.version),
      [2, 1],
    );
    assert.deepEqual(
      detail.body.data.agreement.history.map((row: { action: string }) => row.action),
      ['CREATED', 'PENDING_APPROVAL', 'ACTIVE'],
    );
    const list = await call(
      'GET',
      `/admin/operator-agreements?agreementKey=${v1.agreementKey}&status=EXPIRED`,
      maker.token,
    );
    assert.equal(list.body.meta.total, 1);
  });

  await test('a suspended agreement produces no revenue; resuming or ending it is explicit', async () => {
    const fleet = await makeFleet('suspended');
    const { id } = await prisma.operatorCommercialAgreement.findFirstOrThrow({
      where: { operatorId: fleet.operatorId },
    });
    expectStatus(await changeAgreement(id, 'suspend'), 200);
    const rideId = await makeRide(fleet.ride);
    assert.equal(await generateForRide(rideId), null);
    assert.equal(await issueOf(rideId), 'AGREEMENT_SUSPENDED');
    expectStatus(await changeAgreement(id, 'activate'), 200);
    expectStatus(
      await changeAgreement(id, 'activate'),
      409,
      'OPERATOR_AGREEMENT_INVALID_TRANSITION',
    );
    assert.ok(await generateForRide(rideId));
    const issue = await prisma.operatorRevenueIssue.findUniqueOrThrow({ where: { rideId } });
    assert.equal(issue.status, 'RESOLVED');
    expectStatus(await changeAgreement(id, 'terminate'), 200);
    assert.equal((await agreementOf(id)).agreementStatus, 'TERMINATED');
    expectStatus(await changeAgreement(id, 'activate'), 409);
    const after = await makeRide({ ...fleet.ride, completedAt: new Date(Date.now() + 1000) });
    assert.equal(await generateForRide(after), null);
    assert.equal(await issueOf(after), 'AGREEMENT_NOT_FOUND');
  });

  await test('only an administrator with the permission changes agreements', async () => {
    const fleet = await makeFleet('protected');
    const { id } = await prisma.operatorCommercialAgreement.findFirstOrThrow({
      where: { operatorId: fleet.operatorId },
    });
    for (const token of [powerless.token, fleet.token, customer.token]) {
      const create = await call('POST', '/admin/operator-agreements', token, {
        operatorId: fleet.operatorId,
        ...agreementBody(),
      });
      expectStatus(create, 403);
      expectStatus(await changeAgreement(id, 'suspend', token), 403);
    }
    expectStatus(await call('POST', `/admin/operator-agreements/${id}/suspend`), 401);
    assert.equal((await agreementOf(id)).agreementStatus, 'ACTIVE');
    assert.equal(await notified(superAdmin.user.id, 'Unauthorized financial action refused'), true);
  });

  await test('the database refuses to rewrite an agreement that was in force', async () => {
    const operator = await makeOperator('guarded');
    const { id } = await seedAgreement(operator.operatorId);
    await assert.rejects(
      prisma.operatorCommercialAgreement.update({
        where: { id },
        data: { platformCommissionValue: '1' },
      }),
    );
    await assert.rejects(prisma.operatorCommercialAgreement.delete({ where: { id } }));
  });

  // ---------------------------------------------------------------- revenue calculation (§28.2)
  await test('a completed Ride produces one confirmed, posted revenue for the right Operator', async () => {
    const fleet = await makeFleet('revenue');
    const other = await makeFleet('other');
    const rideId = await makeRide({
      ...fleet.ride,
      components: [component('BASE_FARE', 80), component('AIRPORT_FEE', 20)],
    });
    const revenue = (await generateForRide(rideId))!;
    assert.equal(revenue.operatorId, fleet.operatorId);
    assert.equal(revenue.driverId, fleet.driver.driverId);
    assert.match(revenue.revenueReference, /^OPR-/);
    assert.deepEqual(
      [revenue.grossEligibleAmount, revenue.platformCommission, revenue.operatorRevenue].map(money),
      ['80.00', '16.00', '64.00'],
      'only the eligible components count',
    );
    const saved = await reloadRevenue(revenue.id);
    assert.equal(saved.revenueStatus, 'CONFIRMED');
    assert.ok(saved.confirmedAt && saved.ledgerPostedAt && saved.ledgerTransactionId);
    assert.equal(await ledgerBalance('OPERATOR_PAYABLE', [revenue.id]), '64');
    assert.equal(await ledgerBalance('RIDE_PAYMENT_CLEARING', [revenue.id]), '-64');
    assert.deepEqual(await eventsOf(revenue.id), ['operator.revenue.recorded']);
    const history = await prisma.operatorFinanceHistory.findMany({
      where: { subjectId: revenue.id },
      orderBy: { createdAt: 'asc' },
    });
    assert.deepEqual(
      history.map((row) => row.action),
      ['CREATED', 'VALIDATING', 'CONFIRMED', 'PAYABLE_POSTED'],
    );
    assert.equal((await summaryOf(other)).revenueCount, 0);
    assert.equal(await notified(fleet.user.id, 'New revenue record'), true);
  });

  await test('every share and commission model follows the agreement exactly', async () => {
    const cases: Array<[object, string, string, string]> = [
      [
        { platformCommissionType: 'FIXED', platformCommissionValue: '7.5' },
        '7.50',
        '0.00',
        '92.50',
      ],
      [
        {
          agreementType: 'FIXED_FEE',
          platformCommissionType: 'NONE',
          platformCommissionValue: null,
          fixedServiceFee: '3.25',
        },
        '0.00',
        '3.25',
        '96.75',
      ],
      [
        {
          agreementType: 'REVENUE_SHARE',
          platformCommissionType: 'NONE',
          platformCommissionValue: null,
          operatorShareType: 'PERCENTAGE',
          operatorShareValue: '62.5',
        },
        '0.00',
        '0.00',
        '62.50',
      ],
      [
        {
          agreementType: 'HYBRID',
          operatorShareType: 'FIXED',
          operatorShareValue: '40',
          fixedServiceFee: '1.10',
        },
        '20.00',
        '1.10',
        '38.90',
      ],
    ];
    for (const [index, [terms, commission, deductions, share]] of cases.entries()) {
      const revenue = await confirmedRevenue(await makeFleet(`model-${index}`, terms));
      assert.deepEqual(
        [revenue.platformCommission, revenue.deductions, revenue.operatorRevenue].map(money),
        [commission, deductions, share],
      );
    }
  });

  await test('amounts stay exact to the cent', async () => {
    const fleet = await makeFleet('decimals', { platformCommissionValue: '12.3456' });
    const revenue = await confirmedRevenue(fleet, { fare: 33.33 });
    assert.equal(money(revenue.platformCommission), '4.11');
    assert.equal(money(revenue.operatorRevenue), '29.22');
    const small = await makeFleet('cent', { platformCommissionValue: '33.3333' });
    let total = new Prisma.Decimal(0);
    for (let ride = 0; ride < 3; ride += 1) {
      const cents = await confirmedRevenue(small, { fare: 0.1 });
      assert.equal(
        money(cents.platformCommission.plus(cents.operatorRevenue)),
        '0.10',
        'nothing is lost to rounding',
      );
      total = total.plus(cents.operatorRevenue);
    }
    assert.equal((await summaryOf(small)).confirmedRevenue, total.toFixed(2));
  });

  await test('the Driver earning is deducted only where the agreement says so, and never recalculated', async () => {
    const fleet = await makeFleet('driver-share', {
      revenueModel: 'ELIGIBLE_FARE_LESS_DRIVER_EARNING',
      platformCommissionValue: '10',
    });
    const rideId = await makeRide(fleet.ride);
    assert.equal(await generateForRide(rideId), null);
    assert.equal(await issueOf(rideId), 'DRIVER_EARNING_MISSING');
    await seedPolicy(fleet.operatorId, { commissionValue: '40' });
    const earning = (await EarningService.generateForRide(rideId))!;
    assert.equal(money(earning.netEarningAmount), '60.00');
    const revenue = (await generateForRide(rideId))!;
    assert.equal(money(revenue.driverEarningAmount), '60.00');
    assert.equal(money(revenue.operatorRevenue), '30.00');
    assert.equal((revenue.driverEarningSnapshot as { earningId: string }).earningId, earning.id);
    // The Driver payable of Part 19 and the Operator payable never mix.
    assert.equal(await ledgerBalance('DRIVER_PAYABLE', [earning.id]), '60');
    assert.equal(await ledgerBalance('OPERATOR_PAYABLE', [earning.id]), '0');
    assert.equal(await ledgerBalance('OPERATOR_PAYABLE', [revenue.id]), '30');
    assert.equal(await ledgerBalance('DRIVER_PAYABLE', [revenue.id]), '0');
    const after = await prisma.driverEarning.findUniqueOrThrow({ where: { id: earning.id } });
    assert.deepEqual(after, earning);

    const reversed = await makeRide(fleet.ride);
    const { id } = (await EarningService.generateForRide(reversed))!;
    await prisma.driverEarning.update({ where: { id }, data: { earningStatus: 'REVERSED' } });
    assert.equal(await generateForRide(reversed), null);
    assert.equal(await issueOf(reversed), 'DRIVER_EARNING_INVALID');
  });

  await test('missing or contradictory input is recorded as an issue, never guessed', async () => {
    const fleet = await makeFleet('issues');
    const unassociated = await makeDriver('unassociated');
    const ride = { ...fleet.ride, rideType: undefined };
    const cases: Array<[string, () => Promise<string>]> = [
      ['OPERATOR_MISSING', () => makeRide({ ...ride, operatorId: null })],
      ['DRIVER_MISSING', () => makeRide({ ...ride, driverId: null })],
      ['ASSOCIATION_INVALID', () => makeRide({ ...ride, driverId: unassociated.driverId })],
      ['FINAL_FARE_MISSING', () => makeRide({ ...ride, withFare: false })],
      ['PAYMENT_MISSING', () => makeRide({ ...ride, payment: null })],
      ['PAYMENT_INVALID', () => makeRide({ ...ride, payment: 'FAILED' })],
      ['FINAL_FARE_INVALID', () => makeRide({ ...ride, breakdown: { components: null } })],
      [
        'AGREEMENT_NOT_FOUND',
        () => makeRide({ ...ride, completedAt: new Date(Date.now() - 26 * DAY) }),
      ],
      [
        'CURRENCY_UNSUPPORTED',
        async () => {
          const id = await makeRide(ride);
          await prisma.payment.update({ where: { rideId: id }, data: { currency: 'USD' } });
          return id;
        },
      ],
    ];
    for (const [code, prepare] of cases) {
      const rideId = await prepare();
      assert.equal(await generateForRide(rideId), null, code);
      assert.equal(await issueOf(rideId), code);
      assert.equal(await revenueOf(rideId), null);
    }
    assert.equal(
      await notified(superAdmin.user.id, 'Operator revenue could not be calculated'),
      true,
    );

    const greedy = await makeFleet('greedy', {
      agreementType: 'HYBRID',
      operatorShareType: 'FIXED',
      operatorShareValue: '90',
    });
    const rideId = await makeRide(greedy.ride);
    assert.equal(await generateForRide(rideId), null);
    assert.equal(await issueOf(rideId), 'ALLOCATION_INVALID', 'a split over 100 % is refused');
    const overview = await call(
      'GET',
      `/admin/operators/${greedy.operatorId}/finance`,
      maker.token,
    );
    assert.equal(overview.body.data.finance.revenueIssues[0].code, 'ALLOCATION_INVALID');
  });

  await test('unfinished and cash Rides produce nothing; so does everything while the feature is off', async () => {
    const fleet = await makeFleet('nothing');
    const cash = await makeRide(fleet.ride);
    await prisma.ride.update({ where: { id: cash }, data: { paymentMethod: 'CASH' } });
    const running = await makeRide(fleet.ride);
    await prisma.ride.update({ where: { id: running }, data: { status: 'IN_PROGRESS' } });
    const off = await makeRide(fleet.ride);
    assert.equal(await generateForRide(cash), null);
    assert.equal(await generateForRide(running), null);
    await prisma.ride.update({ where: { id: running }, data: { status: 'CANCELLED' } });
    await withFlags(financeFlags, { revenueEnabled: false }, async () => {
      assert.equal(await generateForRide(off), null);
      assert.equal(await OperatorFinanceMaintenanceService.recoverMissingRevenue(), 0);
    });
    assert.equal(
      await prisma.operatorRevenue.count({ where: { operatorId: fleet.operatorId } }),
      0,
    );
    assert.equal(await issueOf(off), undefined);
  });

  await test('duplicate and concurrent processing of one Ride creates one revenue', async () => {
    const fleet = await makeFleet('concurrent');
    const rideId = await makeRide(fleet.ride);
    const results = await Promise.all([1, 2, 3, 4].map(() => generateForRide(rideId)));
    assert.equal(results.filter(Boolean).length, 1);
    await generateForRide(rideId);
    const revenue = (await revenueOf(rideId))!;
    await Promise.all([confirm(revenue.id), confirm(revenue.id), confirm(revenue.id)]);
    assert.deepEqual(await eventsOf(revenue.id), ['operator.revenue.recorded']);
    assert.equal(
      await prisma.operatorPayableTransaction.count({ where: { operatorId: fleet.operatorId } }),
      1,
    );
    assert.equal(await ledgerBalance('OPERATOR_PAYABLE', [revenue.id]), '80');
  });

  await test('the original calculation cannot be changed, not even in the database', async () => {
    const fleet = await makeFleet('immutable');
    const revenue = await confirmedRevenue(fleet);
    for (const data of [
      { operatorRevenue: '1' },
      { agreementSnapshot: {} },
      { fareSnapshot: {} },
      { platformCommission: '0' },
    ]) {
      await assert.rejects(prisma.operatorRevenue.update({ where: { id: revenue.id }, data }));
    }
    await assert.rejects(prisma.operatorRevenue.delete({ where: { id: revenue.id } }));
    await assert.rejects(
      prisma.operatorPayableTransaction.updateMany({
        where: { operatorId: fleet.operatorId },
        data: { amount: '1' },
      }),
    );
    await assert.rejects(
      prisma.operatorFinanceHistory.deleteMany({ where: { subjectId: revenue.id } }),
    );
  });

  // ---------------------------------------------------------------------------- payable (§28.3)
  await test('revenue waits for its payment, then for recognition, then for availability', async () => {
    const fleet = await makeFleet('lifecycle');
    const rideId = await makeRide({ ...fleet.ride, payment: 'PENDING' });
    const { id } = (await generateForRide(rideId))!;
    assert.equal((await reloadRevenue(id)).revenueStatus, 'PENDING');
    assert.equal((await summaryOf(fleet)).pendingRevenue, '80.00');
    await withFlags(financeFlags, { payableRecognition: 'UNCONFIRMED' }, async () => {
      await prisma.payment.update({ where: { rideId }, data: { status: 'CAPTURED' } });
      assert.equal(await confirm(id), true);
      const unposted = await reloadRevenue(id);
      assert.equal(unposted.revenueStatus, 'CONFIRMED');
      assert.equal(unposted.ledgerPostedAt, null, 'an unconfirmed liability is not booked');
      assert.equal(await makeAvailable(id), false);
    });
    assert.equal(await OperatorFinanceMaintenanceService.confirmRevenue(), 1);
    assert.equal(await ledgerBalance('OPERATOR_PAYABLE', [id]), '80');
    assert.equal((await summaryOf(fleet)).confirmedRevenue, '80.00');
    await withFlags(financeFlags, { availabilityEnabled: false }, async () =>
      assert.equal(await makeAvailable(id), false),
    );
    await withFlags(financeFlags, { availabilityDelayHours: 24 }, async () =>
      assert.equal(await makeAvailable(id), false),
    );
    const results = await Promise.all([1, 2, 3].map(() => makeAvailable(id)));
    assert.equal(results.filter(Boolean).length, 1);
    const summary = await summaryOf(fleet);
    assert.equal(summary.availableForSettlement, '80.00');
    assert.equal(summary.outstandingBalance, '80.00');
    assert.equal(summary.confirmedRevenue, '0.00');
  });

  await test('holds restrict money without changing it and need two administrators to end', async () => {
    const fleet = await makeFleet('holds');
    const revenue = await availableRevenue(fleet, 40);
    await availableRevenue(fleet, 60);
    const path = `/admin/operators/${fleet.operatorId}/finance/holds`;
    const hold = async (body: object): Promise<string> => {
      const result = await call('POST', path, maker.token, { reason: REASON, ...body });
      expectStatus(result, 201);
      return result.body.data.hold.id;
    };
    const release = async (holdId: string): Promise<void> => {
      const result = await call('POST', `${path}/${holdId}/release`, maker.token, {
        reason: REASON,
      });
      expectStatus(await approveRequest(result, checker), 200);
    };
    const first = await hold({ holdType: 'DISPUTE', operatorRevenueId: revenue.id });
    const second = await hold({ holdType: 'COMPLIANCE', operatorRevenueId: revenue.id }).catch(
      () => null,
    );
    assert.equal(second, null, 'a revenue already on hold is not held again');
    assert.equal((await reloadRevenue(revenue.id)).revenueStatus, 'ON_HOLD');
    let summary = await summaryOf(fleet);
    assert.deepEqual(
      [summary.availableForSettlement, summary.onHoldAmount, summary.outstandingBalance],
      ['60.00', '40.00', '100.00'],
    );
    const amount = await hold({ holdType: 'CONTRACTUAL', amount: '25.00' });
    assert.equal((await summaryOf(fleet)).availableForSettlement, '35.00');
    const all = await hold({ holdType: 'COMPLIANCE' });
    summary = await summaryOf(fleet);
    assert.deepEqual([summary.availableForSettlement, summary.settlementsBlocked], ['0.00', true]);

    const request = await call('POST', `${path}/${all}/release`, maker.token, { reason: REASON });
    assert.ok((await approveRequest(request, maker)).status >= 400);
    expectStatus(await approveRequest(request, checker), 200);
    expectStatus(
      await call('POST', `${path}/${all}/release`, maker.token, { reason: REASON }),
      409,
      'OPERATOR_HOLD_ALREADY_RELEASED',
    );
    await release(amount);
    await release(first);
    const freed = await reloadRevenue(revenue.id);
    assert.equal(freed.revenueStatus, 'AVAILABLE_FOR_SETTLEMENT');
    assert.equal(money(freed.operatorRevenue), '40.00');
    assert.equal((await summaryOf(fleet)).availableForSettlement, '100.00');
    const stored = await prisma.operatorFinancialHold.findUniqueOrThrow({ where: { id: first } });
    assert.deepEqual([stored.releasedBy, stored.approvedBy], [maker.user.id, checker.user.id]);
    for (const body of [
      { holdType: 'DISPUTE', amount: '5', operatorRevenueId: revenue.id },
      { holdType: 'DISPUTE', amount: '0' },
      { holdType: 'OTHER' },
      { holdType: 'DISPUTE', referenceType: 'CASE' },
    ]) {
      expectStatus(await call('POST', path, maker.token, { reason: REASON, ...body }), 422);
    }
    expectStatus(
      await call('POST', path, powerless.token, { reason: REASON, holdType: 'DISPUTE' }),
      403,
    );
  });

  await test('manual adjustments need a key and a second administrator and never overdraw revenue', async () => {
    const fleet = await makeFleet('adjust');
    const revenue = await availableRevenue(fleet, 80);
    const path = `/admin/operators/${fleet.operatorId}/finance/adjustments`;
    const ask = (body: object, headers = key(), token = maker.token): Promise<ApiResult> =>
      call('POST', path, token, { reason: REASON, ...body }, headers);
    const bonus = { adjustmentType: 'BONUS', amount: '10.00', operatorRevenueId: revenue.id };
    expectStatus(await ask(bonus, {}), 400, 'OPERATOR_FINANCE_IDEMPOTENCY_KEY_REQUIRED');
    expectStatus(await ask(bonus, key(), powerless.token), 403);
    expectStatus(await ask(bonus, key(), fleet.token), 403);
    const headers = key();
    const first = await ask(bonus, headers);
    const replay = await ask(bonus, headers);
    assert.equal(replay.body.data.approval.adjustmentId, first.body.data.approval.adjustmentId);
    assert.equal(replay.body.data.approval.replayed, true);
    expectStatus(
      await ask({ ...bonus, amount: '11.00' }, headers),
      409,
      'OPERATOR_FINANCE_IDEMPOTENCY_CONFLICT',
    );
    assert.equal(money((await reloadRevenue(revenue.id)).adjustments), '0.00');
    expectStatus(await approveRequest(first, checker), 200);
    const adjusted = await reloadRevenue(revenue.id);
    assert.deepEqual(
      [adjusted.revenueStatus, money(adjusted.adjustments), money(adjusted.operatorRevenue)],
      ['ADJUSTED', '10.00', '80.00'],
    );
    const { adjustmentId } = first.body.data.approval;
    assert.equal(await ledgerBalance('OPERATOR_PAYABLE', [adjustmentId]), '10');
    assert.equal(await ledgerBalance('FINANCIAL_ADJUSTMENT', [adjustmentId]), '-10');

    expectStatus(
      await ask({ adjustmentType: 'PENALTY', amount: '90.01', operatorRevenueId: revenue.id }),
      422,
      'OPERATOR_ADJUSTMENT_INVALID',
    );
    for (const body of [
      { adjustmentType: 'BONUS' },
      { adjustmentType: 'BONUS', amount: '-5' },
      { adjustmentType: 'REFUND', amount: '5' },
      { adjustmentType: 'REVENUE_REVERSAL', amount: '5', operatorRevenueId: revenue.id },
      { adjustmentType: 'SETTLEMENT_REVERSAL' },
      { adjustmentType: 'BONUS', amount: '1.001' },
    ]) {
      expectStatus(await ask(body), 422);
    }
    // An operator-wide credit belongs to no revenue record.
    const credit = await ask({ adjustmentType: 'COMMERCIAL_CREDIT', amount: '5.00' });
    const rejected = await ask({ adjustmentType: 'DEDUCTION', amount: '1.00' });
    expectStatus(await approveRequest(credit, checker), 200);
    expectStatus(
      await call(
        'POST',
        `/admin/approvals/${rejected.body.data.approval.approvalId}/reject`,
        checker.token,
        { note: REASON },
      ),
      200,
    );
    const summary = await summaryOf(fleet);
    assert.deepEqual(
      [summary.adjustments, summary.availableForSettlement, summary.outstandingBalance],
      ['15.00', '95.00', '95.00'],
    );
    const own = await call('GET', '/operator/finance/adjustments', fleet.token);
    assert.equal(own.body.meta.total, 2, 'a rejected adjustment is not shown to the Operator');

    // A reversal takes exactly what is left, and is stale when that changed while it waited.
    const reversal = await ask({
      adjustmentType: 'REVENUE_REVERSAL',
      operatorRevenueId: revenue.id,
    });
    const penalty = await ask({
      adjustmentType: 'PENALTY',
      amount: '20.00',
      operatorRevenueId: revenue.id,
    });
    expectStatus(await approveRequest(penalty, checker), 200);
    expectStatus(await approveRequest(reversal, checker), 409, 'ADMIN_APPROVAL_STALE');
    const last = await ask({ adjustmentType: 'REVENUE_REVERSAL', operatorRevenueId: revenue.id });
    expectStatus(await approveRequest(last, checker), 200);
    assert.equal((await reloadRevenue(revenue.id)).revenueStatus, 'REVERSED');
    assert.deepEqual(await eventsOf(revenue.id), [
      'operator.revenue.recorded',
      'operator.revenue.reversed',
    ]);
    expectStatus(
      await ask({ adjustmentType: 'BONUS', amount: '1', operatorRevenueId: revenue.id }),
      422,
    );
  });

  // -------------------------------------------------------------- refunds and disputes (§18)
  const refund = async (rideId: string, amount: string) => {
    const payment = await prisma.payment.findUniqueOrThrow({ where: { rideId } });
    const row = await prisma.paymentRefund.create({
      data: {
        paymentId: payment.id,
        provider: payment.provider,
        amount,
        currency: 'EUR',
        status: 'SUCCEEDED',
        idempotencyKey: crypto.randomUUID(),
        refundId: `part21-${crypto.randomUUID()}`,
      },
    });
    return { payment, row };
  };

  await test('refunds reduce revenue in proportion to the fare, once, and reverse it when complete', async () => {
    const fleet = await makeFleet('refunds');
    const revenue = await availableRevenue(fleet, 80);
    const { payment } = await refund(revenue.rideId, '25.00');
    await Promise.all([1, 2, 3].map(() => OperatorImpactService.syncPayment(payment.id)));
    let current = await reloadRevenue(revenue.id);
    assert.deepEqual([current.revenueStatus, money(current.adjustments)], ['ADJUSTED', '-20.00']);
    const { row } = await refund(revenue.rideId, '75.00');
    await OperatorFinanceIntegrationService.onRefundSucceeded({ refundId: row.refundId });
    await OperatorFinanceIntegrationService.onRefundSucceeded({ refundId: row.refundId });
    await OperatorFinanceIntegrationService.onRefundSucceeded({ refundId: 'unknown' });
    current = await reloadRevenue(revenue.id);
    assert.deepEqual([current.revenueStatus, money(current.adjustments)], ['REVERSED', '-80.00']);
    const adjustments = await prisma.operatorSettlementAdjustment.findMany({
      where: { operatorRevenueId: revenue.id },
    });
    assert.equal(adjustments.length, 2);
    assert.equal(
      await ledgerBalance('OPERATOR_PAYABLE', [revenue.id, ...adjustments.map(({ id }) => id)]),
      '0',
    );
    assert.equal((await summaryOf(fleet)).reversedAmount, '80.00');
    assert.equal(await notified(fleet.user.id, 'Revenue reversed'), true);
  });

  await test('refunds that complete in another order than they were requested are all counted', async () => {
    const fleet = await makeFleet('refund-order');
    const revenue = await availableRevenue(fleet, 80);
    const { payment, row: first } = await refund(revenue.rideId, '25.00');
    await prisma.paymentRefund.update({ where: { id: first.id }, data: { status: 'PENDING' } });
    await refund(revenue.rideId, '50.00');
    await OperatorImpactService.syncPayment(payment.id);
    assert.equal(money((await reloadRevenue(revenue.id)).adjustments), '-40.00');
    await prisma.paymentRefund.update({ where: { id: first.id }, data: { status: 'SUCCEEDED' } });
    assert.deepEqual(await OperatorImpactService.pendingPayments(500), [payment.id]);
    await OperatorImpactService.syncPayment(payment.id);
    await OperatorImpactService.syncPayment(payment.id);
    assert.equal(money((await reloadRevenue(revenue.id)).adjustments), '-60.00');
    assert.deepEqual(await OperatorImpactService.pendingPayments(500), []);
  });

  await test('without an approved rule a refund only holds the revenue for a decision', () =>
    withFlags(financeFlags, { refundAdjustmentEnabled: false }, async () => {
      const fleet = await makeFleet('refund-review');
      const revenue = await availableRevenue(fleet, 80);
      const { payment, row } = await refund(revenue.rideId, '50.00');
      assert.deepEqual(await OperatorImpactService.pendingPayments(500), [payment.id]);
      assert.equal(await OperatorFinanceMaintenanceService.applyPendingImpacts(), 1);
      assert.deepEqual(await OperatorImpactService.pendingPayments(500), []);
      const held = await reloadRevenue(revenue.id);
      assert.deepEqual([held.revenueStatus, money(held.adjustments)], ['ON_HOLD', '0.00']);
      await OperatorFinanceReconciliationService.run();
      const finding = () =>
        prisma.operatorFinanceReconciliationRecord.findFirstOrThrow({
          where: { operatorId: fleet.operatorId, check: 'REFUND_REVIEW_REQUIRED' },
        });
      assert.equal((await finding()).status, 'OPEN');

      const hold = await prisma.operatorFinancialHold.findFirstOrThrow({
        where: { operatorRevenueId: revenue.id, referenceId: row.id },
      });
      const release = await call(
        'POST',
        `/admin/operators/${fleet.operatorId}/finance/holds/${hold.id}/release`,
        maker.token,
        { reason: 'The platform bears this refund' },
      );
      expectStatus(await approveRequest(release, checker), 200);
      await OperatorFinanceReconciliationService.run();
      assert.equal((await finding()).status, 'RESOLVED');
      financeFlags.refundAdjustmentEnabled = true;
      await OperatorImpactService.syncPayment(payment.id);
      const kept = await reloadRevenue(revenue.id);
      assert.deepEqual(
        [kept.revenueStatus, money(kept.adjustments)],
        ['AVAILABLE_FOR_SETTLEMENT', '0.00'],
        'a refund a person decided is not deducted later',
      );
    }));

  await test('only the final allocation of a chargeback costs the Operator, and it can be reversed', async () => {
    const fleet = await makeFleet('chargeback');
    const revenue = await availableRevenue(fleet, 80);
    const { paymentId } = revenue;
    const disputeReference = `dp-${RUN}`;
    const apply = (stage: 'OPENED' | 'LOST' | 'FINAL_ALLOCATION' | 'REVERSED', amount?: string) =>
      OperatorImpactService.applyChargeback({
        disputeReference,
        paymentId,
        stage,
        ...(amount && { allocatedAmount: new Prisma.Decimal(amount) }),
      });
    assert.equal(await apply('OPENED'), true);
    await apply('LOST');
    assert.equal(await apply('OPENED'), false, 'an earlier stage that arrives late is ignored');
    const held = await reloadRevenue(revenue.id);
    assert.deepEqual([held.revenueStatus, money(held.adjustments)], ['ON_HOLD', '0.00']);
    await assert.rejects(apply('FINAL_ALLOCATION'));
    await assert.rejects(apply('FINAL_ALLOCATION', '80.01'));
    await withFlags(financeFlags, { chargebackAdjustmentEnabled: false }, async () => {
      await apply('FINAL_ALLOCATION', '30');
      assert.equal((await reloadRevenue(revenue.id)).revenueStatus, 'ON_HOLD');
    });
    await apply('FINAL_ALLOCATION', '30');
    await apply('FINAL_ALLOCATION', '30');
    const charged = await reloadRevenue(revenue.id);
    assert.deepEqual([charged.revenueStatus, money(charged.adjustments)], ['ADJUSTED', '-30.00']);
    await apply('REVERSED');
    assert.equal(money((await reloadRevenue(revenue.id)).adjustments), '0.00');
    assert.equal((await summaryOf(fleet)).outstandingBalance, '80.00');

    const won = await availableRevenue(fleet, 40);
    await prisma.payment.update({ where: { id: won.paymentId }, data: { status: 'DISPUTED' } });
    await OperatorImpactService.syncPayment(won.paymentId);
    assert.equal((await reloadRevenue(won.id)).revenueStatus, 'ON_HOLD');
    await OperatorImpactService.applyChargeback({
      disputeReference: `payment:${won.paymentId}`,
      paymentId: won.paymentId,
      stage: 'WON',
    });
    const free = await reloadRevenue(won.id);
    assert.deepEqual(
      [free.revenueStatus, money(free.adjustments)],
      ['AVAILABLE_FOR_SETTLEMENT', '0.00'],
    );
  });

  await test('a chargeback of the whole revenue can be repeated and is given back when it is reversed', async () => {
    const fleet = await makeFleet('chargeback-full');
    for (const available of [true, false]) {
      const revenue = await (available ? availableRevenue(fleet, 80) : confirmedRevenue(fleet));
      const before = await reloadRevenue(revenue.id);
      const { paymentId } = before;
      const amount = before.operatorRevenue;
      const dispute = { disputeReference: `dp-full-${available}-${RUN}`, paymentId };
      const allocate = (allocatedAmount: Prisma.Decimal) =>
        OperatorImpactService.applyChargeback({
          ...dispute,
          stage: 'FINAL_ALLOCATION',
          allocatedAmount,
        });
      await allocate(amount);
      await allocate(amount);
      await assert.rejects(allocate(amount.minus(1)), 'a decided allocation is not changed');
      const charged = await reloadRevenue(revenue.id);
      assert.deepEqual(
        [charged.revenueStatus, charged.adjustments.negated().toFixed(2)],
        ['REVERSED', amount.toFixed(2)],
      );
      await OperatorImpactService.applyChargeback({ ...dispute, stage: 'REVERSED' });
      await OperatorImpactService.applyChargeback({ ...dispute, stage: 'REVERSED' });
      const restored = await reloadRevenue(revenue.id);
      assert.deepEqual(
        [restored.revenueStatus, money(restored.adjustments)],
        [available ? 'ADJUSTED' : 'CONFIRMED', '0.00'],
      );
    }
    await OperatorFinanceReconciliationService.run();
    assert.equal(
      await prisma.operatorFinanceReconciliationRecord.count({
        where: { operatorId: fleet.operatorId, status: { not: 'RESOLVED' } },
      }),
      0,
    );
  });

  // -------------------------------------------------------------------------- access (§28.5)
  await test('an Operator sees only its own revenue, and a Fleet Manager only with the permission', async () => {
    const fleet = await makeFleet('access');
    const other = await makeFleet('access-other');
    const revenue = await confirmedRevenue(fleet);
    const foreign = await confirmedRevenue(other);
    expectStatus(
      await call('GET', `/operator/finance/revenue?operatorId=${other.operatorId}`, fleet.token),
      403,
      'RBAC_RESOURCE_FORBIDDEN',
    );
    const list = await call('GET', '/operator/finance/revenue', fleet.token);
    assert.deepEqual(
      list.body.data.revenue.map((row: { id: string }) => row.id),
      [revenue.id],
    );
    expectStatus(await call('GET', `/operator/finance/revenue/${revenue.id}`, fleet.token), 200);
    expectStatus(
      await call('GET', `/operator/finance/revenue/${foreign.id}`, fleet.token),
      404,
      'OPERATOR_REVENUE_NOT_FOUND',
    );
    const filtered = await call(
      'GET',
      `/operator/finance/revenue?revenueStatus=CONFIRMED&driverId=${fleet.driver.driverId}&agreementId=${revenue.commercialAgreementId}&currency=EUR&rideReference=${revenue.rideReference}`,
      fleet.token,
    );
    assert.equal(filtered.body.meta.total, 1);
    expectStatus(
      await call('GET', '/operator/finance/revenue?from=2026-02-01&to=2026-01-01', fleet.token),
      422,
    );

    const viewer = await makeManager('viewer', fleet.operatorId, ['OPERATOR_FINANCE_VIEW']);
    const earningsOnly = await makeManager('earnings', fleet.operatorId, ['EARNING_VIEW']);
    const paths = ['summary', 'revenue', 'reports', 'driver-earnings', 'settlements'];
    const allowed = async (account: Account): Promise<string[]> => {
      const results = await Promise.all(
        paths.map((path) => call('GET', `/fleet/finance/${path}`, account.token)),
      );
      return paths.filter((_path, index) => results[index].status === 200);
    };
    assert.deepEqual(await allowed(viewer), ['summary', 'revenue', 'reports']);
    assert.deepEqual(await allowed(earningsOnly), ['driver-earnings']);
    const report = await call('GET', '/fleet/finance/reports', viewer.token);
    assert.equal('settlements' in report.body.data.report, false);
    const seen = await call('GET', '/fleet/finance/revenue', viewer.token);
    assert.equal(seen.body.data.revenue[0].operatorId, fleet.operatorId);
    await prisma.operatorMember.updateMany({
      where: { userId: viewer.user.id },
      data: { status: 'SUSPENDED' },
    });
    assert.deepEqual(await allowed(viewer), []);
    for (const token of [viewer.token, fleet.driver.token, customer.token]) {
      expectStatus(await call('GET', '/operator/finance/summary', token), 403);
    }
    expectStatus(await call('GET', '/operator/finance/summary'), 401);
  });

  await test('administrators need the finance permission; a Super Admin has it', async () => {
    const fleet = await makeFleet('admin-access');
    const revenue = await confirmedRevenue(fleet);
    const paths = [
      '/admin/operators/finance',
      `/admin/operators/${fleet.operatorId}/finance`,
      '/admin/operator-revenue',
      `/admin/operator-revenue/${revenue.id}`,
      '/admin/operator-agreements',
    ];
    for (const path of paths) {
      expectStatus(await call('GET', path, powerless.token), 403);
      expectStatus(await call('GET', path, fleet.token), 403);
      expectStatus(await call('GET', path), 401);
      expectStatus(await call('GET', path, maker.token), 200);
      expectStatus(await call('GET', path, superAdmin.token), 200);
    }
    const detail = await call('GET', `/admin/operator-revenue/${revenue.id}`, maker.token);
    assert.equal(detail.body.data.revenue.payableTransactions.length, 1);
    assert.equal(detail.body.data.revenue.history.length, 4);
    const listed = await call(
      'GET',
      `/admin/operator-revenue?operatorId=${fleet.operatorId}`,
      maker.token,
    );
    assert.equal(listed.body.meta.total, 1);
    const found = await call(
      'GET',
      `/admin/operators/finance?search=${encodeURIComponent('P19 admin-access')}`,
      maker.token,
    );
    assert.equal(found.body.data.operators[0].totalOperatorRevenue, '80.00');
    expectStatus(
      await call('GET', `/admin/operators/${crypto.randomUUID()}/finance`, maker.token),
      404,
    );
  });

  // -------------------------------------------------------------------- integration (§28.6)
  await test('Part 13, 16, 17, 19 and 21 events drive the revenue, in any order and more than once', async () => {
    registerDomainEventSubscribers();
    const fleet = await makeFleet('events', {
      revenueModel: 'ELIGIBLE_FARE_LESS_DRIVER_EARNING',
    });
    await seedPolicy(fleet.operatorId, { commissionValue: '50' });
    const rideId = await makeRide({ ...fleet.ride, withFare: false, payment: 'PENDING' });
    await prisma.ride.update({ where: { id: rideId }, data: { status: 'IN_PROGRESS' } });
    const publish = async (eventName: string, payload: object, aggregateId = rideId) => {
      await enqueueOutboxEvent(prisma, {
        eventName,
        aggregateType: 'RIDE',
        aggregateId,
        actorType: 'SYSTEM',
        actorId: null,
        payload: { rideId, ...payload },
      });
      await relayOutboxEvents(1000);
    };
    await addFare(rideId, fleet.ride);
    await publish('fare.final.calculated', {});
    assert.equal(await revenueOf(rideId), null, 'the Ride is not completed yet');
    await prisma.ride.update({ where: { id: rideId }, data: { status: 'COMPLETED' } });
    await publish('ride.completed', {});
    await publish('ride.completed', {});
    // Part 19 creates the earning and Part 17 collects the payment; their events complete the rest.
    await relayOutboxEvents(1000);
    await relayOutboxEvents(1000);
    const created = await revenueOf(rideId);
    assert.ok(created, 'the revenue follows the earning');
    const payment = await prisma.payment.findUniqueOrThrow({ where: { rideId } });
    assert.ok(['CAPTURED', 'SUCCEEDED'].includes(payment.status));
    assert.deepEqual(
      [created.revenueStatus, money(created.operatorRevenue)],
      ['CONFIRMED', '30.00'],
    );

    const late = await makeRide({ ...fleet.ride, payment: 'PENDING' });
    await EarningService.generateForRide(late);
    const pending = (await generateForRide(late))!;
    const { id: latePayment } = await prisma.payment.update({
      where: { rideId: late },
      data: { status: 'CAPTURED' },
    });
    await publish('payment.captured', { rideId: late, paymentId: latePayment }, latePayment);
    await publish('payment.captured', { rideId: late, paymentId: latePayment }, latePayment);
    assert.equal((await reloadRevenue(pending.id)).revenueStatus, 'CONFIRMED');

    const { row } = await refund(rideId, '50.00');
    await publishRefundDomainEvent(prisma, payment, row, 'payment.refund.succeeded');
    await relayOutboxEvents(1000);
    await publish('refund.succeeded', { refundId: row.refundId });
    const refunded = await reloadRevenue(created.id);
    assert.equal(money(refunded.adjustments), '-15.00');
    await prisma.payment.update({ where: { id: payment.id }, data: { status: 'DISPUTED' } });
    await publish('payment.disputed', { paymentId: payment.id }, payment.id);
    assert.equal((await reloadRevenue(created.id)).revenueStatus, 'ON_HOLD');
  });

  await test('maintenance recovers what a stopped worker missed, on any number of workers', async () => {
    const fleet = await makeFleet('recovery');
    const second = await addDriver(fleet, 'second');
    const missed = await makeRide(fleet.ride);
    const unpaid = await makeRide({
      ...fleet.ride,
      driverId: second.driverId,
      payment: 'PENDING',
    });
    await generateForRide(unpaid);
    await prisma.payment.update({ where: { rideId: unpaid }, data: { status: 'SUCCEEDED' } });
    await Promise.all([
      OperatorFinanceMaintenanceService.run(),
      OperatorFinanceMaintenanceService.run(),
    ]);
    await OperatorFinanceMaintenanceService.run();
    for (const rideId of [missed, unpaid]) {
      const revenue = await revenueOf(rideId);
      assert.equal(revenue?.revenueStatus, 'AVAILABLE_FOR_SETTLEMENT');
      assert.equal(await ledgerBalance('OPERATOR_PAYABLE', [revenue.id]), '80');
    }
    const report = await call(
      'GET',
      `/operator/finance/reports?period=month&driverId=${second.driverId}`,
      fleet.token,
    );
    const { statement, driverSummaries, rides } = report.body.data.report;
    assert.equal(statement.closingBalance, '160.00');
    assert.equal(driverSummaries.length, 1);
    assert.equal(rides.length, 1);
  });

  await test('a Driver who changes Operator keeps earlier revenue with the earlier Operator', async () => {
    const fleet = await makeFleet('mover');
    const next = await makeFleet('mover-next');
    const { driverId } = fleet.driver;
    const before = await makeRide({ ...fleet.ride, completedAt: new Date(Date.now() - 2 * DAY) });
    await prisma.driverOperatorAssociation.updateMany({
      where: { driverProfileId: driverId },
      data: { status: 'TERMINATED', terminatedAt: new Date(Date.now() - DAY) },
    });
    await associate(driverId, next.operatorId);
    await generateForRide(before);
    assert.equal((await revenueOf(before))?.operatorId, fleet.operatorId);
    const wrong = await makeRide(fleet.ride);
    assert.equal(await generateForRide(wrong), null);
    assert.equal(await issueOf(wrong), 'ASSOCIATION_INVALID');
    const after = await makeRide({ driverId, operatorId: next.operatorId });
    await generateForRide(after);
    assert.equal((await revenueOf(after))?.operatorId, next.operatorId);
  });
});
