import type { Request } from 'express';
import prisma from '../../config/db';
import { config } from '../../config';
import { catchAsync } from '../../utils/catchAsync';
import { sendResponse } from '../../utils/sendResponse';
import type { TMeta } from '../../utils/sendResponse';
import { DriverAccountReader } from '../driver/driver-account.reader';
import { idempotencyKeyField } from '../payment/payment.validation';
import { EarningAdminService, type FinanceAdmin } from './earning.approval';
import { EarningErrors } from './earning.errors';
import { EarningPolicyService, type PolicyActor } from './earning.policy.service';
import { EarningQueryService, type FinanceScope } from './earning.query.service';
import type {
  AdjustEarningBody,
  ByPeriodQuery,
  EarningListQuery,
  IssueQuery,
  PolicyBody,
  PolicyListQuery,
  ReasonBody,
  ReconciliationQuery,
  ReportQuery,
  SummaryQuery,
} from './earning.validation';

type Result = { message: string; data: unknown; meta?: TMeta; statusCode?: number };

export const respond = (work: (req: Request) => Promise<Result>) =>
  catchAsync(async (req, res) => {
    const { statusCode = 200, ...body } = await work(req);
    sendResponse(res, { success: true, statusCode, ...body });
  });

export const requireDriverId = async (req: Request): Promise<string> => {
  const driverId = await DriverAccountReader.resolveDriverId(req.user!.id);
  if (!driverId) throw EarningErrors.driverNotFound();
  return driverId;
};

export const operatorIdOf = (req: Request): string => req.auth!.operatorScope!.operatorId;

export const financeAdmin = (req: Request): FinanceAdmin => ({
  userId: req.user!.id,
  role: req.user!.role === 'SUPER_ADMIN' ? 'SUPER_ADMIN' : 'ADMIN',
  sessionId: req.auth?.sessionId ?? null,
  requestId: req.requestId ?? null,
  stepUp: req.auth?.stepUp
    ? { scope: req.auth.stepUp.scope, verifiedAt: req.auth.stepUp.verifiedAt }
    : null,
});

/** The `Idempotency-Key` header, or null when it is missing or malformed. */
export const idempotencyKeyOf = (req: Request): string | null => {
  const parsed = idempotencyKeyField.safeParse(req.headers['idempotency-key']);
  return parsed.success ? parsed.data : null;
};

const query = <T>(req: Request): T => req.query as unknown as T;
const id = (req: Request, name: string): string => String(req.params[name]);

const listFor = (scope: (req: Request) => Promise<FinanceScope> | FinanceScope) =>
  respond(async (req) => {
    const { earnings, meta } = await EarningQueryService.list(
      await scope(req),
      query<EarningListQuery>(req),
    );
    return { message: 'Earnings retrieved successfully', data: { earnings }, meta };
  });

const detailFor = (scope: (req: Request) => Promise<FinanceScope> | FinanceScope) =>
  respond(async (req) => ({
    message: 'Earning retrieved successfully',
    data: { earning: await EarningQueryService.detail(await scope(req), id(req, 'earningId')) },
  }));

const summaryFor = (scope: (req: Request) => Promise<FinanceScope> | FinanceScope) =>
  respond(async (req) => ({
    message: 'Earning summary retrieved successfully',
    data: { summary: await EarningQueryService.balances(await scope(req)) },
  }));

const driverScope = async (req: Request): Promise<FinanceScope> => ({
  driverId: await requireDriverId(req),
});
const operatorScope = (req: Request): FinanceScope => ({
  ...(query<SummaryQuery>(req).driverId && { driverId: query<SummaryQuery>(req).driverId }),
  operatorId: operatorIdOf(req),
});
const adminScope = (req: Request): FinanceScope => {
  const { driverId, operatorId } = query<SummaryQuery>(req);
  return { ...(driverId && { driverId }), ...(operatorId && { operatorId }) };
};

export const DriverEarningController = {
  list: listFor(driverScope),
  detail: detailFor(driverScope),
  summary: summaryFor(driverScope),
  byPeriod: respond(async (req) => ({
    message: 'Earnings by period retrieved successfully',
    data: {
      periods: await EarningQueryService.byPeriod(
        await requireDriverId(req),
        query<ByPeriodQuery>(req),
      ),
    },
  })),
};

export const OperatorEarningController = {
  list: listFor((req) => ({ operatorId: operatorIdOf(req) })),
  detail: detailFor((req) => ({ operatorId: operatorIdOf(req) })),
  summary: summaryFor(operatorScope),
  report: respond(async (req) => ({
    message: 'Earning report retrieved successfully',
    data: {
      report: await EarningQueryService.report({
        ...query<ReportQuery>(req),
        operatorId: operatorIdOf(req),
      }),
    },
  })),
};

export const AdminEarningController = {
  list: listFor(() => ({})),
  summary: summaryFor(adminScope),
  detail: respond(async (req) => ({
    message: 'Earning retrieved successfully',
    data: { earning: await EarningQueryService.adminDetail(id(req, 'earningId')) },
  })),
  report: respond(async (req) => ({
    message: 'Earning report retrieved successfully',
    data: { report: await EarningQueryService.report(query<ReportQuery>(req)) },
  })),
  reconciliation: respond(async (req) => {
    const { records, meta } = await EarningQueryService.reconciliation(
      query<ReconciliationQuery>(req),
    );
    return { message: 'Reconciliation findings retrieved successfully', data: { records }, meta };
  }),
  issues: respond(async (req) => {
    const { issues, meta } = await EarningQueryService.issues(query<IssueQuery>(req));
    return { message: 'Earning generation issues retrieved successfully', data: { issues }, meta };
  }),
  hold: respond(async (req) => {
    const earning = await EarningAdminService.hold(
      financeAdmin(req),
      id(req, 'earningId'),
      (req.body as ReasonBody).reason,
    );
    return {
      message: 'Earning placed on hold',
      data: { earning: { id: earning.id, earningStatus: earning.earningStatus } },
    };
  }),
  release: respond(async (req) => ({
    statusCode: 202,
    message: 'Release submitted for approval',
    data: {
      approval: await EarningAdminService.requestRelease(
        financeAdmin(req),
        id(req, 'earningId'),
        (req.body as ReasonBody).reason,
      ),
    },
  })),
  adjust: respond(async (req) => {
    const key = idempotencyKeyOf(req);
    if (!key) throw EarningErrors.idempotencyKeyRequired();
    return {
      statusCode: 202,
      message: 'Adjustment submitted for approval',
      data: {
        approval: await EarningAdminService.requestAdjustment(
          financeAdmin(req),
          id(req, 'earningId'),
          req.body as AdjustEarningBody,
          key,
        ),
      },
    };
  }),
};

const operatorPolicyActor = async (req: Request): Promise<PolicyActor> => {
  if (!config.driverEarnings.operatorPolicyManagementEnabled)
    throw EarningErrors.policyManagementDisabled();
  const operator = await prisma.tvdeOperator.findUniqueOrThrow({
    where: { userId: req.user!.id },
    select: { id: true },
  });
  return { userId: req.user!.id, role: 'TVDE_OPERATOR', operatorId: operator.id };
};

const policyController = (actor: (req: Request) => Promise<PolicyActor> | PolicyActor) => ({
  list: respond(async (req) => {
    const { policies, meta } = await EarningPolicyService.list(
      await actor(req),
      query<PolicyListQuery>(req),
    );
    return { message: 'Earning policies retrieved successfully', data: { policies }, meta };
  }),
  detail: respond(async (req) => ({
    message: 'Earning policy retrieved successfully',
    data: { policy: await EarningPolicyService.get(await actor(req), id(req, 'policyId')) },
  })),
  create: respond(async (req) => ({
    statusCode: 201,
    message: 'Earning policy created as a draft',
    data: { policy: await EarningPolicyService.create(await actor(req), req.body as PolicyBody) },
  })),
  createVersion: respond(async (req) => ({
    statusCode: 201,
    message: 'New earning policy version created as a draft',
    data: {
      policy: await EarningPolicyService.createVersion(
        await actor(req),
        id(req, 'policyId'),
        req.body as PolicyBody,
      ),
    },
  })),
  activate: respond(async (req) => ({
    message: 'Earning policy activated',
    data: { policy: await EarningPolicyService.activate(await actor(req), id(req, 'policyId')) },
  })),
  deactivate: respond(async (req) => ({
    message: 'Earning policy deactivated',
    data: { policy: await EarningPolicyService.deactivate(await actor(req), id(req, 'policyId')) },
  })),
});

export const AdminEarningPolicyController = policyController(financeAdmin);
export const OperatorEarningPolicyController = policyController(operatorPolicyActor);
