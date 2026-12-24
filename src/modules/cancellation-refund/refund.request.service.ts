import { Prisma, type Refund } from '@prisma/client';
import prisma from '../../config/db';
import type { SubmittedApproval } from '../approvals/approval.types';
import type { FinanceAdmin } from '../earning/earning.approval';
import { CANCELLATION_CURRENCY } from './cancellation-refund.constant';
import { CancellationRefundErrors } from './cancellation-refund.errors';
import { announceRefund } from './cancellation-refund.notification';
import { lockRideRefunds, requestReferenceOf } from './cancellation-refund.state';
import type { AdminRefundBody, RefundRequestBody } from './cancellation-refund.validation';
import { RefundEligibilityService } from './eligibility.service';
import { RefundApprovalService } from './refund.approval';
import { RefundService } from './refund.service';

/** §9 and §21: the two ways a person asks for a refund. The key makes a repeat return the first one. */

const amountOf = (body: { amount?: string; currency?: string }): Prisma.Decimal | null => {
  if (body.currency && body.currency !== CANCELLATION_CURRENCY) {
    throw CancellationRefundErrors.refundMethodUnsupported();
  }
  return body.amount ? new Prisma.Decimal(body.amount) : null;
};

const reload = (refunds: Refund[]): Promise<Refund[]> =>
  prisma.refund.findMany({
    where: { id: { in: refunds.map((refund) => refund.id) } },
    orderBy: { createdAt: 'asc' },
  });

const byCustomer = async (
  customer: { userId: string; customerId: string },
  rideId: string,
  body: RefundRequestBody,
  key: string,
): Promise<{ refunds: Refund[]; replayed: boolean }> => {
  const ride = await prisma.ride.findFirst({
    where: { id: rideId, customerId: customer.customerId, isDeleted: false },
    select: { id: true },
  });
  if (!ride) throw CancellationRefundErrors.rideNotFound();
  const requestReference = requestReferenceOf('customer', customer.userId, key);
  const { refunds, replayed } = await prisma.$transaction(async (tx) => {
    // Before the checks, so two requests at once cannot both find none open.
    await lockRideRefunds(tx, rideId);
    const earlier = await tx.refund.count({ where: { requestReference } });
    const open = await tx.refund.count({
      where: { rideId, approvalStatus: 'AWAITING_APPROVAL', refundStatus: 'PENDING' },
    });
    if (earlier === 0 && open > 0) throw CancellationRefundErrors.refundRequestOpen();
    return {
      replayed: earlier > 0,
      refunds: await RefundService.createInTx(tx, {
        rideId,
        amount: amountOf(body),
        reason: body.reason,
        description: body.description ?? null,
        requestReference,
        actor: { userId: customer.userId, role: 'CUSTOMER' },
        approvalRequired: RefundEligibilityService.needsApproval,
        asCustomer: true,
        method: body.refundMethod,
      }),
    };
  });
  if (replayed) return { refunds: await reload(refunds), replayed };
  if (refunds[0].approvalStatus === 'AWAITING_APPROVAL') {
    await RefundApprovalService.submitForCustomer(requestReference);
    refunds.forEach((refund) => announceRefund(refund.id));
  } else {
    for (const refund of refunds) await RefundService.execute(refund.id);
  }
  return { refunds: await reload(refunds), replayed };
};

const byAdmin = async (
  actor: FinanceAdmin,
  rideId: string,
  body: AdminRefundBody,
  key: string,
): Promise<{ refunds: Refund[]; approval: SubmittedApproval | null }> => {
  const result = await prisma.$transaction((tx) =>
    RefundApprovalService.requestByAdmin(
      tx,
      actor,
      {
        rideId,
        amount: amountOf(body),
        reason: body.refundReason,
        description: body.description ?? null,
        requestReference: requestReferenceOf('admin', actor.userId, key),
        method: body.refundMethod,
      },
      body.reason,
    ),
  );
  if (result.approval) result.refunds.forEach((refund) => announceRefund(refund.id));
  return { refunds: await reload(result.refunds), approval: result.approval };
};

export const RefundRequestService = { byCustomer, byAdmin };
