import './helpers/isolated-redis-db';
import './helpers/part21-env';
import crypto from 'node:crypto';
import type { Refund } from '@prisma/client';
import { CancellationRefundIntegrationService as Integration } from '../src/modules/cancellation-refund/cancellation-refund.integration.service';
import { CancellationRefundMaintenanceService as Maintenance } from '../src/modules/cancellation-refund/cancellation-refund.maintenance.service';
import { DisputeService } from '../src/modules/cancellation-refund/dispute.service';
import { AdjustmentInstructionService } from '../src/modules/cancellation-refund/instruction.service';
import { RefundService } from '../src/modules/cancellation-refund/refund.service';
import { EndedRideSettlementService as Settlement } from '../src/modules/cancellation-refund/settlement.service';
import { EarningService } from '../src/modules/earning/earning.service';
import { SYSTEM_ACTOR } from '../src/modules/earning/earning.state';
import { OperatorRevenueService } from '../src/modules/operator-finance/revenue.service';
import { WalletRefundService } from '../src/modules/wallet/wallet.refund.service';
import { AppError } from '../src/utils/errors';
import { makeDriver, seedPolicy, test, addFare } from './helpers/part19-fixtures';
import { DAY, notified } from './helpers/part20-fixtures';
import {
  REASON,
  assert,
  book,
  call,
  cancelAs,
  cancellationOf,
  decideRefund,
  deliverEvents,
  errorCode,
  expectStatus,
  fixedFee,
  gateway,
  key,
  makeFleet,
  makeRider,
  makeStaff,
  paymentStatus,
  prisma,
  providerRefunds,
  refundLines,
  refundsOf,
  runPart21Suite,
  walletBalance,
  withPolicy,
  withRefundFlags,
  type Booking,
} from './helpers/part21-fixtures';

runPart21Suite('Part 21 refunds test', async () => {
  const { maker, checker, powerless, superAdmin } = await makeStaff();
  const settle = (rideId: string) => Settlement.settleEndedRide(rideId);
  const cancelled = async (options: Parameters<typeof book>[0] = {}): Promise<Booking> => {
    const booking = await book(options);
    expectStatus(await cancelAs(booking.rider, booking.rideId), 200);
    return booking;
  };
  const completed = (options: Parameters<typeof book>[0] = {}): Promise<Booking> =>
    book({ status: 'COMPLETED', fare: 30, ...options });
  const request = ({ rideId, rider }: Booking, body: object = {}, headers = key()) =>
    call(
      'POST',
      `/rides/${rideId}/refund-requests`,
      rider.token,
      { reason: 'INCORRECT_CHARGE', ...body },
      headers,
    );
  const initiate = (rideId: string, body: object = {}, headers = key(), token = maker.token) =>
    call(
      'POST',
      `/admin/rides/${rideId}/refund`,
      token,
      { refundReason: 'SERVICE_FAILURE', reason: REASON, ...body },
      headers,
    );
  const only = async (rideId: string): Promise<Refund> => {
    const refunds = await refundsOf(rideId);
    assert.equal(refunds.length, 1);
    return refunds[0];
  };
  const reload = (id: string): Promise<Refund> =>
    prisma.refund.findUniqueOrThrow({ where: { id } });
  const age = (id: string, minutes: number): Promise<unknown> =>
    prisma.$executeRaw`
      UPDATE "refunds" SET "updatedAt" = now() - make_interval(mins => ${minutes}) WHERE "id" = ${id}`;
  const queue = (result: object): void =>
    gateway.queueResponse('refundPayment', result as Parameters<typeof gateway.queueResponse>[1]);
  const providerFailure = (code: string, retryable: boolean): object => ({
    ok: false,
    error: { code, message: 'Refused by the provider', retryable },
  });

  // --------------------------------------------------------- automatic refunds of ended rides
  await test('a captured payment is refunded in full after every kind of cancellation', async () => {
    const byCustomer = await cancelled();
    await settle(byCustomer.rideId);
    const first = await only(byCustomer.rideId);
    assert.deepEqual(
      [first.refundStatus, first.refundAmount.toFixed(2), first.refundReason, first.approvalStatus],
      ['SUCCEEDED', '20.00', 'CUSTOMER_CANCELLATION', 'NOT_REQUIRED'],
    );
    assert.ok(first.gatewayRefundReference, 'the provider reference is kept');
    assert.equal(await paymentStatus(byCustomer.rideId), 'REFUNDED');

    const byDriver = await book({ status: 'DRIVER_ASSIGNED' });
    expectStatus(
      await cancelAs(byDriver.driver!, byDriver.rideId, { reasonCode: 'VEHICLE_ISSUE' }),
      200,
    );
    await settle(byDriver.rideId);
    assert.equal((await only(byDriver.rideId)).refundReason, 'DRIVER_CANCELLATION');

    const system = await book({ status: 'SEARCHING' });
    await prisma.ride.update({
      where: { id: system.rideId },
      data: { status: 'NO_DRIVER_FOUND', noDriverFoundAt: new Date() },
    });
    await settle(system.rideId);
    assert.equal((await only(system.rideId)).refundReason, 'NO_DRIVER_FOUND');
  });

  await test('an authorization is released, not refunded', async () => {
    const { rideId } = await cancelled({ by: 'AUTHORIZED' });
    assert.equal(await settle(rideId), 'VOIDED');
    assert.equal(await settle(rideId), 'NOTHING_DUE');
    assert.equal(await paymentStatus(rideId), 'CANCELLED');
    assert.deepEqual(await refundLines(rideId), []);
    const { history } = await cancellationOf(rideId);
    assert.equal(history.filter((entry) => entry.action === 'PAYMENT_RELEASED').length, 1);
  });

  await test('from an authorization only the approved fee is captured', () =>
    withPolicy(superAdmin, fixedFee('4.50'), async () => {
      const { rideId } = await cancelled({ by: 'AUTHORIZED' });
      await settle(rideId);
      await settle(rideId);
      const { fee } = await cancellationOf(rideId);
      assert.deepEqual(
        [fee!.collectionStatus, fee!.collectedAmount.toFixed(2)],
        ['COLLECTED', '4.50'],
      );
      const payment = await prisma.payment.findUniqueOrThrow({ where: { rideId } });
      assert.equal(payment.amount.toFixed(2), '4.50');
      assert.deepEqual(await refundLines(rideId), []);
    }));

  await test('a wallet payment goes back to the wallet, once, through the ledger', async () => {
    const { rideId, rider } = await cancelled({ by: 'WALLET' });
    await Promise.all([settle(rideId), settle(rideId), settle(rideId)]);
    assert.equal(await walletBalance(rider.user.id), '20.00');
    const refund = await only(rideId);
    assert.deepEqual([refund.refundStatus, refund.refundMethod], ['SUCCEEDED', 'WALLET']);
    const credit = await prisma.walletTransaction.findUniqueOrThrow({
      where: { id: refund.walletTransactionId! },
    });
    assert.equal(credit.originalTransactionId, refund.originalWalletTransactionId);
    assert.ok(credit.ledgerTransactionId, 'the credit is a balanced ledger posting');
    assert.equal(await prisma.walletTransaction.count({ where: { rideId, type: 'REFUND' } }), 1);
  });

  await test('a split payment returns each part the way it was paid', async () => {
    const { rideId, rider } = await cancelled({ by: 'SPLIT' });
    await settle(rideId);
    await settle(rideId);
    assert.deepEqual(await refundLines(rideId), [
      'SUCCEEDED 15.00 PAYMENT_GATEWAY',
      'SUCCEEDED 5.00 WALLET',
    ]);
    assert.equal(await walletBalance(rider.user.id), '5.00');
  });

  await test('a failed payment creates no refund, and an uncertain one waits', async () => {
    const failed = await book();
    await prisma.payment.update({ where: { rideId: failed.rideId }, data: { status: 'FAILED' } });
    expectStatus(await cancelAs(failed.rider, failed.rideId), 200);
    assert.equal(await settle(failed.rideId), 'NOTHING_DUE');
    expectStatus(await request(failed), 409, 'REFUND_NOT_ELIGIBLE');

    const disputed = await cancelled();
    await prisma.payment.update({
      where: { rideId: disputed.rideId },
      data: { status: 'DISPUTED' },
    });
    await settle(disputed.rideId);
    const view = await call('GET', `/rides/${disputed.rideId}/cancellation`, disputed.rider.token);
    assert.equal(view.body.data.refund.paymentState, 'UNCERTAIN');
    assert.equal(view.body.data.refund.reason, 'PAYMENT_UNCERTAIN');
    for (const { rideId } of [failed, disputed]) assert.deepEqual(await refundLines(rideId), []);
  });

  await test('events arriving twice or out of order refund once', async () => {
    const { rideId } = await cancelled();
    await deliverEvents();
    const refund = await only(rideId);
    assert.equal(refund.refundStatus, 'SUCCEEDED');
    const result = { rideId, part21RefundId: refund.id };
    await Promise.all([
      Integration.onPaymentRefundResult(result),
      Integration.onPaymentRefundResult(result),
      Integration.onRideEndedOrPaid({ rideId }),
      Integration.onRideEndedOrPaid({ rideId }),
    ]);
    await Integration.onPaymentRefundResult({ part21RefundId: 'someone-elses-refund' });
    const after = await only(rideId);
    assert.equal(after.version, refund.version, 'nothing changed');
    assert.equal(await prisma.paymentRefund.count({ where: { payment: { rideId } } }), 1);
  });

  // ------------------------------------------------------------------------ customer requests
  await test('a customer asks for a partial refund, a second person approves it', async () => {
    const booking = await completed();
    expectStatus(await request(booking, {}, {}), 400, 'REFUND_IDEMPOTENCY_KEY_REQUIRED');
    const headers = key();
    const calls = providerRefunds();
    const created = await request(
      booking,
      { amount: '12.50', description: 'Wrong route' },
      headers,
    );
    expectStatus(created, 201);
    assert.equal(created.body.data.refunds[0].state, 'AWAITING_APPROVAL');
    expectStatus(await request(booking, { amount: '12.50' }, headers), 200);
    expectStatus(
      await request(booking, { amount: '3.00' }, headers),
      409,
      'REFUND_IDEMPOTENCY_CONFLICT',
    );
    expectStatus(await request(booking), 409, 'REFUND_REQUEST_ALREADY_OPEN');
    const refund = await only(booking.rideId);
    assert.equal(providerRefunds(), calls, 'nothing is sent before the approval');

    expectStatus(await decideRefund(refund.id, powerless), 403);
    expectStatus(await decideRefund(refund.id, booking.rider), 403);
    expectStatus(await decideRefund(refund.id, checker), 200);
    const done = await only(booking.rideId);
    assert.deepEqual(
      [done.refundStatus, done.approvalStatus, done.approvedBy, done.approvedAmount?.toFixed(2)],
      ['SUCCEEDED', 'APPROVED', checker.user.id, '12.50'],
    );
    assert.equal(await paymentStatus(booking.rideId), 'PARTIALLY_REFUNDED');
    expectStatus(await decideRefund(refund.id, checker), 409, 'REFUND_NOT_AWAITING_APPROVAL');
    assert.equal(await notified(booking.rider.user.id, 'Refund completed'), true);
  });

  await test('several partial refunds never exceed the payment', async () => {
    const booking = await completed();
    for (const amount of ['10.00', '15.00']) {
      expectStatus(await request(booking, { amount }), 201);
      const open = (await refundsOf(booking.rideId)).find((r) => r.refundStatus === 'PENDING')!;
      expectStatus(await decideRefund(open.id, checker), 200);
    }
    const tooMuch = await request(booking, { amount: '5.01' });
    expectStatus(tooMuch, 422, 'REFUND_EXCEEDS_REFUNDABLE');
    expectStatus(await request(booking, { amount: '5.00' }), 201);
    const last = (await refundsOf(booking.rideId)).find((r) => r.refundStatus === 'PENDING')!;
    expectStatus(await decideRefund(last.id, checker), 200);
    assert.equal(await paymentStatus(booking.rideId), 'REFUNDED');
    expectStatus(await request(booking), 409, 'REFUND_NOT_ELIGIBLE');
  });

  await test('concurrent refund requests cannot reserve the same money', async () => {
    const { rideId } = await completed();
    const results = await Promise.all(
      Array.from({ length: 4 }, () => initiate(rideId, { amount: '20.00' })),
    );
    assert.deepEqual(results.map((result) => result.status).sort(), [202, 422, 422, 422]);
    assert.deepEqual(await refundLines(rideId), ['PENDING 20.00 PAYMENT_GATEWAY']);
  });

  await test('a customer who asks several times at once opens one request', async () => {
    const booking = await completed();
    const results = await Promise.all(
      Array.from({ length: 4 }, () => request(booking, { amount: '2.00' })),
    );
    assert.deepEqual(results.map((result) => result.status).sort(), [201, 409, 409, 409]);
    assert.deepEqual(await refundLines(booking.rideId), ['PENDING 2.00 PAYMENT_GATEWAY']);
  });

  await test('a rejected request releases its reservation', async () => {
    const booking = await completed();
    expectStatus(await request(booking), 201);
    const refund = await only(booking.rideId);
    expectStatus(await initiate(booking.rideId, { amount: '1.00' }), 409, 'REFUND_NOT_ELIGIBLE');
    expectStatus(await decideRefund(refund.id, powerless, 'reject'), 403);
    expectStatus(await decideRefund(refund.id, checker, 'reject'), 200);
    const rejected = await reload(refund.id);
    assert.deepEqual([rejected.refundStatus, rejected.approvalStatus], ['CANCELLED', 'REJECTED']);
    const shown = await call('GET', `/refunds/${refund.id}`, booking.rider.token);
    assert.equal(shown.body.data.refund.state, 'REJECTED');
    assert.ok(!shown.text.includes(REASON), 'the internal note stays internal');
    expectStatus(await request(booking), 201);
  });

  await test('small refunds may skip the approval, completed rides may be excluded', async () => {
    await withRefundFlags({ autoApprovalMaxAmount: 5 }, async () => {
      const booking = await completed();
      expectStatus(await request(booking, { amount: '5.00' }), 201);
      assert.equal((await only(booking.rideId)).refundStatus, 'SUCCEEDED');
      expectStatus(await request(booking, { amount: '5.01' }), 201);
      assert.equal((await refundsOf(booking.rideId))[1].approvalStatus, 'AWAITING_APPROVAL');
    });
    await withRefundFlags({ completedRideRequestsEnabled: false }, async () => {
      expectStatus(await request(await completed()), 409, 'REFUND_NOT_ELIGIBLE');
    });
    const { rideId, rider } = await book();
    expectStatus(await request({ rideId, rider, driver: null }), 409, 'REFUND_NOT_ELIGIBLE');
  });

  await test('a policy without refunds keeps the payment, and support can still refund', () =>
    withPolicy(superAdmin, { refundApplicable: false }, async () => {
      const booking = await cancelled();
      await settle(booking.rideId);
      assert.deepEqual(await refundLines(booking.rideId), []);
      expectStatus(await request(booking), 409, 'REFUND_NOT_ELIGIBLE');
      expectStatus(await initiate(booking.rideId), 202);
    }));

  // --------------------------------------------------------------------- administrator refunds
  await test('an administrator starts a refund and another one approves it', async () => {
    const { rideId } = await completed();
    const headers = key();
    expectStatus(await initiate(rideId, {}, key(), powerless.token), 403);
    const started = await initiate(rideId, { amount: '8.00' }, headers);
    expectStatus(started, 202);
    expectStatus(await initiate(rideId, { amount: '8.00' }, headers), 200);
    const refund = await only(rideId);
    const own = await decideRefund(refund.id, maker);
    assert.ok([403, 409].includes(own.status), `the maker cannot approve: ${own.text}`);
    await withRefundFlags({ superAdminMinAmount: 8 }, async () => {
      const denied = await decideRefund(refund.id, checker);
      assert.notEqual(denied.status, 200, denied.text);
      assert.equal((await reload(refund.id)).approvalStatus, 'AWAITING_APPROVAL');
      expectStatus(await decideRefund(refund.id, superAdmin), 200);
    });
    assert.equal((await reload(refund.id)).refundStatus, 'SUCCEEDED');
    const audits = await prisma.adminAuditLog.findMany({
      where: { resourceType: 'REFUND', resourceId: refund.id },
    });
    assert.deepEqual(audits.map((entry) => entry.eventType).sort(), [
      'refund.approved',
      'refund.initiated',
    ]);
  });

  await test('the refund method follows the payment unless wallet refunds are enabled', async () => {
    const card = await cancelled();
    const byWallet = { refundMethod: 'WALLET' };
    expectStatus(await initiate(card.rideId, byWallet), 422, 'REFUND_METHOD_UNSUPPORTED');
    await withRefundFlags({ refundToWalletEnabled: true }, async () => {
      expectStatus(await initiate(card.rideId, byWallet), 202);
      const refund = await only(card.rideId);
      expectStatus(await decideRefund(refund.id, checker), 200);
      assert.equal((await reload(refund.id)).refundStatus, 'SUCCEEDED');
      assert.equal(await walletBalance(card.rider.user.id), '20.00');
      await settle(card.rideId);
      assert.equal((await refundsOf(card.rideId)).length, 1, 'the card is not refunded as well');
    });
    const paidByWallet = await cancelled({ by: 'WALLET' });
    expectStatus(
      await initiate(paidByWallet.rideId, { refundMethod: 'PAYMENT_GATEWAY' }),
      422,
      'REFUND_METHOD_UNSUPPORTED',
    );
  });

  // ---------------------------------------------------------------------- results and recovery
  await test('a refused refund fails, frees the money and is tried again', async () => {
    const { rideId } = await cancelled();
    queue(providerFailure('CARD_ERROR', false));
    assert.equal(await settle(rideId), 'MANUAL');
    const failed = await only(rideId);
    assert.equal(failed.refundStatus, 'FAILED');
    assert.ok(failed.failureCode);
    await settle(rideId);
    assert.deepEqual(await refundLines(rideId), [
      'FAILED 20.00 PAYMENT_GATEWAY',
      'SUCCEEDED 20.00 PAYMENT_GATEWAY',
    ]);
  });

  await test('the job also tries again when a fee was kept', () =>
    withPolicy(superAdmin, fixedFee('4.00'), async () => {
      const { rideId } = await cancelled();
      queue(providerFailure('CARD_ERROR', false));
      assert.equal(await settle(rideId), 'MANUAL');
      assert.equal((await cancellationOf(rideId)).fee!.collectionStatus, 'COLLECTED');
      assert.ok((await Settlement.settleEndedRides()).includes(rideId));
      const lines = ['FAILED 16.00 PAYMENT_GATEWAY', 'SUCCEEDED 16.00 PAYMENT_GATEWAY'];
      assert.deepEqual(await refundLines(rideId), lines);
      assert.ok(!(await Settlement.settleEndedRides()).includes(rideId));
      assert.deepEqual(await refundLines(rideId), lines);
    }));

  await test('a timeout after submission is never sent twice and stays reserved', async () => {
    const { rideId, rider } = await cancelled();
    queue(providerFailure('TIMEOUT', true));
    await settle(rideId);
    const refund = await only(rideId);
    assert.ok(['REQUIRES_REVIEW', 'PROCESSING'].includes(refund.refundStatus), refund.refundStatus);
    const sent = providerRefunds();
    await settle(rideId);
    await RefundService.execute(refund.id);
    assert.equal(providerRefunds(), sent, 'no second refund was sent');
    expectStatus(await initiate(rideId, { amount: '1.00' }), 409, 'REFUND_NOT_ELIGIBLE');

    // Part 17 learns the result later, from a webhook or its own reconciliation.
    const providerRefundId = `mock-late-${crypto.randomUUID()}`;
    await prisma.paymentRefund.update({
      where: { refundId: refund.id },
      data: { status: 'SUCCEEDED', providerRefundId, failureCode: null, failureMessage: null },
    });
    await age(refund.id, 5);
    assert.ok((await Maintenance.reconcileOpen()) >= 1);
    const settled = await prisma.refund.findUniqueOrThrow({
      where: { id: refund.id },
      include: { attempts: true },
    });
    assert.deepEqual(
      [settled.refundStatus, settled.gatewayRefundReference],
      ['SUCCEEDED', providerRefundId],
    );
    assert.equal(settled.attempts.length, 1);
    assert.ok(settled.attempts[0].reconciledAt);
    const shown = await call('GET', `/refunds/${refund.id}`, rider.token);
    assert.ok(!shown.text.includes(providerRefundId), 'provider references are internal');
  });

  const slowRefund = (): string => {
    const providerRefundId = `mock-slow-${crypto.randomUUID()}`;
    const data = {
      providerStatus: 'pending',
      status: 'PROCESSING',
      amount: '20.00',
      currency: 'EUR',
    };
    queue({ ok: true, data: { providerRefundId, ...data } });
    return providerRefundId;
  };

  await test('provider webhooks finish a refund once, repeated or out of order', async () => {
    const { rideId } = await cancelled();
    const providerRefundId = slowRefund();
    await settle(rideId);
    assert.equal((await only(rideId)).refundStatus, 'PROCESSING');
    const { paymentReference } = await prisma.payment.findUniqueOrThrow({ where: { rideId } });
    const webhook = async (eventType: string, providerEventId = crypto.randomUUID()) => {
      const raw = JSON.stringify(
        gateway.buildWebhookEventPayload({
          providerEventId,
          eventType,
          paymentReference,
          providerRefundId,
          amount: '20.00',
          currency: 'EUR',
        }),
      );
      const signature = {
        'content-type': 'application/json',
        'x-mock-signature': gateway.signWebhook(raw),
      };
      return call('POST', '/webhooks/payments/mock', undefined, raw, signature);
    };
    const eventId = crypto.randomUUID();
    expectStatus(await webhook('refund.succeeded', eventId), 200);
    expectStatus(await webhook('refund.succeeded', eventId), 200);
    await deliverEvents();
    const done = await only(rideId);
    assert.deepEqual(
      [done.refundStatus, done.gatewayRefundReference],
      ['SUCCEEDED', providerRefundId],
    );
    await webhook('refund.failed');
    await deliverEvents();
    assert.equal((await only(rideId)).refundStatus, 'SUCCEEDED', 'a late event changes nothing');
  });

  await test('a refund that stays pending is flagged for review', async () => {
    const { rideId } = await cancelled();
    slowRefund();
    await settle(rideId);
    const refund = await only(rideId);
    assert.equal(refund.refundStatus, 'PROCESSING');
    await age(refund.id, 45);
    await Maintenance.reconcileOpen();
    const flagged = await reload(refund.id);
    assert.deepEqual(
      [flagged.refundStatus, flagged.failureCode],
      ['REQUIRES_REVIEW', 'RESULT_OVERDUE'],
    );
  });

  await test('an uncertain wallet credit is finished once, a refused one fails', async () => {
    const original = WalletRefundService.credit;
    const uncertain = await cancelled({ by: 'WALLET' });
    WalletRefundService.credit = async (input) => {
      await original(input);
      throw new Error('connection lost after the commit');
    };
    try {
      await settle(uncertain.rideId);
    } finally {
      WalletRefundService.credit = original;
    }
    const refund = await only(uncertain.rideId);
    assert.equal(refund.refundStatus, 'REQUIRES_REVIEW');
    await age(refund.id, 5);
    await Maintenance.reconcileOpen();
    assert.equal((await reload(refund.id)).refundStatus, 'SUCCEEDED');
    assert.equal(await walletBalance(uncertain.rider.user.id), '20.00', 'credited once');

    const refused = await cancelled({ by: 'WALLET' });
    WalletRefundService.credit = () =>
      Promise.reject(new AppError('The wallet is closed', 409, 'WALLET_CLOSED'));
    try {
      await settle(refused.rideId);
    } finally {
      WalletRefundService.credit = original;
    }
    const failed = await only(refused.rideId);
    assert.equal(failed.refundStatus, 'FAILED');
    assert.equal(await walletBalance(refused.rider.user.id), '0.00');
    await settle(refused.rideId);
    assert.equal(await walletBalance(refused.rider.user.id), '20.00', 'the retry pays');
  });

  await test('a stopped worker leaves nothing behind', async () => {
    const booking = await cancelled();
    const [left] = await RefundService.create({
      rideId: booking.rideId,
      amount: null,
      reason: 'CUSTOMER_CANCELLATION',
      requestReference: `ride-ended:${booking.rideId}:0`,
      actor: SYSTEM_ACTOR,
      approvalRequired: () => false,
    });
    await age(left.id, 5);
    assert.ok((await Maintenance.executeApproved()) >= 1);
    assert.equal((await reload(left.id)).refundStatus, 'SUCCEEDED');

    const waiting = await completed();
    expectStatus(await request(waiting), 201);
    const refund = await only(waiting.rideId);
    await prisma.makerCheckerRequest.update({
      where: { id: refund.approvalRequestId! },
      data: { status: 'EXPIRED' },
    });
    await prisma.$executeRaw`
      UPDATE "refunds" SET "approvalRequestId" = NULL, "updatedAt" = now() - interval '5 minutes'
       WHERE "id" = ${refund.id}`;
    assert.ok((await Maintenance.requestMissingApprovals()) >= 1);
    assert.ok((await reload(refund.id)).approvalRequestId, 'the approvers are asked again');

    await prisma.refund.update({ where: { id: left.id }, data: { notifiedStatus: null } });
    await age(left.id, 5);
    assert.ok((await Maintenance.sendMissedNotices()) >= 1);
    assert.equal((await reload(left.id)).notifiedStatus, 'SUCCEEDED');
  });

  await test('refund records cannot be rewritten or deleted', async () => {
    const { rideId } = await cancelled();
    await settle(rideId);
    const refund = await only(rideId);
    await assert.rejects(
      prisma.refund.update({ where: { id: refund.id }, data: { refundAmount: 1 } }),
    );
    await assert.rejects(prisma.refund.delete({ where: { id: refund.id } }));
    await assert.rejects(prisma.refundHistory.deleteMany({ where: { refundId: refund.id } }));
    await assert.rejects(
      RefundService.create({
        rideId: crypto.randomUUID(),
        amount: null,
        reason: 'OTHER',
        requestReference: crypto.randomUUID(),
        actor: SYSTEM_ACTOR,
        approvalRequired: () => false,
      }),
      errorCode('CANCELLATION_RIDE_NOT_FOUND'),
    );
  });

  // -------------------------------------------------------------- §28.7 earnings and revenue
  await test('compensation is delivered once, and waits for a person when nothing covers it', async () => {
    const allocation = { driver: '50', operator: '50', platform: '0' };
    const covered = await makeFleet('p21-covered');
    await seedPolicy(covered.operatorId);
    const uncovered = await makeFleet('p21-uncovered', null);
    await withPolicy(superAdmin, fixedFee('8.00', { allocation }), async () => {
      const paid = await cancelled({ status: 'DRIVER_ARRIVED', fleet: covered });
      await settle(paid.rideId);
      const { adjustments } = await cancellationOf(paid.rideId);
      assert.deepEqual(
        adjustments.map((row) => row.status),
        ['DELIVERED', 'DELIVERED'],
      );
      await Promise.all(adjustments.map(({ id }) => AdjustmentInstructionService.deliver(id)));
      const earning = await prisma.driverEarning.findUniqueOrThrow({
        where: { rideId: paid.rideId },
      });
      assert.equal(earning.netEarningAmount.toFixed(2), '4.00');
      assert.equal(await EarningService.makeAvailable(earning.id), true);
      const revenue = { operatorId: covered.operatorId };
      assert.equal(await prisma.operatorSettlementAdjustment.count({ where: revenue }), 1);

      const review = await cancelled({ status: 'DRIVER_ARRIVED', fleet: uncovered });
      await settle(review.rideId);
      const open = (await cancellationOf(review.rideId)).adjustments;
      assert.deepEqual(
        open.map((row) => row.status),
        ['REQUIRES_REVIEW', 'REQUIRES_REVIEW'],
      );

      await withRefundFlags({ compensationEnabled: false }, async () => {
        const without = await cancelled({ status: 'DRIVER_ARRIVED', fleet: covered });
        await settle(without.rideId);
        assert.equal((await cancellationOf(without.rideId)).adjustments.length, 0);
      });
    });
  });

  await test('a refund after the trip leaves earnings and revenue to their own modules', async () => {
    const fleet = await makeFleet('p21-completed');
    await seedPolicy(fleet.operatorId);
    const booking = await completed({ fleet });
    await addFare(booking.rideId, {
      driverId: booking.driver!.driverId,
      operatorId: fleet.operatorId,
      fare: 30,
    });
    const earning = await EarningService.generateForRide(booking.rideId);
    await OperatorRevenueService.generateForRide(booking.rideId);
    expectStatus(await initiate(booking.rideId, { amount: '10.00' }), 202);
    expectStatus(await decideRefund((await only(booking.rideId)).id, checker), 200);
    assert.equal(
      await prisma.cancellationAdjustmentInstruction.count({ where: { rideId: booking.rideId } }),
      0,
    );
    const unchanged = await prisma.driverEarning.findUniqueOrThrow({ where: { id: earning!.id } });
    assert.equal(unchanged.netEarningAmount.toFixed(2), earning!.netEarningAmount.toFixed(2));
  });

  // -------------------------------------------------------------------------- §22 disputes
  await test('a dispute is decided once, by the module that owns the money', async () => {
    const booking = await completed();
    expectStatus(await initiate(booking.rideId, { amount: '5.00' }), 202);
    const refund = await only(booking.rideId);
    expectStatus(await decideRefund(refund.id, checker), 200);
    const stranger = await makeRider('p21-nosy');
    const dispute = (token: string, disputeReason = 'REFUND_AMOUNT') =>
      call('POST', `/refunds/${refund.id}/disputes`, token, {
        disputeReason,
        description: 'The driver took a much longer way.',
        evidence: { references: ['receipt-1'] },
      });
    expectStatus(await dispute(stranger.token), 404, 'REFUND_NOT_FOUND');
    expectStatus(
      await dispute(booking.rider.token, 'REVENUE_ADJUSTMENT'),
      422,
      'REFUND_DISPUTE_TYPE_INVALID',
    );
    const opened = await dispute(booking.rider.token);
    expectStatus(opened, 201);
    const { id } = opened.body.data.dispute;
    const resolve = (body: object, token = maker.token) =>
      call('POST', `/admin/refund-disputes/${id}/resolve`, token, { reason: REASON, ...body });
    const more = { decision: 'ADDITIONAL_REFUND', amount: '7.00' };
    expectStatus(await resolve(more, powerless.token), 403);
    expectStatus(
      await resolve({ decision: 'ADDITIONAL_REFUND' }),
      422,
      'REFUND_DISPUTE_DECISION_INVALID',
    );
    expectStatus(await resolve({ ...more, amount: '99.00' }), 422, 'REFUND_EXCEEDS_REFUNDABLE');
    const both = await Promise.all([resolve(more), resolve(more)]);
    assert.deepEqual(both.map((result) => result.status).sort(), [200, 409]);
    const extra = (await refundsOf(booking.rideId)).filter((r) => r.refundStatus === 'PENDING');
    assert.deepEqual(
      extra.map((entry) => [entry.refundReason, entry.refundAmount.toFixed(2)]),
      [['DISPUTE_RESOLUTION', '7.00']],
    );
    expectStatus(await decideRefund(extra[0].id, checker), 200);
    assert.equal((await reload(extra[0].id)).refundStatus, 'SUCCEEDED');
    const shown = await call('GET', `/refunds/${refund.id}`, booking.rider.token);
    assert.equal(shown.body.data.refund.disputes[0].reviewDecision, 'ADDITIONAL_REFUND');
    assert.ok(!shown.text.includes(REASON), 'the review reason is internal');
    const list = await call('GET', '/admin/refund-disputes?status=RESOLVED', checker.token);
    assert.ok(list.body.data.disputes.some((entry: { id: string }) => entry.id === id));
  });

  const escalate = async (): Promise<number> => {
    const later = new Date(Date.now() + 5 * DAY);
    let escalated = 0;
    assert.equal(await DisputeService.escalateOverdue(later), 0, 'off without a deadline');
    await withRefundFlags({ disputeDeadlineDays: 3 }, async () => {
      escalated = await DisputeService.escalateOverdue(later);
      assert.equal(await DisputeService.escalateOverdue(later), 0, 'told once');
    });
    return escalated;
  };

  await test('the other dispute decisions reverse a fee, reject a refund or ask Parts 19 and 20', async () => {
    const fleet = await makeFleet('p21-disputes');
    await seedPolicy(fleet.operatorId);
    const allocation = { driver: '100', operator: '0', platform: '0' };
    await withPolicy(superAdmin, fixedFee('6.00', { allocation }), async () => {
      const booking = await cancelled({ status: 'DRIVER_ARRIVED', fleet });
      await settle(booking.rideId);
      const submit = async (token: string, path: string, disputeReason: string) => {
        const result = await call('POST', path, token, {
          disputeReason,
          description: 'Please look at this again.',
        });
        expectStatus(result, 201);
        return result.body.data.dispute.id as string;
      };
      const resolve = (id: string, body: object, token = maker.token) =>
        call('POST', `/admin/refund-disputes/${id}/resolve`, token, { reason: REASON, ...body });
      const base = `/rides/${booking.rideId}/cancellation/disputes`;
      const fee = await submit(booking.rider.token, base, 'CANCELLATION_FEE');
      expectStatus(await resolve(fee, { decision: 'FEE_REVERSAL' }), 200);
      const recorded = await cancellationOf(booking.rideId);
      assert.equal(recorded.fee!.adjustedAmount.toFixed(2), '0.00');
      const reversal = (await refundsOf(booking.rideId)).find((r) => r.refundStatus === 'PENDING')!;
      assert.equal(reversal.refundReason, 'CANCELLATION_FEE_REVERSAL');
      const paid = await prisma.driverEarning.findUniqueOrThrow({
        where: { rideId: booking.rideId },
      });
      assert.equal(paid.netEarningAmount.toFixed(2), '6.00', 'nothing is taken from the driver');

      const refundDispute = await submit(
        booking.rider.token,
        `/refunds/${reversal.id}/disputes`,
        'REFUND_NOT_RECEIVED',
      );
      const rejection = { decision: 'REFUND_REJECTION' };
      expectStatus(await resolve(refundDispute, rejection), 403);
      expectStatus(await resolve(refundDispute, rejection, checker.token), 200);
      assert.equal((await reload(reversal.id)).approvalStatus, 'REJECTED');

      const byDriver = await submit(booking.driver!.token, `/driver${base}`, 'EARNING_ADJUSTMENT');
      const credit = { decision: 'DRIVER_EARNING_ADJUSTMENT', amount: '2.00' };
      expectStatus(await resolve(byDriver, credit), 200);
      const [adjustment] = await prisma.driverEarningAdjustment.findMany({
        where: { earning: { rideId: booking.rideId } },
      });
      assert.equal(adjustment.amount.toFixed(2), '2.00');

      const byOperator = await submit(
        fleet.token,
        `/operator/cancellations/rides/${booking.rideId}/disputes`,
        'REVENUE_ADJUSTMENT',
      );
      const share = { decision: 'OPERATOR_REVENUE_ADJUSTMENT', amount: '1.50' };
      expectStatus(await resolve(byOperator, share), 200);

      const again = await submit(booking.rider.token, base, 'DUPLICATE_CHARGE_OR_REFUND');
      assert.ok((await escalate()) >= 1);
      expectStatus(await resolve(again, { decision: 'NO_CHANGE' }), 200);
    });
  });

  // ------------------------------------------------------------------------ §28.9 access
  await test('refund information is private to its customer and to permitted administrators', async () => {
    const booking = await completed();
    expectStatus(await request(booking, { description: 'Please help' }), 201);
    const { id } = await only(booking.rideId);
    const stranger = await makeRider('p21-other');
    expectStatus(await call('GET', `/refunds/${id}`, stranger.token), 404, 'REFUND_NOT_FOUND');
    expectStatus(await request({ ...booking, rider: stranger }), 404);
    assert.equal((await call('GET', '/refunds', stranger.token)).body.data.refunds.length, 0);
    const own = await call('GET', '/refunds?status=PENDING', booking.rider.token);
    assert.deepEqual(
      own.body.data.refunds.map((refund: Refund) => refund.id),
      [id],
    );
    for (const field of ['eligibilitySnapshot', 'initiatedBy', 'failureReason', 'attempts']) {
      assert.ok(!own.text.includes(field), field);
    }
    const driver = await makeDriver('p21-curious');
    expectStatus(await call('GET', `/refunds/${id}`, driver.token), 403);
    for (const path of ['/admin/refunds', `/admin/refunds/${id}`, '/admin/refund-disputes']) {
      expectStatus(await call('GET', path, powerless.token), 403);
      expectStatus(await call('GET', path, checker.token), 200);
    }
    const detail = await call('GET', `/admin/refunds/${id}`, checker.token);
    assert.ok(detail.body.data.refund.approval.payloadHash);
    expectStatus(
      await call('GET', `/admin/refunds/${crypto.randomUUID()}`, checker.token),
      404,
      'REFUND_NOT_FOUND',
    );
  });
});
