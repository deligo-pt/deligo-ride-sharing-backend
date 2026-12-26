import './helpers/isolated-redis-db';
import './helpers/part21-env';
import crypto from 'node:crypto';
import { Prisma } from '@prisma/client';
import { CancellationRefundIntegrationService as Integration } from '../src/modules/cancellation-refund/cancellation-refund.integration.service';
import { CancellationRefundMaintenanceService as Maintenance } from '../src/modules/cancellation-refund/cancellation-refund.maintenance.service';
import { CancellationRecorder } from '../src/modules/cancellation-refund/cancellation.recorder';
import { calculateCancellationFee } from '../src/modules/cancellation-refund/fee.calculator';
import { NoShowService } from '../src/modules/cancellation-refund/no-show.service';
import { EndedRideSettlementService } from '../src/modules/cancellation-refund/settlement.service';
import { NotificationService } from '../src/modules/notification/notification.service';
import { EXCEPTIONAL_TERMINATION_FLAG } from '../src/modules/ride/ride.termination.service';
import { processScheduledRide } from '../src/queues/ride.processor';
import { ConfigProvider } from '../src/modules/settings/config.provider';
import {
  addFare,
  makeAdmin,
  makeDriver,
  makeManager,
  makeOperator,
  seedPolicy,
  test,
} from './helpers/part19-fixtures';
import { DAY, notified } from './helpers/part20-fixtures';
import {
  REASON,
  arrive,
  assert,
  book,
  call,
  cancelAs,
  cancellationOf,
  changePolicy,
  createPolicy,
  deliverEvents,
  errorCode,
  expectStatus,
  fixedFee,
  locateDriver,
  makeFleet,
  makeRider,
  makeStaff,
  paymentStatus,
  policyBody,
  prisma,
  recordedEvents,
  refundLines,
  refundsOf,
  runPart21Suite,
  withPolicy,
  withRefundFlags,
} from './helpers/part21-fixtures';

const seconds = (value: number): Date => new Date(Date.now() - value * 1_000);

runPart21Suite('Part 21 cancellation test', async () => {
  const { maker, checker, powerless, superAdmin } = await makeStaff();
  const statusOf = async (rideId: string): Promise<string> =>
    (await prisma.ride.findUniqueOrThrow({ where: { id: rideId } })).status;
  const feeOf = async (rideId: string) => {
    const { fee } = await cancellationOf(rideId);
    assert.ok(fee, 'a fee was recorded');
    return fee;
  };

  // ------------------------------------------------------------------------ §28.1 cancellation
  await test('a customer cancels in every stage before the trip', async () => {
    for (const status of [
      'SCHEDULED',
      'REQUESTED',
      'SEARCHING',
      'DRIVER_ASSIGNED',
      'DRIVER_ARRIVING',
      'DRIVER_ARRIVED',
    ] as const) {
      const { rideId, rider } = await book({
        status,
        by: null,
        data: status === 'SCHEDULED' ? { scheduledAt: new Date(Date.now() + DAY) } : {},
      });
      const result = await cancelAs(rider, rideId);
      expectStatus(result, 200);
      assert.equal(result.body.data.pendingApproval, false);
      const cancellation = await cancellationOf(rideId);
      assert.equal(cancellation.cancellationSource, 'CUSTOMER');
      assert.equal(cancellation.cancellationReason, 'CHANGE_OF_PLANS');
      assert.equal(cancellation.rideStatusAtCancellation, status);
      assert.equal(cancellation.initiatedByUserId, rider.user.id);
      const transition = await prisma.rideStatusHistory.findUniqueOrThrow({
        where: { id: cancellation.rideTransitionId! },
      });
      assert.equal(transition.newStatus, 'CANCELLED');
      assert.equal(await recordedEvents(rideId), 1);
    }
  });

  await test('driver and administrator cancellations keep their own reason and actor', async () => {
    const first = await book({ status: 'DRIVER_ARRIVING', by: null });
    const byDriver = await cancelAs(first.driver!, first.rideId, {
      reasonCode: 'VEHICLE_ISSUE',
      reason: 'Flat tyre near the bridge',
    });
    expectStatus(byDriver, 200);
    const recorded = await cancellationOf(first.rideId);
    assert.deepEqual(
      [recorded.cancellationSource, recorded.cancellationReason, recorded.cancellationDescription],
      ['DRIVER', 'VEHICLE_ISSUE', 'Flat tyre near the bridge'],
    );
    assert.equal(recorded.fee, null, 'a driver never pays without a policy');

    const second = await book({ status: 'SEARCHING', by: null });
    const byAdmin = await cancelAs(maker, second.rideId, {
      reasonCode: 'FRAUD_SUSPECTED',
      note: 'Card reported by the bank',
    });
    expectStatus(byAdmin, 200);
    const internal = await cancellationOf(second.rideId);
    assert.equal(internal.cancellationSource, 'ADMIN');
    assert.equal(internal.internalNote, 'Card reported by the bank');
    const view = await call('GET', `/rides/${second.rideId}/cancellation`, second.rider.token);
    expectStatus(view, 200);
    assert.equal(view.body.data.cancellation.cancellationReason, null);
    assert.ok(!/FRAUD|bank/i.test(view.text), 'the internal reason and note stay internal');
  });

  await test('system endings are recorded with their own reason', async () => {
    const { rideId } = await book({
      status: 'SCHEDULED',
      by: null,
      data: { scheduledAt: new Date(Date.now() - DAY) },
    });
    assert.equal(await processScheduledRide({ data: { rideId }, attemptsMade: 0 }), 'EXPIRED');
    const cancellation = await cancellationOf(rideId);
    assert.equal(cancellation.cancellationSource, 'SYSTEM');
    assert.equal(cancellation.cancellationReason, 'REQUEST_EXPIRED');
    assert.equal(cancellation.initiatedByRole, 'SYSTEM');
  });

  await test('a trip that started or ended cannot be cancelled', async () => {
    for (const status of ['IN_PROGRESS', 'COMPLETED'] as const) {
      const { rideId, rider, driver } = await book({ status, by: null });
      for (const account of [rider, driver!, maker]) {
        const result = await cancelAs(account, rideId, { reasonCode: 'OTHER', reason: 'Too late' });
        assert.ok([400, 403, 409, 422].includes(result.status), result.text);
      }
      assert.equal(await statusOf(rideId), status);
      assert.equal(await prisma.rideCancellation.count({ where: { rideId } }), 0);
    }
  });

  await test('a repeated cancellation returns the first one', async () => {
    const { rideId, rider } = await book({ by: null });
    expectStatus(await cancelAs(rider, rideId), 200);
    expectStatus(await cancelAs(rider, rideId, { reasonCode: 'LONG_WAITING_TIME' }), 200);
    assert.equal(await prisma.rideCancellation.count({ where: { rideId } }), 1);
    assert.equal((await cancellationOf(rideId)).cancellationReason, 'CHANGE_OF_PLANS');
    assert.equal(await recordedEvents(rideId), 1);
  });

  await test('two people cancelling at once leave one cancellation and one fee', async () => {
    const both = { applicableActor: 'DRIVER', ...fixedFee('3.00', { feePayer: 'CUSTOMER' }) };
    await withPolicy(superAdmin, fixedFee('3.00'), () =>
      withPolicy(superAdmin, both, async () => {
        const first = await book({ status: 'DRIVER_ARRIVED', by: null });
        await Promise.all([
          cancelAs(first.rider, first.rideId),
          cancelAs(first.driver!, first.rideId, { reasonCode: 'UNSAFE_PICKUP' }),
        ]);
        const second = await book({ status: 'DRIVER_ASSIGNED', by: null });
        await Promise.all([
          cancelAs(second.rider, second.rideId),
          cancelAs(maker, second.rideId, { reasonCode: 'CUSTOMER_SUPPORT' }),
          cancelAs(second.rider, second.rideId),
        ]);
        for (const { rideId } of [first, second]) {
          assert.equal(await statusOf(rideId), 'CANCELLED');
          assert.equal(await prisma.rideCancellation.count({ where: { rideId } }), 1);
          assert.ok((await prisma.cancellationFee.count({ where: { rideId } })) <= 1);
          assert.equal(await recordedEvents(rideId), 1);
        }
      }),
    );
  });

  await test('reasons are validated, and older clients may still send free text', async () => {
    const { rideId, rider, driver } = await book({ status: 'DRIVER_ASSIGNED', by: null });
    const wrong = [{ reasonCode: 'VEHICLE_ISSUE' }, { reasonCode: 'NOT_A_REASON' }];
    for (const body of wrong) {
      expectStatus(await cancelAs(rider, rideId, body), 422, 'CANCELLATION_REASON_INVALID');
    }
    expectStatus(
      await cancelAs(driver!, rideId, { reasonCode: 'CHANGE_OF_PLANS' }),
      422,
      'CANCELLATION_REASON_INVALID',
    );
    const empty = await cancelAs(rider, rideId, {});
    assert.ok([400, 422].includes(empty.status), empty.text);
    ConfigProvider.setOverride('cancellation.reasons.other_requires_explanation', true);
    try {
      expectStatus(
        await cancelAs(rider, rideId, { reasonCode: 'OTHER' }),
        422,
        'CANCELLATION_REASON_EXPLANATION_REQUIRED',
      );
    } finally {
      ConfigProvider.clearOverrides();
    }
    expectStatus(await cancelAs(rider, rideId, { reason: 'I found a lift' }), 200);
    const cancellation = await cancellationOf(rideId);
    assert.equal(cancellation.cancellationReason, 'OTHER');
    assert.equal(cancellation.cancellationDescription, 'I found a lift');
  });

  await test('only the people of a ride may cancel it', async () => {
    const { rideId } = await book({ status: 'DRIVER_ASSIGNED', by: null });
    const stranger = await makeRider('stranger');
    const otherDriver = await makeDriver('other');
    assert.ok([403, 404].includes((await cancelAs(stranger, rideId)).status));
    const driverTry = await cancelAs(otherDriver, rideId, { reasonCode: 'EMERGENCY' });
    assert.ok([403, 404].includes(driverTry.status), driverTry.text);
    const adminTry = await cancelAs(powerless, rideId, { reasonCode: 'SAFETY_CONCERN' });
    expectStatus(adminTry, 403);
    assert.equal(await statusOf(rideId), 'DRIVER_ASSIGNED');
  });

  // ---------------------------------------------------------------------------- §6 policies
  await test('a policy version is immutable, and a cancellation keeps the one it used', async () => {
    const first = await createPolicy(superAdmin, fixedFee('2.00'));
    expectStatus(await changePolicy(superAdmin, first, 'activate'), 200);
    expectStatus(
      await changePolicy(superAdmin, first, 'activate'),
      409,
      'CANCELLATION_POLICY_ALREADY_ACTIVE',
    );
    const before = await book({ by: null });
    expectStatus(await cancelAs(before.rider, before.rideId), 200);

    const second = await createPolicy(superAdmin, fixedFee('6.00', { basedOnPolicyId: first }));
    expectStatus(await changePolicy(superAdmin, second, 'activate'), 200);
    const versions = await prisma.cancellationPolicy.findMany({
      where: { id: { in: [first, second] } },
      orderBy: { version: 'asc' },
    });
    assert.deepEqual(
      versions.map((policy) => [policy.version, policy.isActive]),
      [
        [1, false],
        [2, true],
      ],
    );
    const after = await book({ by: null });
    expectStatus(await cancelAs(after.rider, after.rideId), 200);
    const old = await cancellationOf(before.rideId);
    const latest = await cancellationOf(after.rideId);
    assert.deepEqual([old.policyVersion, old.cancellationFee.toFixed(2)], [1, '2.00']);
    assert.deepEqual([latest.policyVersion, latest.cancellationFee.toFixed(2)], [2, '6.00']);
    assert.equal((old.policySnapshot as { feeAmount: string }).feeAmount, '2');

    await assert.rejects(
      prisma.cancellationPolicy.update({ where: { id: first }, data: { feeAmount: 9 } }),
      'the database refuses to change a version',
    );
    expectStatus(await changePolicy(superAdmin, second, 'deactivate'), 200);
    expectStatus(
      await changePolicy(superAdmin, second, 'deactivate'),
      409,
      'CANCELLATION_POLICY_NOT_ACTIVE',
    );
    expectStatus(
      await call('GET', `/admin/cancellation-policies/${second}`, superAdmin.token),
      200,
    );
    const list = await call(
      'GET',
      `/admin/cancellation-policies?policyKey=${versions[0].policyKey}&isActive=false`,
      superAdmin.token,
    );
    assert.equal(list.body.meta.total, 2, list.text);
    expectStatus(
      await call('GET', `/admin/cancellation-policies/${crypto.randomUUID()}`, superAdmin.token),
      404,
      'CANCELLATION_POLICY_NOT_FOUND',
    );
  });

  await test('contradictory policies are refused, and only a Super Admin manages them', async () => {
    const invalid = [
      { feeCalculationType: 'FIXED_AMOUNT' },
      { feeCalculationType: 'NO_FEE', feeAmount: '1.00' },
      { feeCalculationType: 'PERCENTAGE_OF_ESTIMATED_FARE', feeAmount: '101' },
      fixedFee('1.00', { allocation: { driver: '50', operator: '20', platform: '20' } }),
      { scenario: 'CUSTOMER_NO_SHOW', applicableActor: 'CUSTOMER', waitingPeriodSeconds: 60 },
      { scenario: 'CUSTOMER_NO_SHOW', applicableActor: 'DRIVER' },
      { conditions: { afterWaitingPeriod: true } },
      { applicableActor: 'SYSTEM', requiresApproval: true },
      { scenario: 'EMERGENCY_TERMINATION', applicableActor: 'CUSTOMER' },
      { effectiveUntil: new Date(Date.now() - 2 * DAY).toISOString() },
    ];
    for (const rules of invalid) {
      const result = await call(
        'POST',
        '/admin/cancellation-policies',
        superAdmin.token,
        policyBody(rules),
      );
      assert.ok([400, 422].includes(result.status), `${JSON.stringify(rules)} ${result.text}`);
    }
    for (const account of [maker, powerless]) {
      expectStatus(
        await call('POST', '/admin/cancellation-policies', account.token, policyBody()),
        403,
      );
    }
  });

  await test('the most specific policy wins, and it can refuse a cancellation', async () => {
    const forbidden = { cancellationAllowed: false, applicableRideStatuses: ['DRIVER_ARRIVED'] };
    await withPolicy(superAdmin, fixedFee('1.00'), () =>
      withPolicy(superAdmin, forbidden, async () => {
        const arrived = await book({ status: 'DRIVER_ARRIVED', by: null });
        expectStatus(
          await cancelAs(arrived.rider, arrived.rideId),
          409,
          'CANCELLATION_NOT_ALLOWED_BY_POLICY',
        );
        assert.equal(await statusOf(arrived.rideId), 'DRIVER_ARRIVED');
        const path = `/rides/${arrived.rideId}/cancellation`;
        const shown = (await call('GET', path, arrived.rider.token)).body.data;
        assert.equal(shown.cancellation, null);
        assert.equal(shown.preview.allowed, false);
        const searching = await book({ status: 'SEARCHING', by: null });
        const quote = await call(
          'GET',
          `/rides/${searching.rideId}/cancellation`,
          searching.rider.token,
        );
        assert.equal(quote.body.data.preview.cancellationFee, '1.00');
        expectStatus(await cancelAs(searching.rider, searching.rideId), 200);
        assert.equal((await feeOf(searching.rideId)).feeAmount.toFixed(2), '1.00');
      }),
    );
  });

  await test('a policy that needs approval holds the cancellation until an administrator decides', async () => {
    await withPolicy(superAdmin, { requiresApproval: true }, async () => {
      const ask = async (): Promise<{ rideId: string; cancellationId: string; userId: string }> => {
        const { rideId, rider } = await book({ status: 'DRIVER_ASSIGNED', by: null });
        const result = await cancelAs(rider, rideId);
        expectStatus(result, 202);
        assert.equal(result.body.data.pendingApproval, true);
        expectStatus(await cancelAs(rider, rideId), 202);
        assert.equal(await statusOf(rideId), 'DRIVER_ASSIGNED');
        const pending = await cancellationOf(rideId);
        assert.equal(pending.status, 'PENDING_APPROVAL');
        return { rideId, cancellationId: pending.id, userId: rider.user.id };
      };
      const review = (cancellationId: string, decision: string, token = maker.token) =>
        call('POST', `/admin/cancellations/${cancellationId}/review`, token, {
          decision,
          reason: REASON,
        });

      const approved = await ask();
      const received = 'Cancellation request received';
      assert.equal(await notified(approved.userId, received), true);
      assert.equal(await notified(maker.user.id, received), true);
      assert.equal(await notified(powerless.user.id, received), false);
      assert.equal(
        await prisma.notification.count({ where: { userId: approved.userId, title: received } }),
        1,
        'a repeated request is announced once',
      );
      expectStatus(await review(approved.cancellationId, 'APPROVE', powerless.token), 403);
      expectStatus(await review(approved.cancellationId, 'APPROVE'), 200);
      assert.equal(await statusOf(approved.rideId), 'CANCELLED');
      const done = await cancellationOf(approved.rideId);
      assert.deepEqual(
        [done.id, done.status, done.authorizedByUserId],
        [approved.cancellationId, 'COMPLETED', maker.user.id],
      );
      expectStatus(
        await review(approved.cancellationId, 'REJECT'),
        409,
        'CANCELLATION_NOT_AWAITING_REVIEW',
      );

      const rejected = await ask();
      expectStatus(await review(rejected.cancellationId, 'REJECT'), 200);
      assert.equal(await statusOf(rejected.rideId), 'DRIVER_ASSIGNED');

      const requestStatus = async (id: string): Promise<string> =>
        (await prisma.rideCancellation.findUniqueOrThrow({ where: { id } })).status;
      const overtaken = await ask();
      await prisma.ride.update({
        where: { id: overtaken.rideId },
        data: { status: 'IN_PROGRESS', startedAt: new Date() },
      });
      await CancellationRecorder.closeOvertaken(100);
      assert.equal(await requestStatus(overtaken.cancellationId), 'REJECTED');

      const finished = await ask();
      const waiting = await ask();
      await prisma.ride.update({
        where: { id: finished.rideId },
        data: { status: 'COMPLETED', startedAt: new Date(), completedAt: new Date() },
      });
      await Integration.onRideCompleted({ rideId: finished.rideId });
      await Integration.onRideCompleted({ rideId: finished.rideId });
      await Integration.onRideCompleted({ rideId: waiting.rideId });
      assert.equal(await requestStatus(finished.cancellationId), 'REJECTED');
      assert.equal(await requestStatus(waiting.cancellationId), 'PENDING_APPROVAL');
    });
  });

  // --------------------------------------------------------------------------------- §28.2 fees
  await test('fees use the stored fare snapshots and decimal arithmetic', async () => {
    const percentage = { feeCalculationType: 'PERCENTAGE_OF_ESTIMATED_FARE', feeAmount: '33.3333' };
    await withPolicy(superAdmin, percentage, async () => {
      const { rideId, rider } = await book({ fare: 10.01, by: null });
      expectStatus(await cancelAs(rider, rideId), 200);
      const fee = await feeOf(rideId);
      assert.equal(fee.feeAmount.toFixed(2), '3.34');
      const { inputs } = fee.calculationBreakdown as { inputs: { estimatedFare: string } };
      assert.equal(inputs.estimatedFare, '10.01');
    });
    const final = { feeCalculationType: 'PERCENTAGE_OF_FINAL_FARE', feeAmount: '10' };
    await withPolicy(superAdmin, final, async () => {
      const without = await book({ by: null });
      expectStatus(await cancelAs(without.rider, without.rideId), 200);
      const missing = await feeOf(without.rideId);
      assert.equal(missing.collectionStatus, 'REQUIRES_REVIEW');
      assert.equal(missing.feeAmount.toFixed(2), '0.00');

      const priced = await book({ status: 'DRIVER_ASSIGNED', by: null });
      await addFare(priced.rideId, {
        driverId: priced.driver!.driverId,
        operatorId: null,
        fare: 42,
      });
      expectStatus(await cancelAs(priced.rider, priced.rideId), 200);
      assert.equal((await feeOf(priced.rideId)).feeAmount.toFixed(2), '4.20');
    });
    await withPolicy(superAdmin, {}, async () => {
      const { rideId, rider } = await book({ by: null });
      expectStatus(await cancelAs(rider, rideId), 200);
      const cancellation = await cancellationOf(rideId);
      assert.equal(cancellation.fee, null, 'a no-fee policy records no fee');
      assert.equal(cancellation.feeStatus, 'NOT_APPLICABLE');
    });
  });

  await test('time and distance fees come from server-side facts', () => {
    const at = new Date('2026-12-24T12:00:00Z');
    const ride = {
      estimatedFare: new Prisma.Decimal(20),
      estimatedDistance: 7.5,
      fareQuoteId: null,
      arrivedAt: new Date(at.getTime() - 10 * 60_000),
      currency: 'EUR',
    };
    const fee = (feeCalculationType: 'TIME_BASED' | 'DISTANCE_BASED', change: object = {}) =>
      calculateCancellationFee({
        policy: {
          feeCalculationType,
          feeAmount: new Prisma.Decimal('0.5'),
          waitingPeriodSeconds: 180,
          currency: 'EUR',
        },
        ride: { ...ride, ...change },
        fare: null,
        at,
      });
    assert.equal(fee('TIME_BASED').amount.toFixed(2), '3.50');
    assert.equal(fee('TIME_BASED', { arrivedAt: null }).missingInput, 'DRIVER_ARRIVAL');
    assert.equal(fee('TIME_BASED', { arrivedAt: at }).amount.toFixed(2), '0.00');
    assert.equal(fee('DISTANCE_BASED').amount.toFixed(2), '3.75');
    assert.equal(
      fee('DISTANCE_BASED', { estimatedDistance: null }).missingInput,
      'ESTIMATED_DISTANCE',
    );
    assert.equal(fee('DISTANCE_BASED', { currency: 'USD' }).missingInput, 'CURRENCY');
    return Promise.resolve();
  });

  await test('with fees disabled a policy never charges anyone', () =>
    withRefundFlags({ feesEnabled: false }, () =>
      withPolicy(superAdmin, fixedFee('5.00'), async () => {
        const { rideId, rider } = await book();
        expectStatus(await cancelAs(rider, rideId), 200);
        await EndedRideSettlementService.settleEndedRide(rideId);
        assert.equal((await cancellationOf(rideId)).fee, null);
        assert.deepEqual(await refundLines(rideId), ['SUCCEEDED 20.00 PAYMENT_GATEWAY']);
      }),
    ));

  await test('a fee is kept from the payment, reduced by an administrator and paid back', async () => {
    const allocation = { driver: '60', operator: '25', platform: '15' };
    await withPolicy(superAdmin, fixedFee('6.00', { allocation }), async () => {
      const { rideId, rider } = await book();
      expectStatus(await cancelAs(rider, rideId), 200);
      await Promise.all([
        EndedRideSettlementService.settleEndedRide(rideId),
        EndedRideSettlementService.settleEndedRide(rideId),
      ]);
      assert.deepEqual(await refundLines(rideId), ['SUCCEEDED 14.00 PAYMENT_GATEWAY']);
      const fee = await feeOf(rideId);
      assert.deepEqual(
        [fee.collectionStatus, fee.collectedAmount.toFixed(2)],
        ['COLLECTED', '6.00'],
      );
      assert.deepEqual((fee.allocationSnapshot as { percentages: object }).percentages, allocation);

      const change = (adjustedAmount: string, token = maker.token) =>
        call('POST', `/admin/cancellations/${fee.cancellationId}/fee-adjustments`, token, {
          adjustedAmount,
          reason: REASON,
        });
      expectStatus(await change('2.00', powerless.token), 403);
      expectStatus(await change('7.00'), 422, 'CANCELLATION_FEE_ADJUSTMENT_INVALID');
      const reduced = await change('2.00');
      expectStatus(reduced, 200);
      assert.equal(reduced.body.data.refunds.length, 1);
      assert.equal((await change('2.00')).body.data.refunds.length, 0, 'a repeat changes nothing');
      const after = await feeOf(rideId);
      assert.equal(after.feeAmount.toFixed(2), '6.00', 'the calculation stays');
      assert.equal(after.adjustedAmount.toFixed(2), '2.00');
      const reversal = (await refundsOf(rideId)).find((r) => r.refundStatus === 'PENDING')!;
      assert.deepEqual(
        [reversal.refundReason, reversal.refundAmount.toFixed(2), reversal.approvalStatus],
        ['CANCELLATION_FEE_REVERSAL', '4.00', 'AWAITING_APPROVAL'],
      );
      await assert.rejects(
        prisma.cancellationFee.update({ where: { id: fee.id }, data: { feeAmount: 1 } }),
        'the database refuses to change a calculated fee',
      );
    });
  });

  await test('an unpaid ride leaves the fee outstanding and charges nothing', () =>
    withPolicy(superAdmin, fixedFee('4.00'), async () => {
      const { rideId, rider } = await book({ by: null });
      expectStatus(await cancelAs(rider, rideId), 200);
      await EndedRideSettlementService.settleEndedRide(rideId);
      assert.equal((await feeOf(rideId)).collectionStatus, 'OUTSTANDING');
      assert.equal(await prisma.payment.count({ where: { rideId } }), 0);
    }));

  await test('a fee charged to a driver only asks for a review', () =>
    withPolicy(
      superAdmin,
      { applicableActor: 'DRIVER', ...fixedFee('4.00', { feePayer: 'DRIVER' }) },
      async () => {
        const { rideId, driver, rider } = await book({ status: 'DRIVER_ASSIGNED' });
        expectStatus(await cancelAs(driver!, rideId, { reasonCode: 'VEHICLE_ISSUE' }), 200);
        const seen = await call('GET', `/rides/${rideId}/cancellation`, rider.token);
        assert.equal(seen.body.data.cancellation.cancellationFee, null);
        assert.equal(seen.body.data.refund.cancellationFee, '0.00');
        assert.equal(seen.body.data.refund.maximumRefundableAmount, '20.00');
        await EndedRideSettlementService.settleEndedRide(rideId);
        assert.equal((await feeOf(rideId)).collectionStatus, 'REQUIRES_REVIEW');
        assert.deepEqual(await refundLines(rideId), ['SUCCEEDED 20.00 PAYMENT_GATEWAY']);
        const byDriver = { driverId: driver!.driverId };
        assert.equal(await prisma.driverEarning.count({ where: byDriver }), 0);
        assert.equal(await prisma.driverEarningAdjustment.count({ where: byDriver }), 0);
      },
    ));

  await test('a reason can be corrected without losing the first one', async () => {
    const { rideId, rider } = await book({ by: null });
    expectStatus(await cancelAs(rider, rideId), 200);
    const { id } = await cancellationOf(rideId);
    const correct = (reasonCode: string) =>
      call('POST', `/admin/cancellations/${id}/reason-correction`, maker.token, {
        reasonCode,
        reason: REASON,
      });
    expectStatus(await correct('VEHICLE_ISSUE'), 422, 'CANCELLATION_REASON_INVALID');
    expectStatus(await correct('LONG_WAITING_TIME'), 200);
    const corrected = await cancellationOf(rideId);
    assert.deepEqual(
      [corrected.cancellationReason, corrected.correctedReason],
      ['CHANGE_OF_PLANS', 'LONG_WAITING_TIME'],
    );
    assert.ok(corrected.history.some((entry) => entry.action === 'REASON_CORRECTED'));
    await assert.rejects(
      prisma.cancellationHistory.deleteMany({ where: { cancellationId: id } }),
      'the history is append-only',
    );
  });

  // ----------------------------------------------------------------------------- §28.3 no-shows
  const noShowPolicy = {
    scenario: 'CUSTOMER_NO_SHOW',
    applicableActor: 'DRIVER',
    waitingPeriodSeconds: 300,
    ...fixedFee('5.00', { allocation: { driver: '60', operator: '20', platform: '20' } }),
  };
  const reportCustomer = (booking: Awaited<ReturnType<typeof book>>, body: object = {}) =>
    call('POST', `/driver/rides/${booking.rideId}/no-show`, booking.driver!.token, body);

  await test('a customer no-show needs a policy, a verified arrival and the whole waiting time', async () => {
    const booking = await book({ status: 'DRIVER_ARRIVING' });
    expectStatus(await reportCustomer(booking), 409, 'NO_SHOW_RIDE_STATUS_INVALID');
    await arrive(booking, 1);
    expectStatus(await reportCustomer(booking), 409, 'NO_SHOW_POLICY_MISSING');
    await withPolicy(superAdmin, noShowPolicy, async () => {
      const early = await reportCustomer(booking);
      expectStatus(early, 409, 'NO_SHOW_WAITING_PERIOD_ACTIVE');
      assert.ok(early.body.details?.remaining ?? /remaining/.test(early.text));

      const claimed = await book({ status: 'DRIVER_ARRIVING', by: null });
      await arrive(claimed, 30, false);
      expectStatus(await reportCustomer(claimed), 422, 'NO_SHOW_EVIDENCE_MISSING');
      const missing = await book({ status: 'DRIVER_ARRIVED', by: null });
      expectStatus(await reportCustomer(missing), 422, 'NO_SHOW_EVIDENCE_MISSING');

      const other = await makeDriver('not-assigned');
      const wrongDriver = await call(
        'POST',
        `/driver/rides/${booking.rideId}/no-show`,
        other.token,
        {},
      );
      assert.ok([403, 404].includes(wrongDriver.status), wrongDriver.text);
      expectStatus(
        await call('POST', `/driver/rides/${booking.rideId}/no-show`, booking.rider.token, {}),
        403,
      );
      await withRefundFlags({ customerNoShowEnabled: false }, async () => {
        expectStatus(await reportCustomer(booking), 403, 'NO_SHOW_DISABLED');
      });
      assert.equal(await statusOf(booking.rideId), 'DRIVER_ARRIVED');
    });
  });

  await test('a confirmed customer no-show keeps the fee and shares it once', async () => {
    const fleet = await makeFleet('p21-noshow');
    await seedPolicy(fleet.operatorId);
    await withPolicy(superAdmin, noShowPolicy, async () => {
      const booking = await book({ status: 'DRIVER_ARRIVING', fleet });
      await arrive(booking, 10);
      await NoShowService.recordWaitingStarted(booking.rideId);
      assert.equal(await NoShowService.recordWaitingStarted(booking.rideId), false);
      const contact = { channel: 'CALL', attemptedAt: seconds(120).toISOString() };
      const reports = await Promise.all([
        reportCustomer(booking, { note: 'Nobody came', contactAttempts: [contact] }),
        reportCustomer(booking),
      ]);
      assert.ok(
        reports.some((report) => report.status === 201),
        reports[0].text,
      );
      expectStatus(await reportCustomer(booking), 200);
      const [noShow, ...others] = await prisma.rideNoShow.findMany({
        where: { rideId: booking.rideId },
      });
      assert.equal(others.length, 0);
      assert.equal(noShow.status, 'RECORDED');
      assert.ok(
        !JSON.stringify(noShow.evidence).includes('38.7'),
        'evidence holds distances, not coordinates',
      );
      assert.equal((await cancellationOf(booking.rideId)).cancellationReason, 'CUSTOMER_NO_SHOW');

      await deliverEvents();
      await deliverEvents();
      assert.deepEqual(await refundLines(booking.rideId), ['SUCCEEDED 15.00 PAYMENT_GATEWAY']);
      const { adjustments } = await cancellationOf(booking.rideId);
      assert.deepEqual(
        adjustments.map((row) => `${row.target} ${row.amount.toFixed(2)} ${row.status}`).sort(),
        ['DRIVER_EARNING 3.00 DELIVERED', 'OPERATOR_REVENUE 1.00 DELIVERED'],
        JSON.stringify(adjustments),
      );
      const earnings = await prisma.driverEarning.findMany({ where: { rideId: booking.rideId } });
      assert.deepEqual(
        earnings.map((row) => row.netEarningAmount.toFixed(2)),
        ['3.00'],
      );
      const credits = await prisma.operatorSettlementAdjustment.findMany({
        where: { operatorId: fleet.operatorId },
      });
      assert.deepEqual(
        credits.map((row) => row.amount.toFixed(2)),
        ['1.00'],
      );
      const seen = await call(
        'GET',
        `/driver/rides/${booking.rideId}/cancellation`,
        booking.driver!.token,
      );
      expectStatus(seen, 200);
      const mine = seen.body.data.cancellation;
      assert.equal(mine.earningAdjustments[0].amount, '3.00');
      assert.ok(!('cancellationFee' in mine) && !/refund/i.test(seen.text));

      const review = (decision: string, token = maker.token) =>
        call('POST', `/admin/no-shows/${noShow.id}/review`, token, { decision, reason: REASON });
      expectStatus(await review('CONFIRM', powerless.token), 403);
      expectStatus(await review('CONFIRM'), 200);
      expectStatus(await review('REJECT'), 409, 'NO_SHOW_ALREADY_REVIEWED');
    });
  });

  await test('a rejected customer no-show asks for the fee to be paid back', () =>
    withPolicy(superAdmin, { ...noShowPolicy, refundApplicable: false }, async () => {
      const booking = await book({ status: 'DRIVER_ARRIVING' });
      await arrive(booking, 10);
      const report = await reportCustomer(booking);
      expectStatus(report, 201);
      await EndedRideSettlementService.settleEndedRide(booking.rideId);
      assert.deepEqual(await refundLines(booking.rideId), [], 'the policy keeps the payment');
      const review = await call(
        'POST',
        `/admin/no-shows/${report.body.data.noShow.id}/review`,
        maker.token,
        { decision: 'REJECT', reason: REASON },
      );
      expectStatus(review, 200);
      assert.deepEqual(await refundLines(booking.rideId), [
        'PENDING 15.00 PAYMENT_GATEWAY',
        'PENDING 5.00 PAYMENT_GATEWAY',
      ]);
      assert.equal((await feeOf(booking.rideId)).collectionStatus, 'WAIVED');
    }));

  await test('a driver who does not come is reported, detected and never punished automatically', async () => {
    const policy = {
      scenario: 'DRIVER_NO_SHOW',
      applicableActor: 'CUSTOMER',
      waitingPeriodSeconds: 600,
    };
    const report = (booking: Awaited<ReturnType<typeof book>>, outcome: string) =>
      call('POST', `/rides/${booking.rideId}/driver-no-show`, booking.rider.token, { outcome });
    await withPolicy(superAdmin, policy, async () => {
      const arrived = await book({ status: 'DRIVER_ARRIVED', by: null });
      expectStatus(await report(arrived, 'CANCEL'), 409, 'NO_SHOW_DRIVER_AT_PICKUP');
      const fresh = await book({
        status: 'DRIVER_ASSIGNED',
        by: null,
        data: { assignedAt: seconds(60) },
      });
      expectStatus(await report(fresh, 'CANCEL'), 409, 'NO_SHOW_WAITING_PERIOD_ACTIVE');

      const late = await book({ status: 'DRIVER_ARRIVING' });
      await locateDriver(late.driver!.driverId, 38.9);
      expectStatus(await report(late, 'CANCEL'), 201);
      expectStatus(await report(late, 'CANCEL'), 200);
      assert.equal(await statusOf(late.rideId), 'CANCELLED');
      await EndedRideSettlementService.settleEndedRide(late.rideId);
      assert.deepEqual(await refundLines(late.rideId), ['SUCCEEDED 20.00 PAYMENT_GATEWAY']);
      const byDriver = { driverId: late.driver!.driverId };
      assert.equal(await prisma.driverEarningAdjustment.count({ where: byDriver }), 0);

      const overdue = await book({ status: 'DRIVER_ASSIGNED', by: null });
      assert.ok((await Maintenance.detectDriverNoShows()) >= 1);
      assert.equal(await Maintenance.detectDriverNoShows(), 0);
      const detected = await prisma.rideNoShow.findFirstOrThrow({
        where: { rideId: overdue.rideId },
      });
      assert.equal(detected.reportedBy, null);
      assert.equal(await statusOf(overdue.rideId), 'DRIVER_ASSIGNED', 'detection changes no ride');

      const reassigned = await book({ status: 'DRIVER_ASSIGNED' });
      expectStatus(await report(reassigned, 'REASSIGN'), 201);
      const ride = await prisma.ride.findUniqueOrThrow({ where: { id: reassigned.rideId } });
      assert.equal(ride.driverProfileId, null);
      assert.equal(await prisma.rideCancellation.count({ where: { rideId: ride.id } }), 0);
      await withRefundFlags({ driverNoShowEnabled: false }, async () => {
        expectStatus(await report(overdue, 'CANCEL'), 403, 'NO_SHOW_DISABLED');
      });
    });
  });

  await test('after a reassignment the next driver can be reported too', () =>
    withPolicy(
      superAdmin,
      { scenario: 'DRIVER_NO_SHOW', applicableActor: 'CUSTOMER', waitingPeriodSeconds: 600 },
      async () => {
        const { rideId, rider } = await book({ status: 'DRIVER_ASSIGNED' });
        const report = (outcome: string) =>
          call('POST', `/rides/${rideId}/driver-no-show`, rider.token, { outcome });
        const first = await report('REASSIGN');
        expectStatus(first, 201);
        expectStatus(await report('REASSIGN'), 200);

        const next = await makeDriver('p21-next');
        await prisma.outboxEvent.deleteMany({
          where: { aggregateType: 'DRIVER', aggregateId: next.driverId },
        });
        await prisma.rideAssignment.create({
          data: { rideId, driverProfileId: next.driverId, status: 'ACTIVE' },
        });
        const assign = (assignedAt: Date) =>
          prisma.ride.update({
            where: { id: rideId },
            data: { status: 'DRIVER_ASSIGNED', driverProfileId: next.driverId, assignedAt },
          });
        await assign(seconds(60));
        const repeated = await report('REASSIGN');
        expectStatus(repeated, 200);
        assert.equal(repeated.body.data.noShow.id, first.body.data.noShow.id);
        assert.equal(await statusOf(rideId), 'DRIVER_ASSIGNED', 'a repeat takes no driver away');

        await assign(seconds(1_200));
        const second = await report('CANCEL');
        expectStatus(second, 201);
        assert.notEqual(second.body.data.noShow.id, first.body.data.noShow.id);
        assert.equal(await statusOf(rideId), 'CANCELLED');
        const reported = await prisma.rideNoShow.findUniqueOrThrow({
          where: { id: second.body.data.noShow.id },
        });
        assert.equal(reported.reportedAgainst, next.driverId);
        expectStatus(await report('CANCEL'), 200);
      },
    ));

  await test('a no-show decision can be disputed by the people involved', () =>
    withPolicy(superAdmin, noShowPolicy, async () => {
      const booking = await book({ status: 'DRIVER_ARRIVING', by: null });
      await arrive(booking, 10);
      expectStatus(await reportCustomer(booking), 201);
      const dispute = (token: string, disputeReason = 'NO_SHOW_DECISION') =>
        call('POST', `/rides/${booking.rideId}/cancellation/disputes`, token, {
          disputeReason,
          description: 'I was waiting at the main entrance.',
        });
      await withRefundFlags({ noShowDisputesEnabled: false }, async () => {
        expectStatus(await dispute(booking.rider.token), 403, 'NO_SHOW_DISABLED');
      });
      expectStatus(await dispute((await makeRider('nosy')).token), 404);
      expectStatus(
        await dispute(booking.rider.token, 'EARNING_ADJUSTMENT'),
        422,
        'REFUND_DISPUTE_TYPE_INVALID',
      );
      expectStatus(await dispute(booking.rider.token), 201);
      expectStatus(await dispute(booking.rider.token), 409, 'REFUND_DISPUTE_ALREADY_OPEN');
      const byDriver = await call(
        'POST',
        `/driver/rides/${booking.rideId}/cancellation/disputes`,
        booking.driver!.token,
        { disputeReason: 'EARNING_ADJUSTMENT', description: 'My share is missing here.' },
      );
      expectStatus(byDriver, 201);
    }));

  // --------------------------------------------------------------- §28.8 dispatch and recovery
  await test('cancelling stops dispatch, withdraws offers and frees the driver', async () => {
    const { rideId, rider } = await book({ status: 'SEARCHING', by: null });
    const offered = await makeDriver('offered');
    const session = await prisma.dispatchSession.create({
      data: { rideId, status: 'WAITING_FOR_RESPONSE', startedAt: new Date() },
    });
    const offer = await prisma.rideOffer.create({
      data: {
        rideId,
        driverProfileId: offered.driverId,
        dispatchSessionId: session.id,
        status: 'SENT',
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    const [, accepted] = await Promise.all([
      cancelAs(rider, rideId),
      call('PATCH', `/rides/${rideId}/accept`, offered.token, {}),
    ]);
    assert.notEqual(accepted.status, 200, 'a driver who is not eligible cannot take it either');
    assert.equal(await statusOf(rideId), 'CANCELLED');
    const stopped = await prisma.dispatchSession.findUniqueOrThrow({ where: { id: session.id } });
    assert.equal(stopped.status, 'CANCELLED');
    const withdrawn = await prisma.rideOffer.findUniqueOrThrow({ where: { id: offer.id } });
    assert.equal(withdrawn.status, 'WITHDRAWN');

    const assigned = await book({ status: 'DRIVER_ASSIGNED', by: null });
    expectStatus(await cancelAs(assigned.rider, assigned.rideId), 200);
    const active = { rideId: assigned.rideId, status: 'ACTIVE' as const };
    assert.equal(await prisma.rideAssignment.count({ where: active }), 0);
  });

  await test('a lost event and a stopped worker are repaired by the maintenance job', async () => {
    const { rideId } = await book();
    // The Ride ended without Part 21 hearing about it.
    await prisma.ride.update({
      where: { id: rideId },
      data: { status: 'NO_DRIVER_FOUND', noDriverFoundAt: new Date() },
    });
    const [first, second] = await Promise.all([Maintenance.run(), Maintenance.run()]);
    assert.ok(first ?? second, 'one of the two runs held the lock');
    assert.equal((await cancellationOf(rideId)).cancellationReason, 'NO_DRIVER_FOUND');
    assert.deepEqual(await refundLines(rideId), ['SUCCEEDED 20.00 PAYMENT_GATEWAY']);
    await Maintenance.run();
    assert.equal((await refundsOf(rideId)).length, 1);
    assert.equal(await prisma.rideCancellation.count({ where: { rideId } }), 1);
  });

  await test('a failing notification never undoes a cancellation or a refund', async () => {
    const original = NotificationService.dispatch;
    NotificationService.dispatch = () => Promise.reject(new Error('push is down'));
    try {
      const { rideId, rider } = await book();
      expectStatus(await cancelAs(rider, rideId), 200);
      await EndedRideSettlementService.settleEndedRide(rideId);
      assert.equal(await paymentStatus(rideId), 'REFUNDED');
    } finally {
      NotificationService.dispatch = original;
    }
  });

  // --------------------------------------------------------------------------- §28.9 privacy
  await test('each audience sees only its own rides and nothing internal', async () => {
    const fleet = await makeFleet('p21-privacy');
    const other = await makeOperator('p21-other');
    const manager = await makeManager('p21-manager', fleet.operatorId, ['DRIVER_VIEW']);
    const blind = await makeManager('p21-blind', fleet.operatorId, []);
    const booking = await book({ status: 'DRIVER_ASSIGNED', by: null, fleet });
    expectStatus(
      await cancelAs(maker, booking.rideId, {
        reasonCode: 'SAFETY_CONCERN',
        note: 'Internal investigation 77',
      }),
      200,
    );
    const { id } = await cancellationOf(booking.rideId);

    const stranger = await makeRider('p21-stranger');
    const path = `/rides/${booking.rideId}/cancellation`;
    expectStatus(await call('GET', path, stranger.token), 404, 'CANCELLATION_RIDE_NOT_FOUND');
    const nobody = await makeDriver('p21-nobody');
    expectStatus(
      await call('GET', `/driver/rides/${booking.rideId}/cancellation`, nobody.token),
      404,
    );

    const own = await call('GET', path, booking.rider.token);
    const driverView = await call(
      'GET',
      `/driver/rides/${booking.rideId}/cancellation`,
      booking.driver!.token,
    );
    const operatorView = await call('GET', '/operator/cancellations', fleet.token);
    const managerView = await call('GET', '/fleet/cancellations', manager.token);
    for (const view of [own, driverView, operatorView, managerView]) {
      expectStatus(view, 200);
      assert.ok(!view.text.includes('Internal investigation'), 'the note is internal');
    }
    for (const view of [operatorView, managerView]) {
      assert.equal(view.body.data.cancellations.length, 1);
      assert.ok(!view.text.includes(booking.rider.customerId), 'the customer is not named');
    }
    const elsewhere = await call('GET', '/operator/cancellations', other.token);
    assert.equal(elsewhere.body.data.cancellations.length, 0);
    expectStatus(await call('GET', '/fleet/cancellations', blind.token), 403);
    const summary = await call('GET', '/operator/cancellations/summary', fleet.token);
    assert.deepEqual(summary.body.data.summary.bySource, {
      CUSTOMER: 0,
      DRIVER: 0,
      ADMIN: 1,
      SYSTEM: 0,
    });
    expectStatus(await call('GET', '/fleet/cancellations/summary', manager.token), 200);
    const revenueDispute = (token: string) =>
      call('POST', `/operator/cancellations/rides/${booking.rideId}/disputes`, token, {
        disputeReason: 'REVENUE_ADJUSTMENT',
        description: 'Our share of the fee is missing.',
      });
    expectStatus(await revenueDispute(other.token), 404);
    expectStatus(await revenueDispute(fleet.token), 201);

    for (const target of [
      '/admin/cancellations',
      `/admin/cancellations/${id}`,
      '/admin/no-shows',
    ]) {
      expectStatus(await call('GET', target, powerless.token), 403);
      expectStatus(await call('GET', target, checker.token), 200);
    }
    const detail = await call('GET', `/admin/cancellations/${id}`, checker.token);
    assert.equal(detail.body.data.cancellation.internalNote, 'Internal investigation 77');
    expectStatus(
      await call('GET', `/admin/cancellations/${crypto.randomUUID()}`, checker.token),
      404,
      'CANCELLATION_NOT_FOUND',
    );
  });

  await test('people are told about a no-show and the review', async () => {
    const reviewer = await makeAdmin('p21-reviewer', ['admin:no-show:review']);
    await withPolicy(superAdmin, noShowPolicy, async () => {
      const booking = await book({ status: 'DRIVER_ARRIVING', by: null });
      await arrive(booking, 10);
      expectStatus(await reportCustomer(booking), 201);
      assert.equal(await notified(booking.rider.user.id, 'No-show recorded'), true);
      assert.equal(await notified(reviewer.user.id, 'No-show recorded'), true);
    });
  });

  await test('a ride that goes on is never recorded as cancelled', async () => {
    const { rideId } = await book({ by: null });
    assert.equal(await CancellationRecorder.ensureRecorded(rideId), null);
    await assert.rejects(
      NoShowService.detectDriver(rideId),
      errorCode('NO_SHOW_RIDE_STATUS_INVALID'),
    );
  });

  await test('an approved exceptional termination is recorded with its approval', async () => {
    ConfigProvider.setOverride(EXCEPTIONAL_TERMINATION_FLAG, true);
    try {
      const { rideId } = await book({ status: 'IN_PROGRESS' });
      const asked = await call('POST', `/admin/rides/${rideId}/terminate`, maker.token, {
        outcome: 'CANCELLED',
        reason: REASON,
      });
      expectStatus(asked, 202);
      const { approvalId, payloadHash } = asked.body.data;
      const approved = await call('POST', `/admin/approvals/${approvalId}/approve`, checker.token, {
        expectedPayloadHash: payloadHash,
      });
      expectStatus(approved, 200);
      assert.equal(await statusOf(rideId), 'CANCELLED');
      const cancellation = await cancellationOf(rideId);
      assert.equal(cancellation.rideStatusAtCancellation, 'IN_PROGRESS');
      assert.equal(cancellation.approvalReference, approvalId);
      assert.equal(await EndedRideSettlementService.settleEndedRide(rideId), 'MANUAL');
      assert.deepEqual(await refundLines(rideId), [], 'a person decides about a started trip');
    } finally {
      ConfigProvider.clearOverrides();
    }
  });
});
