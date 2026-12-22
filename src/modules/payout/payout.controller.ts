import type { Request } from 'express';
import {
  financeAdmin,
  idempotencyKeyOf,
  operatorIdOf,
  requireDriverId,
  respond,
} from '../earning/earning.controller';
import type { FinanceScope } from '../earning/earning.query.service';
import { PayoutAdminService } from './payout.approval';
import { PayoutDestinationService } from './payout.destination.service';
import { PayoutErrors } from './payout.errors';
import { PayoutProcessingService } from './payout.processing.service';
import { PayoutQueryService, presentPayout } from './payout.query.service';
import { PayoutService } from './payout.service';
import type {
  DestinationBody,
  DestinationListQuery,
  PayoutListQuery,
  PayoutOverrideBody,
  PayoutReasonBody,
  PayoutRequestBody,
  PayoutReviewBody,
} from './payout.validation';

const id = (req: Request): string => String(req.params.payoutId ?? req.params.destinationId);
const reason = (req: Request): string => (req.body as PayoutReasonBody).reason;

const listFor = (scope: (req: Request) => Promise<FinanceScope> | FinanceScope) =>
  respond(async (req) => {
    const { payouts, meta } = await PayoutQueryService.list(
      await scope(req),
      req.query as unknown as PayoutListQuery,
    );
    return { message: 'Payouts retrieved successfully', data: { payouts }, meta };
  });

const detailFor = (scope: (req: Request) => Promise<FinanceScope> | FinanceScope) =>
  respond(async (req) => ({
    message: 'Payout retrieved successfully',
    data: { payout: await PayoutQueryService.detail(await scope(req), id(req)) },
  }));

const driverScope = async (req: Request): Promise<FinanceScope> => ({
  driverId: await requireDriverId(req),
});
const operatorScope = (req: Request): FinanceScope => ({ operatorId: operatorIdOf(req) });

export const DriverPayoutController = {
  list: listFor(driverScope),
  detail: detailFor(driverScope),
  request: respond(async (req) => {
    const key = idempotencyKeyOf(req);
    if (!key) throw PayoutErrors.idempotencyKeyRequired();
    const { payout, replayed } = await PayoutService.request(
      await requireDriverId(req),
      req.user!.id,
      req.body as PayoutRequestBody,
      key,
    );
    return {
      statusCode: replayed ? 200 : 201,
      message: replayed ? 'Payout request already received' : 'Payout requested successfully',
      data: { payout: presentPayout(payout) },
    };
  }),
  cancel: respond(async (req) => ({
    message: 'Payout cancelled successfully',
    data: {
      payout: presentPayout(
        await PayoutService.cancel(await requireDriverId(req), req.user!.id, id(req)),
      ),
    },
  })),
};

export const DriverPayoutDestinationController = {
  list: respond(async (req) => ({
    message: 'Payout destinations retrieved successfully',
    data: { destinations: await PayoutDestinationService.listOwn(await requireDriverId(req)) },
  })),
  create: respond(async (req) => ({
    statusCode: 201,
    message: 'Payout destination submitted for verification',
    data: {
      destination: await PayoutDestinationService.create(
        await requireDriverId(req),
        req.user!.id,
        req.body as DestinationBody,
      ),
    },
  })),
  setDefault: respond(async (req) => ({
    message: 'Default payout destination updated',
    data: {
      destination: await PayoutDestinationService.setDefault(
        await requireDriverId(req),
        req.user!.id,
        id(req),
      ),
    },
  })),
  remove: respond(async (req) => {
    await PayoutDestinationService.deactivate(await requireDriverId(req), req.user!.id, id(req));
    return { message: 'Payout destination removed', data: null };
  }),
};

export const OperatorPayoutController = {
  list: listFor(operatorScope),
  detail: detailFor(operatorScope),
  review: respond(async (req) => {
    const { decision, reason: text } = req.body as PayoutReviewBody;
    const actor = { userId: req.user!.id, role: req.user!.role };
    const payout = await PayoutService.operatorReview(
      operatorIdOf(req),
      actor,
      id(req),
      decision,
      text,
    );
    return { message: 'Payout reviewed', data: { payout: presentPayout(payout) } };
  }),
};

export const AdminPayoutController = {
  list: listFor(() => ({})),
  detail: respond(async (req) => ({
    message: 'Payout retrieved successfully',
    data: { payout: await PayoutQueryService.adminDetail(id(req)) },
  })),
  approve: respond(async (req) => ({
    statusCode: 202,
    message: 'Payout approval submitted to a second administrator',
    data: {
      approval: await PayoutAdminService.requestApproval(financeAdmin(req), id(req), reason(req)),
    },
  })),
  reject: respond(async (req) => ({
    message: 'Payout rejected',
    data: {
      payout: presentPayout(
        await PayoutAdminService.reject(financeAdmin(req), id(req), reason(req)),
      ),
    },
  })),
  retry: respond(async (req) => ({
    message: 'Payout retry handled',
    data: {
      payout: presentPayout(
        await PayoutAdminService.retry(financeAdmin(req), id(req), reason(req)),
      ),
    },
  })),
  override: respond(async (req) => ({
    statusCode: 202,
    message: 'Payout override submitted for approval',
    data: {
      approval: await PayoutAdminService.requestOverride(
        financeAdmin(req),
        id(req),
        req.body as PayoutOverrideBody,
      ),
    },
  })),
};

const decideDestination = (status: 'VERIFIED' | 'REJECTED' | 'SUSPENDED') =>
  respond(async (req) => ({
    message: `Payout destination ${status.toLowerCase()}`,
    data: {
      destination: await PayoutDestinationService.decide(
        financeAdmin(req),
        id(req),
        status,
        reason(req),
      ),
    },
  }));

export const AdminPayoutDestinationController = {
  list: respond(async (req) => {
    const { destinations, meta } = await PayoutDestinationService.list(
      req.query as unknown as DestinationListQuery,
    );
    return { message: 'Payout destinations retrieved successfully', data: { destinations }, meta };
  }),
  detail: respond(async (req) => ({
    message: 'Payout destination retrieved successfully',
    data: { destination: await PayoutDestinationService.detail(id(req)) },
  })),
  verify: decideDestination('VERIFIED'),
  reject: decideDestination('REJECTED'),
  suspend: decideDestination('SUSPENDED'),
};

export const receivePayoutWebhook = respond(async (req) => ({
  message: 'Webhook received',
  data: await PayoutProcessingService.handleWebhook(
    String(req.params.provider),
    req.rawBody ?? Buffer.alloc(0),
    req.headers,
  ),
}));
