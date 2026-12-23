import './helpers/isolated-redis-db';
import './helpers/part19-env';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { config } from '../src/config';
import prisma from '../src/config/db';
import { EarningIntegrationService } from '../src/modules/earning/earning.integration.service';
import { EarningMaintenanceService } from '../src/modules/earning/earning.maintenance.service';
import { EarningReconciliationService } from '../src/modules/earning/earning.reconciliation.service';
import { EarningService } from '../src/modules/earning/earning.service';
import { registerDomainEventSubscribers } from '../src/modules/events/subscribers';
import { relayOutboxEvents } from '../src/modules/events/outbox.relay';
import { publishRefundDomainEvent } from '../src/modules/payment/payment.events';
import { PricingAdjustmentService } from '../src/modules/pricing/pricing.adjustment.service';
import {
  RUN,
  addFare,
  approveRequest,
  associate,
  availableEarning,
  call,
  component,
  expectStatus,
  key,
  ledgerBalance,
  makeAdmin,
  makeCustomer,
  makeDriver,
  makeManager,
  makeOperator,
  makeRide,
  policyBody,
  refundRide,
  runSuite,
  seedPolicy,
  test,
} from './helpers/part19-fixtures';

type Mutable<T> = { -readonly [K in keyof T]: T[K] };
const flags = config.driverEarnings as Mutable<typeof config.driverEarnings>;
const REASON = 'Checked against the ride record';

runSuite('Part 19 earnings test', async () => {
  const operatorA = await makeOperator('operator-a');
  const operatorB = await makeOperator('operator-b');
  const driverA = await makeDriver('driver-a', operatorA.operatorId);
  const driverB = await makeDriver('driver-b', operatorB.operatorId);
  const maker = await makeAdmin('maker', [
    'admin:earning:view',
    'admin:earning:hold',
    'admin:earning:release',
    'admin:earning-policy:view',
    'admin:earning-policy:manage',
    'admin:financial-adjustment:create',
  ]);
  const checker = await makeAdmin('checker', [
    'admin:earning:release',
    'admin:financial-adjustment:approve',
    'admin:approval:view',
  ]);
  const powerless = await makeAdmin('powerless', []);
  const customer = await makeCustomer('customer');
  const viewer = await makeManager('viewer', operatorA.operatorId, ['EARNING_VIEW']);
  const vehicleManager = await makeManager('vehicles', operatorA.operatorId, ['VEHICLE_VIEW']);
  const policyA = await seedPolicy(operatorA.operatorId);
  await seedPolicy(operatorB.operatorId);
  const forA = { driverId: driverA.driverId, operatorId: operatorA.operatorId };
  const reload = (id: string) => prisma.driverEarning.findUniqueOrThrow({ where: { id } });
  const earningOf = (rideId: string) => prisma.driverEarning.findUnique({ where: { rideId } });
  const issueOf = (rideId: string) => prisma.driverEarningIssue.findUnique({ where: { rideId } });
  const eventsOf = async (aggregateId: string): Promise<string[]> =>
    (
      await prisma.outboxEvent.findMany({ where: { aggregateId }, orderBy: { occurredAt: 'asc' } })
    ).map((row) => row.eventName);

  // ------------------------------------------------------------------------- calculation
  await test('a completed Ride produces one earning with the exact calculation, snapshot, ledger entry and event', async () => {
    const rideId = await makeRide({ ...forA, fare: 25.55 });
    await EarningIntegrationService.onRideCompleted({ rideId }, rideId);
    const earning = (await earningOf(rideId))!;
    assert.equal(earning.driverId, driverA.driverId);
    assert.equal(earning.operatorId, operatorA.operatorId);
    assert.equal(earning.grossEligibleAmount.toFixed(2), '25.55');
    assert.equal(earning.platformCommission.toFixed(2), '5.11');
    assert.equal(earning.netEarningAmount.toFixed(2), '20.44');
    assert.equal(earning.earningStatus, 'PENDING');
    assert.equal(earning.earningPolicyId, policyA.id);
    assert.equal(
      (earning.earningPolicySnapshot as { commissionValue: string }).commissionValue,
      '20',
    );
    assert.ok(earning.ledgerTransactionId);
    assert.equal(await ledgerBalance('DRIVER_PAYABLE', [earning.id]), '20.44');
    assert.deepEqual(await eventsOf(earning.id), ['earning.created']);
    const user = await prisma.wallet.count({ where: { userId: driverA.user.id } });
    assert.equal(user, 0, 'no Driver Wallet is created');
  });

  await test('duplicate and concurrent completion events never create a second earning or posting', async () => {
    const rideId = await makeRide(forA);
    await Promise.all(
      Array.from({ length: 8 }, () =>
        EarningIntegrationService.onRideCompleted({ rideId }, rideId),
      ),
    );
    await EarningIntegrationService.onRideCompleted({}, rideId);
    assert.equal(await prisma.driverEarning.count({ where: { rideId } }), 1);
    const earning = (await earningOf(rideId))!;
    assert.equal(await prisma.ledgerTransaction.count({ where: { sourceId: earning.id } }), 1);
    assert.deepEqual(await eventsOf(earning.id), ['earning.created']);
  });

  await test('FIXED, DISTANCE_BASED, TIME_BASED and HYBRID policies calculate from the final fare', async () => {
    const cases = [
      [
        {
          earningType: 'FIXED',
          fixedAmount: '12.50',
          percentageRate: null,
          commissionType: 'FIXED',
          commissionValue: '2.25',
        },
        '10.25',
      ],
      [
        {
          earningType: 'DISTANCE_BASED',
          perKmRate: '1.2345',
          percentageRate: null,
          commissionType: 'NONE',
          commissionValue: '0',
        },
        '12.35',
      ],
      [
        {
          earningType: 'TIME_BASED',
          perMinuteRate: '0.3333',
          percentageRate: null,
          commissionType: 'NONE',
          commissionValue: '0',
        },
        '6.67',
      ],
      [
        {
          earningType: 'HYBRID',
          fixedAmount: '1',
          percentageRate: '10',
          perKmRate: '0.5',
          perMinuteRate: '0.1',
          commissionType: 'PERCENTAGE',
          commissionValue: '10',
          fixedDeduction: '0.20',
        },
        '16.00',
      ],
      [
        {
          earningType: 'FIXED',
          fixedAmount: '5',
          percentageRate: null,
          commissionType: 'FIXED',
          commissionValue: '9',
        },
        '0.00',
      ],
    ] as const;
    for (const [terms, net] of cases) {
      const operator = await makeOperator(`calc-${crypto.randomBytes(3).toString('hex')}`);
      const driver = await makeDriver(
        `calc-${crypto.randomBytes(3).toString('hex')}`,
        operator.operatorId,
      );
      await seedPolicy(operator.operatorId, terms);
      const rideId = await makeRide({ driverId: driver.driverId, operatorId: operator.operatorId });
      const earning = await EarningService.generateForRide(rideId);
      assert.equal(earning?.netEarningAmount.toFixed(2), net, terms.earningType);
    }
  });

  await test('only configured fare components count, included tax is removed and discounts reduce the base', async () => {
    const operator = await makeOperator('components');
    const driver = await makeDriver('components', operator.operatorId);
    await seedPolicy(operator.operatorId, {
      commissionType: 'NONE',
      commissionValue: '0',
      eligibleFareComponents: ['BASE_FARE', 'DISTANCE_FARE', 'DISCOUNT'],
    });
    const rideId = await makeRide({
      driverId: driver.driverId,
      operatorId: operator.operatorId,
      fare: 30,
      components: [
        component('BASE_FARE', 10.6, { taxable: true }),
        component('DISTANCE_FARE', 21.2, { taxable: true }),
        component('BOOKING_FEE', 3),
        component('DISCOUNT', 4, { direction: 'DEDUCTION' }),
      ],
      breakdown: { taxSnapshot: { applied: true, mode: 'INCLUSIVE', rate: 0.06 } },
    });
    const earning = await EarningService.generateForRide(rideId);
    assert.equal(earning?.netEarningAmount.toFixed(2), '26.00');
  });

  // --------------------------------------------------------------------------- failures
  await test('a Ride that is not completed is ignored; a missing fare is recorded and recovers', async () => {
    const open = await makeRide(forA);
    await prisma.ride.update({ where: { id: open }, data: { status: 'IN_PROGRESS' } });
    assert.equal(await EarningService.generateForRide(open), null);
    assert.equal(await issueOf(open), null);

    const rideId = await makeRide({ ...forA, withFare: false });
    assert.equal(await EarningService.generateForRide(rideId), null);
    assert.equal((await issueOf(rideId))?.code, 'FINAL_FARE_MISSING');
    await addFare(rideId, forA);
    assert.ok(await EarningService.generateForRide(rideId));
    assert.equal((await issueOf(rideId))?.status, 'RESOLVED');
  });

  await test('missing Driver, Operator, association or policy never produces an earning', async () => {
    const lonely = await makeOperator('no-policy');
    const driver = await makeDriver('no-policy', lonely.operatorId);
    const cases = [
      [{ driverId: null, operatorId: operatorA.operatorId }, 'DRIVER_MISSING'],
      [{ driverId: driverA.driverId, operatorId: null }, 'OPERATOR_CONTEXT_MISSING'],
      [{ driverId: driverA.driverId, operatorId: operatorB.operatorId }, 'ASSOCIATION_INVALID'],
      [{ driverId: driver.driverId, operatorId: lonely.operatorId }, 'POLICY_NOT_FOUND'],
    ] as const;
    for (const [context, code] of cases) {
      const rideId = await makeRide(context);
      assert.equal(await EarningService.generateForRide(rideId), null);
      assert.equal((await issueOf(rideId))?.code, code);
      assert.equal(await earningOf(rideId), null);
    }
    const left = await makeDriver('left', operatorA.operatorId);
    await prisma.driverOperatorAssociation.updateMany({
      where: { driverProfileId: left.driverId },
      data: { status: 'TERMINATED', terminatedAt: new Date(Date.now() - 86_400_000) },
    });
    const context = { driverId: left.driverId, operatorId: operatorA.operatorId };
    const after = await makeRide(context);
    assert.equal(await EarningService.generateForRide(after), null);
    assert.equal((await issueOf(after))?.code, 'ASSOCIATION_INVALID');
    const before = await makeRide({
      ...context,
      completedAt: new Date(Date.now() - 2 * 86_400_000),
    });
    assert.ok(await EarningService.generateForRide(before), 'it was active during that Ride');
    const listed = await call('GET', '/admin/earnings/issues?limit=100', maker.token);
    expectStatus(listed, 200);
    assert.ok(listed.body.data.issues.length >= 4);
  });

  // ---------------------------------------------------------------------------- policies
  await test('a policy change is a new version, applies from activation and never touches earlier Rides', async () => {
    const operator = await makeOperator('versions');
    const driver = await makeDriver('versions', operator.operatorId);
    const scope = { applicableOperators: [operator.operatorId] };
    const created = await call('POST', '/admin/earning-policies', maker.token, policyBody(scope));
    expectStatus(created, 201);
    const v1 = created.body.data.policy;
    assert.equal(v1.status, 'DRAFT');
    assert.equal(v1.version, 1);
    const activated = await call('POST', `/admin/earning-policies/${v1.id}/activate`, maker.token);
    expectStatus(activated, 200);
    assert.ok(
      new Date(activated.body.data.policy.effectiveFrom).getTime() > Date.now() - 10_000,
      'not retroactive',
    );
    expectStatus(
      await call('POST', `/admin/earning-policies/${v1.id}/activate`, maker.token),
      409,
      'EARNING_POLICY_INVALID_TRANSITION',
    );
    const ride1 = await makeRide({ driverId: driver.driverId, operatorId: operator.operatorId });

    const second = await call(
      'POST',
      `/admin/earning-policies/${v1.id}/versions`,
      maker.token,
      policyBody({ ...scope, commissionValue: '30' }),
    );
    expectStatus(second, 201);
    assert.equal(second.body.data.policy.version, 2);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expectStatus(
      await call(
        'POST',
        `/admin/earning-policies/${second.body.data.policy.id}/activate`,
        maker.token,
      ),
      200,
    );
    const old = await prisma.driverEarningPolicy.findUniqueOrThrow({ where: { id: v1.id } });
    assert.equal(old.status, 'SUPERSEDED');
    assert.ok(old.effectiveUntil);
    const ride2 = await makeRide({ driverId: driver.driverId, operatorId: operator.operatorId });

    // The first Ride is processed late, after the new version, and keeps the version it completed under.
    assert.equal(
      (await EarningService.generateForRide(ride1))?.netEarningAmount.toFixed(2),
      '80.00',
    );
    assert.equal(
      (await EarningService.generateForRide(ride2))?.netEarningAmount.toFixed(2),
      '70.00',
    );
    assert.equal((await earningOf(ride1))?.earningPolicyVersion, 1);
    await assert.rejects(
      () =>
        prisma.driverEarningPolicy.update({ where: { id: v1.id }, data: { commissionValue: 1 } }),
      'published terms are immutable',
    );
    expectStatus(
      await call(
        'POST',
        `/admin/earning-policies/${second.body.data.policy.id}/deactivate`,
        maker.token,
      ),
      200,
    );
    const listed = await call(
      'GET',
      `/admin/earning-policies?policyKey=${v1.policyKey}`,
      maker.token,
    );
    assert.equal(listed.body.data.policies.length, 2);
    expectStatus(await call('GET', `/admin/earning-policies/${v1.id}`, maker.token), 200);
  });

  await test('a draft that was discarded never applies, not even to a Ride inside its dates', async () => {
    const operator = await makeOperator('discarded');
    const driver = await makeDriver('discarded', operator.operatorId);
    const draft = await call(
      'POST',
      '/admin/earning-policies',
      maker.token,
      policyBody({
        applicableOperators: [operator.operatorId],
        effectiveFrom: new Date(Date.now() - 86_400_000).toISOString(),
      }),
    );
    expectStatus(draft, 201);
    const { id } = draft.body.data.policy;
    expectStatus(await call('POST', `/admin/earning-policies/${id}/deactivate`, maker.token), 200);
    const rideId = await makeRide({
      driverId: driver.driverId,
      operatorId: operator.operatorId,
      completedAt: new Date(Date.now() - 3_600_000),
    });
    assert.equal(await EarningService.generateForRide(rideId), null);
    assert.equal((await issueOf(rideId))?.code, 'POLICY_NOT_FOUND');
  });

  await test('overlapping policies resolve to the most specific one, whatever the order they were made', async () => {
    const operator = await makeOperator('specific');
    const driver = await makeDriver('specific', operator.operatorId);
    const context = { driverId: driver.driverId, operatorId: operator.operatorId };
    const exact = await seedPolicy(operator.operatorId, {
      commissionValue: '5',
      applicableRideTypes: ['STANDARD'],
      effectiveFrom: new Date(Date.now() - 25 * 86_400_000),
    });
    const general = await seedPolicy(operator.operatorId, { commissionValue: '15' });
    await seedPolicy(operator.operatorId, {
      applicableOperators: [],
      applicableRideTypes: ['STANDARD'],
      commissionValue: '50',
      name: `Global ${RUN}`,
    });
    assert.equal(
      (await EarningService.generateForRide(await makeRide(context)))?.earningPolicyId,
      exact.id,
    );
    assert.equal(
      (await EarningService.generateForRide(await makeRide({ ...context, rideType: 'SCHEDULED' })))
        ?.earningPolicyId,
      general.id,
    );
  });

  await test('incomplete or impossible policies are refused', async () => {
    const send = (body: object) =>
      call('POST', '/admin/earning-policies', maker.token, policyBody(body));
    expectStatus(await send({ percentageRate: undefined }), 422, 'EARNING_POLICY_INVALID');
    expectStatus(await send({ eligibleFareComponents: [] }), 422, 'EARNING_POLICY_INVALID');
    expectStatus(await send({ commissionValue: '101' }), 422, 'EARNING_POLICY_INVALID');
    expectStatus(await send({ earningType: 'HYBRID' }), 422, 'EARNING_POLICY_INVALID');
    expectStatus(
      await send({ effectiveUntil: '2020-01-01T00:00:00Z' }),
      422,
      'EARNING_POLICY_INVALID',
    );
    expectStatus(await send({ applicableOperators: ['nobody'] }), 422, 'EARNING_POLICY_INVALID');
    assert.ok([400, 422].includes((await send({ percentageRate: '-1' })).status));
    expectStatus(
      await call('GET', '/admin/earning-policies/unknown', maker.token),
      404,
      'EARNING_POLICY_NOT_FOUND',
    );
  });

  await test('an Operator manages only its own policies, and only when the business enabled it', async () => {
    const created = await call(
      'POST',
      '/operator/earning-policies',
      operatorA.token,
      policyBody({ applicableOperators: [operatorB.operatorId] }),
    );
    expectStatus(created, 201);
    const { policy } = created.body.data;
    assert.deepEqual(policy.applicableOperators, [operatorA.operatorId], 'never another Operator');
    expectStatus(
      await call('GET', `/operator/earning-policies/${policy.id}`, operatorA.token),
      200,
    );
    expectStatus(
      await call('GET', `/operator/earning-policies/${policy.id}`, operatorB.token),
      404,
    );
    expectStatus(
      await call(
        'POST',
        `/operator/earning-policies/${policy.id}/versions`,
        operatorA.token,
        policyBody(),
      ),
      201,
    );
    const byOperator = (action: 'activate' | 'deactivate') =>
      call('POST', `/operator/earning-policies/${policy.id}/${action}`, operatorA.token);
    // While the platform pays, only an administrator puts a policy in or out of force.
    expectStatus(await byOperator('activate'), 403, 'EARNING_POLICY_ADMIN_APPROVAL_REQUIRED');
    expectStatus(await byOperator('deactivate'), 403, 'EARNING_POLICY_ADMIN_APPROVAL_REQUIRED');
    for (const action of ['activate', 'deactivate']) {
      expectStatus(
        await call('POST', `/admin/earning-policies/${policy.id}/${action}`, maker.token),
        200,
      );
    }
    flags.payoutResponsibility = 'OPERATOR';
    expectStatus(await byOperator('activate'), 409);
    flags.payoutResponsibility = 'PLATFORM';
    expectStatus(await call('GET', '/operator/earning-policies', viewer.token), 403);
    flags.operatorPolicyManagementEnabled = false;
    expectStatus(
      await call('GET', '/operator/earning-policies', operatorA.token),
      403,
      'EARNING_POLICY_MANAGEMENT_DISABLED',
    );
    flags.operatorPolicyManagementEnabled = true;
  });

  // -------------------------------------------------------------------------- life cycle
  await test('an earning becomes available only after the payment and the delay are satisfied', async () => {
    const rideId = await makeRide({ ...forA, payment: 'PENDING' });
    const earning = (await EarningService.generateForRide(rideId))!;
    assert.equal(await EarningService.makeAvailable(earning.id), false);
    await prisma.payment.update({ where: { rideId }, data: { status: 'CAPTURED' } });
    flags.availabilityDelayHours = 24;
    assert.equal(await EarningService.makeAvailable(earning.id), false);
    flags.availabilityDelayHours = 0;
    flags.availabilityEnabled = false;
    assert.equal(await EarningService.makeAvailable(earning.id), false);
    flags.availabilityEnabled = true;
    const results = await Promise.all(
      [1, 2, 3].map(() => EarningService.makeAvailable(earning.id)),
    );
    assert.equal(results.filter(Boolean).length, 1);
    const available = await reload(earning.id);
    assert.equal(available.earningStatus, 'AVAILABLE');
    assert.ok(available.availableAt);
    const history = await prisma.driverEarningHistory.findMany({
      where: { earningId: earning.id },
      orderBy: { createdAt: 'asc' },
    });
    assert.deepEqual(
      history.map((row) => row.newStatus),
      ['PENDING', 'PROCESSING', 'AVAILABLE'],
    );
    assert.deepEqual(await eventsOf(earning.id), ['earning.created', 'earning.available']);
  });

  await test('a partly refunded payment counts once the refund was taken from the earning', async () => {
    const rideId = await makeRide({ ...forA, payment: null });
    const earning = (await EarningService.generateForRide(rideId))!;
    assert.equal(earning.paymentReference, null);
    const payment = await prisma.payment.create({
      data: {
        paymentReference: `P19-${RUN}-late`,
        customerId: (await prisma.ride.findUniqueOrThrow({ where: { id: rideId } })).customerId,
        rideId,
        amount: 100,
        status: 'PARTIALLY_REFUNDED',
        provider: 'MOCK',
      },
    });
    assert.equal(await EarningService.makeAvailable(earning.id), false);
    await refundRide(rideId, `${RUN}-pending`, '25.00');
    assert.equal((await reload(earning.id)).earningStatus, 'PENDING');
    assert.equal(await EarningService.makeAvailable(earning.id), true);
    const available = await reload(earning.id);
    assert.equal(available.adjustmentAmount.toFixed(2), '-20.00');
    assert.equal(available.paymentReference, payment.paymentReference);
  });

  await test('hold is immediate and audited; release needs a second administrator', async () => {
    const earning = await availableEarning(driverA.driverId, operatorA.operatorId, 40);
    const hold = await call('POST', `/admin/earnings/${earning.id}/hold`, maker.token, {
      reason: REASON,
    });
    expectStatus(hold, 200);
    assert.equal(hold.body.data.earning.earningStatus, 'ON_HOLD');
    expectStatus(
      await call('POST', `/admin/earnings/${earning.id}/hold`, maker.token, { reason: REASON }),
      409,
      'EARNING_NOT_HOLDABLE',
    );

    const release = await call('POST', `/admin/earnings/${earning.id}/release`, maker.token, {
      reason: REASON,
    });
    const self = await call(
      'POST',
      `/admin/approvals/${release.body.data.approval.approvalId}/approve`,
      maker.token,
      {
        expectedPayloadHash: release.body.data.approval.payloadHash,
      },
    );
    assert.ok(self.status >= 400, 'the maker cannot approve their own request');
    assert.equal((await reload(earning.id)).earningStatus, 'ON_HOLD');
    expectStatus(await approveRequest(release, checker), 200);
    assert.equal((await reload(earning.id)).earningStatus, 'AVAILABLE');
    expectStatus(
      await call('POST', `/admin/earnings/${earning.id}/release`, maker.token, { reason: REASON }),
      409,
      'EARNING_NOT_ON_HOLD',
    );
    assert.ok(
      (await prisma.adminAuditLog.count({
        where: { resourceId: earning.id, module: 'earning' },
      })) >= 2,
    );
  });

  await test('adjustments need a key, a second administrator, and never overdraw the earning', async () => {
    const earning = await availableEarning(driverA.driverId, operatorA.operatorId, 40);
    const path = `/admin/earnings/${earning.id}/adjust`;
    const bonus = { adjustmentType: 'BONUS', amount: '10.00', reason: REASON };
    expectStatus(
      await call('POST', path, maker.token, bonus),
      400,
      'EARNING_IDEMPOTENCY_KEY_REQUIRED',
    );
    const headers = key();
    const first = await call('POST', path, maker.token, bonus, headers);
    const replay = await call('POST', path, maker.token, bonus, headers);
    assert.equal(replay.body.data.approval.adjustmentId, first.body.data.approval.adjustmentId);
    expectStatus(
      await call('POST', path, maker.token, { ...bonus, amount: '11.00' }, headers),
      409,
      'EARNING_IDEMPOTENCY_CONFLICT',
    );
    assert.equal(
      (await reload(earning.id)).adjustmentAmount.toFixed(2),
      '0.00',
      'nothing moves before approval',
    );
    expectStatus(await approveRequest(first, checker), 200);
    let current = await reload(earning.id);
    assert.equal(current.earningStatus, 'ADJUSTED');
    assert.equal(current.adjustmentAmount.toFixed(2), '10.00');
    assert.equal(current.netEarningAmount.toFixed(2), '40.00', 'the calculation is preserved');
    assert.equal(
      await ledgerBalance('DRIVER_PAYABLE', [earning.id, first.body.data.approval.adjustmentId]),
      '50',
    );
    expectStatus(
      await call(
        'POST',
        path,
        maker.token,
        { ...bonus, adjustmentType: 'PENALTY', amount: '50.01' },
        key(),
      ),
      422,
      'EARNING_ADJUSTMENT_INVALID',
    );
    const penalty = await call(
      'POST',
      path,
      maker.token,
      { ...bonus, adjustmentType: 'PENALTY', amount: '5.00' },
      key(),
    );
    expectStatus(await approveRequest(penalty, checker), 200);
    current = await reload(earning.id);
    assert.equal(current.adjustmentAmount.toFixed(2), '5.00');
    assert.ok((await eventsOf(earning.id)).includes('earning.adjusted'));
    await assert.rejects(() =>
      prisma.driverEarning.update({ where: { id: earning.id }, data: { netEarningAmount: 1 } }),
    );
  });

  await test('a reversal cancels exactly what is left and is final', async () => {
    const earning = await availableEarning(driverA.driverId, operatorA.operatorId, 40);
    const path = `/admin/earnings/${earning.id}/adjust`;
    const body = { adjustmentType: 'REVERSAL', reason: REASON };
    expectStatus(
      await call('POST', path, maker.token, { ...body, amount: '1.00' }, key()),
      422,
      'EARNING_ADJUSTMENT_INVALID',
    );
    const reversal = await call('POST', path, maker.token, body, key());
    expectStatus(await approveRequest(reversal, checker), 200);
    const reversed = await reload(earning.id);
    assert.equal(reversed.earningStatus, 'REVERSED');
    assert.equal(reversed.adjustmentAmount.toFixed(2), '-40.00');
    assert.equal(
      await ledgerBalance('DRIVER_PAYABLE', [earning.id, reversal.body.data.approval.adjustmentId]),
      '0',
    );
    assert.ok((await eventsOf(earning.id)).includes('earning.reversed'));
    expectStatus(
      await call(
        'POST',
        path,
        maker.token,
        { ...body, adjustmentType: 'BONUS', amount: '1.00' },
        key(),
      ),
      422,
    );
  });

  await test('a rejected adjustment moves nothing', async () => {
    const earning = await availableEarning(driverA.driverId, operatorA.operatorId, 8);
    const request = await call(
      'POST',
      `/admin/earnings/${earning.id}/adjust`,
      maker.token,
      { adjustmentType: 'BONUS', amount: '3.00', reason: REASON },
      key(),
    );
    const { approvalId, adjustmentId } = request.body.data.approval;
    const rejected = await call('POST', `/admin/approvals/${approvalId}/reject`, checker.token, {
      note: REASON,
    });
    expectStatus(rejected, 200);
    assert.equal(
      (await prisma.driverEarningAdjustment.findUniqueOrThrow({ where: { id: adjustmentId } }))
        .status,
      'REJECTED',
    );
    assert.equal((await reload(earning.id)).earningStatus, 'AVAILABLE');
  });

  // ----------------------------------------------------------------------------- refunds
  await test('partial refunds reduce the earning in proportion, once each, and a full refund reverses it', async () => {
    const earning = await availableEarning(driverA.driverId, operatorA.operatorId, 80);
    const refund = (refundId: string, amount: string) =>
      refundRide(earning.rideId, `${RUN}-${refundId}`, amount);
    await Promise.all([refund('r1', '25.00'), refund('r1', '25.00')]);
    await refund('r1', '25.00');
    let current = await reload(earning.id);
    assert.equal(current.adjustmentAmount.toFixed(2), '-20.00');
    assert.equal(current.earningStatus, 'ADJUSTED');
    await refund('r2', '75.00');
    current = await reload(earning.id);
    assert.equal(current.adjustmentAmount.toFixed(2), '-80.00');
    assert.equal(current.earningStatus, 'REVERSED');
  });

  await test('a refund is only flagged while the rule is off, and one that came first is applied later', async () => {
    const earning = await availableEarning(driverA.driverId, operatorA.operatorId, 80);
    flags.refundAdjustmentEnabled = false;
    await refundRide(earning.rideId, `${RUN}-off`, '10.00');
    assert.equal((await reload(earning.id)).adjustmentAmount.toFixed(2), '0.00');
    assert.equal((await reload(earning.id)).earningStatus, 'ON_HOLD', 'it cannot be paid out');
    const subjectId = `${earning.rideId}:${RUN}-off`;
    assert.equal(
      await prisma.driverFinanceReconciliationRecord.count({
        where: { subjectId, status: 'OPEN' },
      }),
      1,
    );
    flags.refundAdjustmentEnabled = true;

    const early = await makeRide({ ...forA, withFare: false });
    await refundRide(early, `${RUN}-early`, '50.00');
    await addFare(early, forA);
    await EarningService.generateForRide(early);
    assert.equal((await earningOf(early))?.adjustmentAmount.toFixed(2), '-40.00');
  });

  await test('a cash Ride never becomes a Driver payable', async () => {
    const rideId = await makeRide(forA);
    await prisma.ride.update({ where: { id: rideId }, data: { paymentMethod: 'CASH' } });
    assert.equal(await EarningService.generateForRide(rideId), null);
    await EarningMaintenanceService.recoverMissingEarnings();
    assert.equal(await earningOf(rideId), null);
  });

  await test('fare adjustments and refunds arrive as events, and the same money is taken once', async () => {
    registerDomainEventSubscribers();
    const earning = await availableEarning(driverA.driverId, operatorA.operatorId, 80);
    const adjust = async (amount: number): Promise<void> => {
      await PricingAdjustmentService.createAdjustment(
        { role: 'ADMIN', userId: maker.user.id },
        earning.rideId,
        { adjustmentType: 'MANUAL_CORRECTION', adjustmentAmount: amount, reason: REASON },
      );
      await relayOutboxEvents(1000);
    };
    const refund = async (refundId: string, amount: number): Promise<void> => {
      const payment = await prisma.payment.findUniqueOrThrow({
        where: { rideId: earning.rideId },
      });
      const row = await prisma.paymentRefund.create({
        data: {
          paymentId: payment.id,
          provider: payment.provider,
          amount,
          currency: 'EUR',
          status: 'SUCCEEDED',
          idempotencyKey: `${RUN}-${refundId}`,
        },
      });
      await publishRefundDomainEvent(prisma, payment, row, 'payment.refund.succeeded');
      await relayOutboxEvents(1000);
    };
    const adjusted = async () => (await reload(earning.id)).adjustmentAmount.toFixed(2);

    await adjust(-25);
    assert.equal(await adjusted(), '-20.00');
    await refund('pays-adjustment', 25);
    assert.equal(await adjusted(), '-20.00', 'the refund only pays the lowered fare out');
    await refund('goodwill', 15);
    assert.equal(await adjusted(), '-32.00');
    await adjust(25);
    assert.equal(await adjusted(), '-32.00', 'the fare is back, the refunds are not');
    assert.equal((await reload(earning.id)).earningStatus, 'ADJUSTED');
  });

  // ------------------------------------------------------------------- responsibility, ledger
  await test('while the payout responsibility is unconfirmed nothing is posted; confirming it posts once', async () => {
    flags.payoutResponsibility = 'UNCONFIRMED';
    const rideId = await makeRide(forA);
    const earning = (await EarningService.generateForRide(rideId))!;
    assert.equal(earning.ledgerTransactionId, null);
    assert.equal(await EarningService.makeAvailable(earning.id), false);
    flags.payoutResponsibility = 'PLATFORM';
    assert.equal(await EarningService.confirmResponsibility(earning.id), true);
    assert.equal(await EarningService.confirmResponsibility(earning.id), false);
    assert.equal(await ledgerBalance('DRIVER_PAYABLE', [earning.id]), '80');
  });

  await test('a Driver who changes Operator keeps earlier earnings with the earlier Operator', async () => {
    const driver = await makeDriver('mover', operatorA.operatorId);
    const before = await availableEarning(driver.driverId, operatorA.operatorId, 20);
    await prisma.driverOperatorAssociation.updateMany({
      where: { driverProfileId: driver.driverId },
      data: { status: 'TERMINATED' },
    });
    await associate(driver.driverId, operatorB.operatorId);
    const after = await availableEarning(driver.driverId, operatorB.operatorId, 30);
    assert.equal((await reload(before.id)).operatorId, operatorA.operatorId);
    assert.equal(after.operatorId, operatorB.operatorId);
    const summary = await call('GET', '/driver/earnings/summary', driver.token);
    assert.equal(summary.body.data.summary.availableBalance, '50.00');
    assert.equal(summary.body.data.summary.availableByOperator.length, 2);
  });

  await test('suspending a Driver holds unpaid earnings and reactivation releases them, not manual holds', async () => {
    const driver = await makeDriver('suspended', operatorA.operatorId);
    const first = await availableEarning(driver.driverId, operatorA.operatorId, 16);
    const manual = await availableEarning(driver.driverId, operatorA.operatorId, 8);
    expectStatus(
      await call('POST', `/admin/earnings/${manual.id}/hold`, maker.token, { reason: REASON }),
      200,
    );
    const setStatus = async (accountStatus: 'SUSPENDED' | 'ACTIVE'): Promise<void> => {
      await prisma.driverProfile.update({
        where: { id: driver.driverId },
        data: { accountStatus },
      });
      await EarningIntegrationService.onDriverAccountStatusChanged({ driverId: driver.driverId });
    };
    await setStatus('SUSPENDED');
    assert.equal((await reload(first.id)).earningStatus, 'ON_HOLD');
    await setStatus('ACTIVE');
    assert.equal((await reload(first.id)).earningStatus, 'AVAILABLE');
    assert.equal((await reload(manual.id)).earningStatus, 'ON_HOLD');
  });

  // ------------------------------------------------------------------------ reads and access
  await test('a Driver reads only their own earnings, filtered, summarised and by period', async () => {
    const mine = await call('GET', '/driver/earnings?limit=100', driverA.token);
    expectStatus(mine, 200);
    assert.ok(mine.body.data.earnings.length > 5);
    assert.ok(
      mine.body.data.earnings.every(
        (row: { driverId: string }) => row.driverId === driverA.driverId,
      ),
    );
    const one = mine.body.data.earnings[0];
    for (const field of [
      'earningReference',
      'rideReference',
      'grossEligibleAmount',
      'platformCommission',
      'deductions',
      'bonuses',
      'tips',
      'netEarningAmount',
      'policyVersion',
      'policyName',
    ]) {
      assert.ok(field in one, field);
    }
    expectStatus(await call('GET', `/driver/earnings/${one.id}`, driverA.token), 200);
    expectStatus(
      await call('GET', `/driver/earnings/${one.id}`, driverB.token),
      404,
      'EARNING_NOT_FOUND',
    );
    const spoof = await call('GET', `/driver/earnings?driverId=${driverA.driverId}`, driverB.token);
    assert.equal(spoof.body.data.earnings.length, 0);
    const reversed = await call('GET', '/driver/earnings?status=REVERSED', driverA.token);
    assert.ok(
      reversed.body.data.earnings.every(
        (row: { earningStatus: string }) => row.earningStatus === 'REVERSED',
      ),
    );
    const byRide = await call(
      'GET',
      `/driver/earnings?rideReference=${one.rideReference}&earningType=PERCENTAGE`,
      driverA.token,
    );
    assert.equal(byRide.body.data.earnings.length, 1);
    const periods = await call('GET', '/driver/earnings/by-period?period=month', driverA.token);
    expectStatus(periods, 200);
    assert.ok(periods.body.data.periods[0].rides > 0);
    assert.ok(
      [400, 422].includes(
        (await call('GET', '/driver/earnings?from=2026-02-01&to=2026-01-01', driverA.token)).status,
      ),
    );
  });

  await test('the balance equals the sum of the records and the ledger liability', async () => {
    const summary = (await call('GET', '/driver/earnings/summary', driverA.token)).body.data
      .summary;
    const earnings = await prisma.driverEarning.findMany({ where: { driverId: driverA.driverId } });
    const adjustments = await prisma.driverEarningAdjustment.findMany({
      where: { driverId: driverA.driverId, status: 'APPLIED' },
    });
    const owed =
      Number(summary.availableBalance) +
      Number(summary.pendingEarnings) +
      Number(summary.onHoldEarnings);
    const ledger = await ledgerBalance(
      'DRIVER_PAYABLE',
      [...earnings, ...adjustments].map((row) => row.id),
    );
    assert.equal(owed.toFixed(2), Number(ledger).toFixed(2));
  });

  await test('Operator and Fleet Manager access is scoped to the Operator and to the permission', async () => {
    const own = await call('GET', '/operator/driver-earnings?limit=100', operatorA.token);
    expectStatus(own, 200);
    assert.ok(
      own.body.data.earnings.every(
        (row: { operatorId: string }) => row.operatorId === operatorA.operatorId,
      ),
    );
    const { id } = own.body.data.earnings[0];
    expectStatus(await call('GET', `/operator/driver-earnings/${id}`, viewer.token), 200);
    expectStatus(await call('GET', '/operator/driver-earnings/summary', viewer.token), 200);
    expectStatus(await call('GET', '/operator/driver-earnings/report', viewer.token), 200);
    expectStatus(await call('GET', `/operator/driver-earnings/${id}`, operatorB.token), 404);
    expectStatus(await call('GET', '/operator/driver-earnings', vehicleManager.token), 403);
    expectStatus(
      await call(
        'GET',
        `/operator/driver-earnings?operatorId=${operatorB.operatorId}`,
        operatorA.token,
      ),
      403,
    );
    await prisma.operatorMember.updateMany({
      where: { userId: viewer.user.id },
      data: { status: 'SUSPENDED' },
    });
    expectStatus(await call('GET', '/operator/driver-earnings', viewer.token), 403);
  });

  await test('customers, anonymous callers and administrators without the permission are refused', async () => {
    for (const path of ['/driver/earnings', '/operator/driver-earnings', '/admin/earnings']) {
      expectStatus(await call('GET', path), 401);
      expectStatus(await call('GET', path, customer.token), 403);
    }
    expectStatus(await call('GET', '/admin/earnings', driverA.token), 403);
    expectStatus(await call('GET', '/admin/earnings', powerless.token), 403);
    const { id } = await prisma.driverEarning.findFirstOrThrow({
      where: { driverId: driverA.driverId },
    });
    expectStatus(
      await call('POST', `/admin/earnings/${id}/hold`, powerless.token, { reason: REASON }),
      403,
    );
    expectStatus(
      await call(
        'POST',
        `/admin/earnings/${id}/adjust`,
        checker.token,
        { adjustmentType: 'BONUS', amount: '1', reason: REASON },
        key(),
      ),
      403,
    );
  });

  await test('administrators read lists, full details, summaries, reports and findings', async () => {
    const list = await call(
      'GET',
      `/admin/earnings?driverId=${driverA.driverId}&operatorId=${operatorA.operatorId}`,
      maker.token,
    );
    expectStatus(list, 200);
    const detail = await call(
      'GET',
      `/admin/earnings/${list.body.data.earnings[0].id}`,
      maker.token,
    );
    expectStatus(detail, 200);
    assert.ok(detail.body.data.earning.history.length > 0);
    assert.ok(detail.body.data.earning.earningPolicySnapshot);
    expectStatus(
      await call('GET', `/admin/earnings/summary?driverId=${driverA.driverId}`, maker.token),
      200,
    );
    const report = await call('GET', '/admin/earnings/report', maker.token);
    expectStatus(report, 200);
    assert.ok(Number(report.body.data.report.customerFares.totalFinalFares) > 0);
    assert.ok(Number(report.body.data.report.driverEarnings.outstandingPlatformPayable) > 0);
    expectStatus(await call('GET', '/admin/earnings/reconciliation?status=OPEN', maker.token), 200);
    expectStatus(
      await call('GET', '/admin/earnings/unknown', maker.token),
      404,
      'EARNING_NOT_FOUND',
    );
  });

  // -------------------------------------------------------------------------------- jobs
  await test('recovery creates missing earnings, and repeated or parallel cycles change nothing more', async () => {
    const missed = await makeRide(forA);
    const cycles = await Promise.all([
      EarningMaintenanceService.run(),
      EarningMaintenanceService.run(),
    ]);
    assert.ok(cycles.some((cycle) => cycle !== null));
    const recovered = (await earningOf(missed))!;
    assert.equal(recovered.earningStatus, 'AVAILABLE');
    await EarningMaintenanceService.run();
    assert.equal(await prisma.driverEarning.count({ where: { rideId: missed } }), 1);
    assert.equal(await prisma.ledgerTransaction.count({ where: { sourceId: recovered.id } }), 1);
    assert.equal(await prisma.driverFinanceReport.count(), 1, 'one report for the finished day');
  });

  await test('reconciliation is clean, finds a tampered earning, escalates it and resolves it when fixed', async () => {
    const relevant = {
      subjectType: { in: ['DRIVER_EARNING', 'DRIVER_EARNING_ADJUSTMENT'] },
      status: { not: 'RESOLVED' as const },
    };
    await EarningReconciliationService.run();
    assert.equal(await prisma.driverFinanceReconciliationRecord.count({ where: relevant }), 0);
    const victim = await prisma.driverEarning.findFirstOrThrow({
      where: { driverId: driverA.driverId, earningStatus: 'AVAILABLE' },
    });
    await prisma.$executeRaw`UPDATE "driver_earnings" SET "adjustmentAmount" = "adjustmentAmount" + 1 WHERE "id" = ${victim.id}`;
    const find = () =>
      prisma.driverFinanceReconciliationRecord.findFirstOrThrow({
        where: { subjectId: victim.id, check: 'ADJUSTMENT_MISMATCH' },
      });
    for (let index = 0; index < flags.escalateAfterRuns; index += 1) {
      await EarningReconciliationService.run();
      await prisma.driverFinanceReconciliationRecord.updateMany({
        where: { subjectId: victim.id },
        data: { lastSeenAt: new Date(0) },
      });
    }
    assert.equal((await find()).status, 'ESCALATED');
    const findingsOf = async (token: string): Promise<number> =>
      (await call('GET', '/operator/driver-earnings/report', token)).body.data.report
        .openReconciliationFindings;
    assert.ok((await findingsOf(operatorA.token)) >= 1);
    assert.equal(await findingsOf(operatorB.token), 0, 'another Operator never sees them');
    await prisma.$executeRaw`UPDATE "driver_earnings" SET "adjustmentAmount" = "adjustmentAmount" - 1 WHERE "id" = ${victim.id}`;
    await EarningReconciliationService.run();
    assert.equal((await find()).status, 'RESOLVED');
  });
});
