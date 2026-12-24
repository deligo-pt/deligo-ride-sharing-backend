import type { NextFunction, Request, Response } from 'express';
import { AppError } from '../../utils/errors';
import type { FinanceActor } from '../earning/earning.state';
import {
  financeAdmin,
  idempotencyKeyOf,
  operatorIdOf,
  respond,
} from '../earning/earning.controller';
import { EarningQueryService } from '../earning/earning.query.service';
import type { EarningListQuery } from '../earning/earning.validation';
import { OperatorAgreementService } from './agreement.service';
import { presentConfiguration } from './configuration.service';
import {
  OperatorDestinationService,
  presentDestination,
  type DestinationDecision,
} from './destination.service';
import { OperatorFinanceAdminService } from './operator-finance.approval';
import { OperatorFinanceErrors } from './operator-finance.errors';
import { notifyDeniedFinancialAction } from './operator-finance.notification';
import {
  OperatorFinanceQueryService,
  presentSettlement,
  type OperatorScope,
} from './operator-finance.query.service';
import type {
  AdjustmentBody,
  AdjustmentQuery,
  AgreementBody,
  AgreementCreateBody,
  AgreementListQuery,
  ConfigurationBody,
  DestinationBody,
  DestinationPatchBody,
  HoldBody,
  OperatorListQuery,
  ReasonBody,
  ReportQuery,
  RevenueQuery,
  SettlementBody,
  SettlementQuery,
} from './operator-finance.validation';
import { OperatorSettlementProcessingService } from './settlement.processing.service';
import { OperatorSettlementService } from './settlement.service';

const query = <T>(req: Request): T => req.query as unknown as T;
const id = (req: Request, name: string): string => String(req.params[name]);
const reason = (req: Request): string => (req.body as ReasonBody).reason;

const ownScope = (req: Request): OperatorScope => ({ operatorId: operatorIdOf(req) });
const adminScope = (req: Request): OperatorScope => {
  const { operatorId } = query<OperatorScope>(req);
  return operatorId ? { operatorId } : {};
};
const operatorActor = (req: Request): FinanceActor => ({
  userId: req.user!.id,
  role: 'TVDE_OPERATOR',
});

const requireKey = (req: Request): string => {
  const key = idempotencyKeyOf(req);
  if (!key) throw OperatorFinanceErrors.idempotencyKeyRequired();
  return key;
};

const revenueList = (scope: (req: Request) => OperatorScope) =>
  respond(async (req) => {
    const { revenue, meta } = await OperatorFinanceQueryService.listRevenue(
      scope(req),
      query<RevenueQuery>(req),
    );
    return { message: 'Operator revenue retrieved successfully', data: { revenue }, meta };
  });

const settlementList = (scope: (req: Request) => OperatorScope) =>
  respond(async (req) => {
    const { settlements, meta } = await OperatorFinanceQueryService.listSettlements(
      scope(req),
      query<SettlementQuery>(req),
    );
    return { message: 'Settlements retrieved successfully', data: { settlements }, meta };
  });

const summary = respond(async (req) => ({
  message: 'Financial summary retrieved successfully',
  data: { summary: await OperatorFinanceQueryService.summary(operatorIdOf(req)) },
}));

/** An owner sees everything; a Fleet Manager sees settlements only with that permission. */
const report = respond(async (req) => {
  const { permissions } = req.auth!.operatorScope!;
  const withSettlements = !permissions || permissions.has('OPERATOR_SETTLEMENT_VIEW');
  const result = await OperatorFinanceQueryService.report(
    operatorIdOf(req),
    query<ReportQuery>(req),
    withSettlements,
  );
  return {
    message: 'Financial report retrieved successfully',
    data: { report: result.report },
    meta: result.meta,
  };
});

export const OperatorFinanceController = {
  summary,
  report,
  revenue: revenueList(ownScope),
  revenueDetail: respond(async (req) => ({
    message: 'Operator revenue retrieved successfully',
    data: {
      revenue: await OperatorFinanceQueryService.revenueDetail(ownScope(req), id(req, 'revenueId')),
    },
  })),
  settlements: settlementList(ownScope),
  settlementDetail: respond(async (req) => ({
    message: 'Settlement retrieved successfully',
    data: {
      settlement: await OperatorFinanceQueryService.settlementDetail(
        ownScope(req),
        id(req, 'settlementId'),
      ),
    },
  })),
  adjustments: respond(async (req) => {
    const { adjustments, meta } = await OperatorFinanceQueryService.listAdjustments(
      operatorIdOf(req),
      query<AdjustmentQuery>(req),
    );
    return { message: 'Adjustments retrieved successfully', data: { adjustments }, meta };
  }),
  destinations: respond(async (req) => ({
    message: 'Settlement destinations retrieved successfully',
    data: { destinations: await OperatorDestinationService.list(operatorIdOf(req)) },
  })),
  createDestination: respond(async (req) => ({
    statusCode: 201,
    message: 'Settlement destination added and waiting for verification',
    data: {
      destination: presentDestination(
        await OperatorDestinationService.create(
          operatorIdOf(req),
          operatorActor(req),
          req.body as DestinationBody,
        ),
      ),
    },
  })),
  updateDestination: respond(async (req) => ({
    message: 'Settlement destination updated successfully',
    data: {
      destination: presentDestination(
        await OperatorDestinationService.patch(
          operatorIdOf(req),
          operatorActor(req),
          id(req, 'destinationId'),
          req.body as DestinationPatchBody,
        ),
      ),
    },
  })),
  requestSettlement: respond(async (req) => {
    const { settlement, replayed } = await OperatorSettlementService.requestByOperator(
      operatorIdOf(req),
      req.user!.id,
      (req.body as SettlementBody).amount,
      requireKey(req),
    );
    return {
      statusCode: replayed ? 200 : 201,
      message: replayed ? 'Settlement request already received' : 'Settlement requested',
      data: { settlement: presentSettlement(settlement) },
    };
  }),
  cancelSettlement: respond(async (req) => ({
    message: 'Settlement cancelled successfully',
    data: {
      settlement: presentSettlement(
        await OperatorSettlementService.cancelByOperator(
          operatorIdOf(req),
          req.user!.id,
          id(req, 'settlementId'),
        ),
      ),
    },
  })),
};

export const FleetFinanceController = {
  summary,
  report,
  revenue: OperatorFinanceController.revenue,
  settlements: OperatorFinanceController.settlements,
  driverEarnings: respond(async (req) => {
    const { earnings, meta } = await EarningQueryService.list(
      ownScope(req),
      query<EarningListQuery>(req),
    );
    return { message: 'Driver earnings retrieved successfully', data: { earnings }, meta };
  }),
};

const admin = OperatorFinanceAdminService;

const decideDestination = (to: DestinationDecision) =>
  respond(async (req) => ({
    message: `Settlement destination is now ${to}`,
    data: {
      destination: presentDestination(
        await admin.decideDestination(financeAdmin(req), id(req, 'destinationId'), to, reason(req)),
      ),
    },
  }));

const changeAgreement = (action: 'suspend' | 'resume' | 'terminate') =>
  respond(async (req) => ({
    message: 'Commercial agreement updated successfully',
    data: {
      agreement: await admin.changeAgreement(
        financeAdmin(req),
        id(req, 'agreementId'),
        action,
        reason(req),
      ),
    },
  }));

export const AdminOperatorFinanceController = {
  operators: respond(async (req) => {
    const { operators, meta } = await OperatorFinanceQueryService.operators(
      query<OperatorListQuery>(req),
    );
    return { message: 'Operator finances retrieved successfully', data: { operators }, meta };
  }),
  operator: respond(async (req) => ({
    message: 'Operator finances retrieved successfully',
    data: { finance: await OperatorFinanceQueryService.operatorOverview(id(req, 'operatorId')) },
  })),
  revenue: revenueList(adminScope),
  revenueDetail: respond(async (req) => ({
    message: 'Operator revenue retrieved successfully',
    data: {
      revenue: await OperatorFinanceQueryService.adminRevenueDetail(id(req, 'revenueId')),
    },
  })),
  settlements: settlementList(adminScope),
  settlementDetail: respond(async (req) => ({
    message: 'Settlement retrieved successfully',
    data: {
      settlement: await OperatorFinanceQueryService.adminSettlementDetail(id(req, 'settlementId')),
    },
  })),
  approveSettlement: respond(async (req) => ({
    statusCode: 202,
    message: 'Settlement submitted for approval',
    data: {
      approval: await admin.requestSettlementApproval(
        financeAdmin(req),
        id(req, 'settlementId'),
        reason(req),
      ),
    },
  })),
  rejectSettlement: respond(async (req) => ({
    message: 'Settlement rejected',
    data: {
      settlement: presentSettlement(
        await admin.rejectSettlement(financeAdmin(req), id(req, 'settlementId'), reason(req)),
      ),
    },
  })),
  retrySettlement: respond(async (req) => ({
    message: 'Settlement retry handled',
    data: {
      settlement: presentSettlement(
        await admin.retrySettlement(financeAdmin(req), id(req, 'settlementId'), reason(req)),
      ),
    },
  })),
  adjust: respond(async (req) => ({
    statusCode: 202,
    message: 'Adjustment submitted for approval',
    data: {
      approval: await admin.requestAdjustment(
        financeAdmin(req),
        id(req, 'operatorId'),
        req.body as AdjustmentBody,
        requireKey(req),
      ),
    },
  })),
  createHold: respond(async (req) => ({
    statusCode: 201,
    message: 'Financial hold created',
    data: {
      hold: await admin.createHold(financeAdmin(req), id(req, 'operatorId'), req.body as HoldBody),
    },
  })),
  releaseHold: respond(async (req) => ({
    statusCode: 202,
    message: 'Hold release submitted for approval',
    data: {
      approval: await admin.requestHoldRelease(
        financeAdmin(req),
        id(req, 'operatorId'),
        id(req, 'holdId'),
        reason(req),
      ),
    },
  })),
  configure: respond(async (req) => ({
    message: 'Settlement configuration saved',
    data: {
      configuration: presentConfiguration(
        await admin.configure(
          financeAdmin(req),
          id(req, 'operatorId'),
          req.body as ConfigurationBody,
        ),
      ),
    },
  })),
  verifyDestination: decideDestination('VERIFIED'),
  rejectDestination: decideDestination('REJECTED'),
  suspendDestination: decideDestination('SUSPENDED'),
};

export const AdminOperatorAgreementController = {
  list: respond(async (req) => {
    const { agreements, meta } = await OperatorAgreementService.list(
      query<AgreementListQuery>(req),
    );
    return { message: 'Agreements retrieved successfully', data: { agreements }, meta };
  }),
  detail: respond(async (req) => ({
    message: 'Agreement retrieved successfully',
    data: { agreement: await OperatorAgreementService.detail(id(req, 'agreementId')) },
  })),
  create: respond(async (req) => {
    const { operatorId, ...dto } = req.body as AgreementCreateBody;
    return {
      statusCode: 201,
      message: 'Agreement created as a draft',
      data: { agreement: await admin.createAgreement(financeAdmin(req), operatorId, dto) },
    };
  }),
  createVersion: respond(async (req) => ({
    statusCode: 201,
    message: 'New agreement version created as a draft',
    data: {
      agreement: await admin.createAgreementVersion(
        financeAdmin(req),
        id(req, 'agreementId'),
        req.body as AgreementBody,
      ),
    },
  })),
  submit: respond(async (req) => {
    const result = await admin.submitAgreement(
      financeAdmin(req),
      id(req, 'agreementId'),
      reason(req),
    );
    return {
      statusCode: result.approval ? 202 : 200,
      message: result.approval ? 'Agreement submitted for approval' : 'Agreement activated',
      data: result,
    };
  }),
  suspend: changeAgreement('suspend'),
  activate: changeAgreement('resume'),
  terminate: changeAgreement('terminate'),
};

export const receiveSettlementWebhook = respond(async (req) => {
  const { duplicate } = await OperatorSettlementProcessingService.handleWebhook(
    req.rawBody ?? Buffer.alloc(0),
    req.headers,
  );
  return { message: 'Webhook received', data: { duplicate } };
});

/** Reports refused writes to the administrators and lets the normal error handler answer. */
export const reportDeniedAction = (
  err: unknown,
  req: Request,
  _res: Response,
  next: NextFunction,
): void => {
  if (err instanceof AppError && err.statusCode === 403 && req.method !== 'GET' && req.user) {
    notifyDeniedFinancialAction(req.user.id, `${req.method} ${req.baseUrl}`);
  }
  next(err);
};
