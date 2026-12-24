import type { Request } from 'express';
import type { Refund } from '@prisma/client';
import prisma from '../../config/db';
import { approvalContext, decisions } from '../approvals/approval.http';
import {
  financeAdmin,
  idempotencyKeyOf,
  operatorIdOf,
  requireDriverId,
  respond,
} from '../earning/earning.controller';
import { CancellationRefundErrors } from './cancellation-refund.errors';
import { announceRefund } from './cancellation-refund.notification';
import { CancellationRefundQueryService as Queries } from './cancellation-refund.query.service';
import type {
  AdminRefundBody,
  AdminRefundListQuery,
  CancellationListQuery,
  CancellationReviewBody,
  CancellationSummaryQuery,
  CustomerNoShowBody,
  DisputeBody,
  DisputeListQuery,
  DisputeResolveBody,
  DriverNoShowBody,
  FeeAdjustmentBody,
  NoShowListQuery,
  NoShowReviewBody,
  OperatorCancellationQuery,
  PolicyBody,
  PolicyListQuery,
  ReasonCorrectionBody,
  RefundListQuery,
  RefundRequestBody,
} from './cancellation-refund.validation';
import { CancellationService } from './cancellation.service';
import { DisputeService, type Disputant } from './dispute.service';
import { NoShowService } from './no-show.service';
import { CancellationPolicyService } from './policy.service';
import { RefundApprovalService } from './refund.approval';
import { RefundRequestService } from './refund.request.service';

const query = <T>(req: Request): T => req.query as unknown as T;
const body = <T>(req: Request): T => req.body as T;
const id = (req: Request, name: string): string => String(req.params[name]);
const userIdOf = (req: Request): string => req.user!.id;

const requireKey = (req: Request): string => {
  const key = idempotencyKeyOf(req);
  if (!key) throw CancellationRefundErrors.idempotencyKeyRequired();
  return key;
};

const customerOf = async (req: Request): Promise<{ userId: string; customerId: string }> => {
  const userId = userIdOf(req);
  const customer = await prisma.customerProfile.findUnique({
    where: { userId },
    select: { id: true },
  });
  if (!customer) throw CancellationRefundErrors.rideNotFound();
  return { userId, customerId: customer.id };
};

/** A dispute about the cancellation of a Ride, after the caller's link to the Ride was checked. */
const disputeRide = (
  as: Disputant,
  assertAccess: (req: Request, rideId: string) => Promise<void>,
) =>
  respond(async (req) => {
    const rideId = id(req, 'rideId');
    await assertAccess(req, rideId);
    const dispute = await DisputeService.submit(
      { userId: userIdOf(req), role: req.user!.role, as },
      { rideId },
      body<DisputeBody>(req),
    );
    return {
      statusCode: 201,
      message: 'Dispute submitted successfully',
      data: { dispute: Queries.disputeView(dispute) },
    };
  });

export const CustomerCancellationController = {
  cancellation: respond(async (req) => ({
    message: 'Cancellation information retrieved successfully',
    data: await Queries.forCustomer(userIdOf(req), id(req, 'rideId')),
  })),

  reportDriverNoShow: respond(async (req) => {
    const { noShow, replayed } = await NoShowService.reportDriver(
      userIdOf(req),
      id(req, 'rideId'),
      body<DriverNoShowBody>(req),
    );
    return {
      statusCode: replayed ? 200 : 201,
      message: replayed ? 'This no-show was already recorded' : 'No-show recorded successfully',
      data: { noShow: Queries.noShowView(noShow) },
    };
  }),

  dispute: disputeRide('CUSTOMER', (req, rideId) =>
    Queries.assertCustomerRide(userIdOf(req), rideId),
  ),

  requestRefund: respond(async (req) => {
    const key = requireKey(req);
    const { refunds, replayed } = await RefundRequestService.byCustomer(
      await customerOf(req),
      id(req, 'rideId'),
      body<RefundRequestBody>(req),
      key,
    );
    return {
      statusCode: replayed ? 200 : 201,
      message: replayed ? 'This refund was already requested' : 'Refund requested successfully',
      data: { refunds: refunds.map(Queries.customerRefundView) },
    };
  }),

  refunds: respond(async (req) => {
    const { customerId } = await customerOf(req);
    const { items, meta } = await Queries.refundsOfCustomer(
      customerId,
      query<RefundListQuery>(req),
    );
    return { message: 'Refunds retrieved successfully', data: { refunds: items }, meta };
  }),

  refund: respond(async (req) => ({
    message: 'Refund retrieved successfully',
    data: { refund: await Queries.refundOfCustomer(await customerOf(req), id(req, 'refundId')) },
  })),

  disputeRefund: respond(async (req) => {
    const refundId = id(req, 'refundId');
    const refund = (await Queries.refundOfCustomer(await customerOf(req), refundId)) as Refund;
    const dispute = await DisputeService.submit(
      { userId: userIdOf(req), role: req.user!.role, as: 'CUSTOMER' },
      { rideId: refund.rideId, refundId },
      body<DisputeBody>(req),
    );
    return {
      statusCode: 201,
      message: 'Dispute submitted successfully',
      data: { dispute: Queries.disputeView(dispute) },
    };
  }),
};

export const DriverCancellationController = {
  cancellation: respond(async (req) => ({
    message: 'Cancellation information retrieved successfully',
    data: {
      cancellation: await Queries.forDriver(
        userIdOf(req),
        await requireDriverId(req),
        id(req, 'rideId'),
      ),
    },
  })),

  reportCustomerNoShow: respond(async (req) => {
    const { noShow, replayed } = await NoShowService.reportCustomer(
      userIdOf(req),
      id(req, 'rideId'),
      body<CustomerNoShowBody>(req),
    );
    return {
      statusCode: replayed ? 200 : 201,
      message: replayed ? 'This no-show was already recorded' : 'No-show recorded successfully',
      data: { noShow: Queries.noShowView(noShow) },
    };
  }),

  dispute: disputeRide('DRIVER', async (req, rideId) =>
    Queries.assertDriverRide(await requireDriverId(req), rideId),
  ),
};

/** Shared by the Operator owner and the Fleet Manager; the scope comes from the session. */
export const OperatorCancellationController = {
  list: respond(async (req) => {
    const { items, meta } = await Queries.forOperator(
      operatorIdOf(req),
      query<OperatorCancellationQuery>(req),
    );
    return {
      message: 'Cancellations retrieved successfully',
      data: { cancellations: items },
      meta,
    };
  }),
  summary: respond(async (req) => ({
    message: 'Cancellation summary retrieved successfully',
    data: {
      summary: await Queries.summaryForOperator(
        operatorIdOf(req),
        query<CancellationSummaryQuery>(req),
      ),
    },
  })),
  dispute: disputeRide('OPERATOR', (req, rideId) =>
    Queries.assertOperatorRide(operatorIdOf(req), rideId),
  ),
};

export const AdminCancellationController = {
  policies: respond(async (req) => {
    const { policies, meta } = await CancellationPolicyService.list(query<PolicyListQuery>(req));
    return { message: 'Cancellation policies retrieved successfully', data: { policies }, meta };
  }),
  policy: respond(async (req) => ({
    message: 'Cancellation policy retrieved successfully',
    data: { policy: await CancellationPolicyService.get(id(req, 'policyId')) },
  })),
  createPolicy: respond(async (req) => ({
    statusCode: 201,
    message: 'Cancellation policy created. It applies once it is activated',
    data: {
      policy: await CancellationPolicyService.create(financeAdmin(req), body<PolicyBody>(req)),
    },
  })),
  activatePolicy: respond(async (req) => ({
    message: 'Cancellation policy activated successfully',
    data: {
      policy: await CancellationPolicyService.activate(
        financeAdmin(req),
        id(req, 'policyId'),
        body<{ reason: string }>(req).reason,
      ),
    },
  })),
  deactivatePolicy: respond(async (req) => ({
    message: 'Cancellation policy deactivated successfully',
    data: {
      policy: await CancellationPolicyService.deactivate(
        financeAdmin(req),
        id(req, 'policyId'),
        body<{ reason: string }>(req).reason,
      ),
    },
  })),

  cancellations: respond(async (req) => {
    const { items, meta } = await Queries.cancellations(query<CancellationListQuery>(req));
    return {
      message: 'Cancellations retrieved successfully',
      data: { cancellations: items },
      meta,
    };
  }),
  cancellation: respond(async (req) => ({
    message: 'Cancellation retrieved successfully',
    data: { cancellation: await Queries.cancellation(id(req, 'cancellationId')) },
  })),
  review: respond(async (req) => {
    const cancellation = await CancellationService.review(
      financeAdmin(req),
      id(req, 'cancellationId'),
      body<CancellationReviewBody>(req),
    );
    return { message: 'Cancellation reviewed successfully', data: { cancellation } };
  }),
  correctReason: respond(async (req) => ({
    message: 'Cancellation reason corrected successfully',
    data: {
      cancellation: await CancellationService.correctReason(
        financeAdmin(req),
        id(req, 'cancellationId'),
        body<ReasonCorrectionBody>(req),
      ),
    },
  })),
  adjustFee: respond(async (req) => ({
    message: 'Cancellation fee adjusted successfully',
    data: await CancellationService.adjustFee(
      financeAdmin(req),
      id(req, 'cancellationId'),
      body<FeeAdjustmentBody>(req),
    ),
  })),

  noShows: respond(async (req) => {
    const { items, meta } = await Queries.noShows(query<NoShowListQuery>(req));
    return { message: 'No-shows retrieved successfully', data: { noShows: items }, meta };
  }),
  reviewNoShow: respond(async (req) => ({
    message: 'No-show reviewed successfully',
    data: await NoShowService.review(
      financeAdmin(req),
      id(req, 'noShowId'),
      body<NoShowReviewBody>(req),
    ),
  })),

  disputes: respond(async (req) => {
    const { items, meta } = await Queries.disputes(query<DisputeListQuery>(req));
    return { message: 'Disputes retrieved successfully', data: { disputes: items }, meta };
  }),
  resolveDispute: respond(async (req) => ({
    message: 'Dispute resolved successfully',
    data: {
      dispute: await DisputeService.resolve(
        financeAdmin(req),
        id(req, 'disputeId'),
        body<DisputeResolveBody>(req),
        approvalContext(req),
      ),
    },
  })),
};

export const AdminRefundController = {
  list: respond(async (req) => {
    const { items, meta } = await Queries.refunds(query<AdminRefundListQuery>(req));
    return { message: 'Refunds retrieved successfully', data: { refunds: items }, meta };
  }),
  detail: respond(async (req) => ({
    message: 'Refund retrieved successfully',
    data: { refund: await Queries.refund(id(req, 'refundId')) },
  })),
  /** Starts a refund. A second administrator approves it (ADR-006). */
  create: respond(async (req) => {
    const key = requireKey(req);
    const { refunds, approval } = await RefundRequestService.byAdmin(
      financeAdmin(req),
      id(req, 'rideId'),
      body<AdminRefundBody>(req),
      key,
    );
    return {
      statusCode: approval ? 202 : 200,
      message: approval
        ? 'The refund is awaiting a second approval'
        : 'This refund was already requested',
      data: { refunds, approval },
    };
  }),
  approve: respond(async (req) => {
    const refundId = id(req, 'refundId');
    const approvalId = await RefundApprovalService.approvalOf(refundId);
    if (!approvalId) throw CancellationRefundErrors.refundNotAwaitingApproval();
    const approval = await decisions.approve(req, approvalId);
    return {
      message: 'Refund approved successfully',
      data: { refund: await Queries.refund(refundId), approval },
    };
  }),
  reject: respond(async (req) => {
    const refundId = id(req, 'refundId');
    const approvalId = await RefundApprovalService.approvalOf(refundId);
    const { note } = body<{ note: string }>(req);
    if (approvalId) await decisions.reject(req, approvalId);
    else await RefundApprovalService.rejectDirectly(financeAdmin(req), refundId, note);
    announceRefund(refundId);
    return {
      message: 'Refund rejected successfully',
      data: { refund: await Queries.refund(refundId) },
    };
  }),
};
