import { Router } from 'express';
import { authenticate, authorize } from '../../middlewares/auth';
import { requireOperatorScope } from '../../middlewares/operatorScope';
import { adminRoute } from '../../middlewares/protect';
import { paymentRateLimiter } from '../../middlewares/rateLimiter';
import { validateRequest } from '../../middlewares/validateRequest';
import { EarningValidation } from '../earning/earning.validation';
import {
  AdminOperatorAgreementController as Agreements,
  AdminOperatorFinanceController as Admin,
  FleetFinanceController as Fleet,
  OperatorFinanceController as Operator,
  receiveSettlementWebhook,
  reportDeniedAction,
} from './operator-finance.controller';
import { OperatorFinanceValidation as V } from './operator-finance.validation';

/**
 * Mounted at `/operator/finance`. The owner of the Operator only, resolved from the session; a
 * suspended Operator still sees what it is owed.
 */
export const operatorFinanceRouter: Router = Router();
operatorFinanceRouter.use(
  authenticate,
  authorize('TVDE_OPERATOR'),
  requireOperatorScope({ operatorStatus: 'ANY' }),
);
operatorFinanceRouter.get('/summary', Operator.summary);
operatorFinanceRouter.get('/revenue', validateRequest(V.revenueList), Operator.revenue);
operatorFinanceRouter.get(
  '/revenue/:revenueId',
  validateRequest(V.revenueById),
  Operator.revenueDetail,
);
operatorFinanceRouter.get('/settlements', validateRequest(V.settlementList), Operator.settlements);
operatorFinanceRouter.post(
  '/settlements',
  paymentRateLimiter,
  validateRequest(V.settlementCreate),
  Operator.requestSettlement,
);
operatorFinanceRouter.get(
  '/settlements/:settlementId',
  validateRequest(V.settlementById),
  Operator.settlementDetail,
);
operatorFinanceRouter.post(
  '/settlements/:settlementId/cancel',
  validateRequest(V.settlementById),
  Operator.cancelSettlement,
);
operatorFinanceRouter.get('/adjustments', validateRequest(V.adjustmentList), Operator.adjustments);
operatorFinanceRouter.get('/reports', validateRequest(V.report), Operator.report);
operatorFinanceRouter.get('/destinations', Operator.destinations);
operatorFinanceRouter.post(
  '/destinations',
  paymentRateLimiter,
  validateRequest(V.destinationCreate),
  Operator.createDestination,
);
operatorFinanceRouter.patch(
  '/destinations/:destinationId',
  paymentRateLimiter,
  validateRequest(V.destinationPatch),
  Operator.updateDestination,
);
operatorFinanceRouter.use(reportDeniedAction);

/** Mounted at `/fleet/finance`. An active Fleet Manager with the named permission. */
export const fleetFinanceRouter: Router = Router();
fleetFinanceRouter.use(authenticate, authorize('FLEET_MANAGER'));
const viewFinance = requireOperatorScope({
  permission: 'OPERATOR_FINANCE_VIEW',
  operatorStatus: 'ANY',
});
fleetFinanceRouter.get('/summary', viewFinance, Fleet.summary);
fleetFinanceRouter.get('/revenue', viewFinance, validateRequest(V.revenueList), Fleet.revenue);
fleetFinanceRouter.get('/reports', viewFinance, validateRequest(V.report), Fleet.report);
fleetFinanceRouter.get(
  '/driver-earnings',
  requireOperatorScope({ permission: 'EARNING_VIEW', operatorStatus: 'ANY' }),
  validateRequest(EarningValidation.list),
  Fleet.driverEarnings,
);
fleetFinanceRouter.get(
  '/settlements',
  requireOperatorScope({ permission: 'OPERATOR_SETTLEMENT_VIEW', operatorStatus: 'ANY' }),
  validateRequest(V.settlementList),
  Fleet.settlements,
);

const viewOperatorFinance = adminRoute('admin:operator-finance:view');
const viewSettlements = adminRoute('admin:settlement:view');

/** Mounted at `/admin/operators`; only the paths below are handled here. */
export const adminOperatorFinanceRouter: Router = Router();
adminOperatorFinanceRouter.get(
  '/finance',
  ...viewOperatorFinance,
  validateRequest(V.operatorList),
  Admin.operators,
);
adminOperatorFinanceRouter.get(
  '/:operatorId/finance',
  ...viewOperatorFinance,
  validateRequest(V.operatorById),
  Admin.operator,
);
adminOperatorFinanceRouter.put(
  '/:operatorId/finance/settlement-configuration',
  ...adminRoute('admin:settlement-config:manage'),
  validateRequest(V.configuration),
  Admin.configure,
);
adminOperatorFinanceRouter.post(
  '/:operatorId/finance/adjustments',
  ...adminRoute('admin:financial-adjustment:create'),
  validateRequest(V.adjustmentCreate),
  Admin.adjust,
);
adminOperatorFinanceRouter.post(
  '/:operatorId/finance/holds',
  ...adminRoute('admin:operator-hold:create'),
  validateRequest(V.holdCreate),
  Admin.createHold,
);
adminOperatorFinanceRouter.post(
  '/:operatorId/finance/holds/:holdId/release',
  ...adminRoute('admin:operator-hold:release'),
  validateRequest(V.holdRelease),
  Admin.releaseHold,
);
adminOperatorFinanceRouter.use(reportDeniedAction);

/** Mounted at `/admin/operator-revenue`. */
export const adminOperatorRevenueRouter: Router = Router();
adminOperatorRevenueRouter.get(
  '/',
  ...viewOperatorFinance,
  validateRequest(V.adminRevenueList),
  Admin.revenue,
);
adminOperatorRevenueRouter.get(
  '/:revenueId',
  ...viewOperatorFinance,
  validateRequest(V.revenueById),
  Admin.revenueDetail,
);

/** Mounted at `/admin/operator-settlements`. */
export const adminOperatorSettlementRouter: Router = Router();
adminOperatorSettlementRouter.get(
  '/',
  ...viewSettlements,
  validateRequest(V.adminSettlementList),
  Admin.settlements,
);
adminOperatorSettlementRouter.get(
  '/:settlementId',
  ...viewSettlements,
  validateRequest(V.settlementById),
  Admin.settlementDetail,
);
adminOperatorSettlementRouter.post(
  '/:settlementId/approve',
  ...adminRoute('admin:settlement:approve'),
  validateRequest(V.settlementReason),
  Admin.approveSettlement,
);
adminOperatorSettlementRouter.post(
  '/:settlementId/reject',
  ...adminRoute('admin:settlement:reject'),
  validateRequest(V.settlementReason),
  Admin.rejectSettlement,
);
adminOperatorSettlementRouter.post(
  '/:settlementId/retry',
  ...adminRoute('admin:settlement:retry'),
  validateRequest(V.settlementReason),
  Admin.retrySettlement,
);
adminOperatorSettlementRouter.use(reportDeniedAction);

const verifyDestinations = adminRoute('admin:settlement-destination:verify');

/** Mounted at `/admin/operator-settlement-destinations`. */
export const adminOperatorDestinationRouter: Router = Router();
adminOperatorDestinationRouter.post(
  '/:destinationId/verify',
  ...verifyDestinations,
  validateRequest(V.destinationReason),
  Admin.verifyDestination,
);
adminOperatorDestinationRouter.post(
  '/:destinationId/reject',
  ...verifyDestinations,
  validateRequest(V.destinationReason),
  Admin.rejectDestination,
);
adminOperatorDestinationRouter.post(
  '/:destinationId/suspend',
  ...verifyDestinations,
  validateRequest(V.destinationReason),
  Admin.suspendDestination,
);
adminOperatorDestinationRouter.use(reportDeniedAction);

const manageAgreements = adminRoute('admin:operator-agreement:manage');

/** Mounted at `/admin/operator-agreements`. Approval goes through `/admin/approvals`. */
export const adminOperatorAgreementRouter: Router = Router();
adminOperatorAgreementRouter.get(
  '/',
  ...viewOperatorFinance,
  validateRequest(V.agreementList),
  Agreements.list,
);
adminOperatorAgreementRouter.post(
  '/',
  ...manageAgreements,
  validateRequest(V.agreementCreate),
  Agreements.create,
);
adminOperatorAgreementRouter.get(
  '/:agreementId',
  ...viewOperatorFinance,
  validateRequest(V.agreementById),
  Agreements.detail,
);
adminOperatorAgreementRouter.post(
  '/:agreementId/versions',
  ...manageAgreements,
  validateRequest(V.agreementVersion),
  Agreements.createVersion,
);
adminOperatorAgreementRouter.post(
  '/:agreementId/submit',
  ...manageAgreements,
  validateRequest(V.agreementReason),
  Agreements.submit,
);
adminOperatorAgreementRouter.post(
  '/:agreementId/suspend',
  ...manageAgreements,
  validateRequest(V.agreementReason),
  Agreements.suspend,
);
adminOperatorAgreementRouter.post(
  '/:agreementId/activate',
  ...manageAgreements,
  validateRequest(V.agreementReason),
  Agreements.activate,
);
adminOperatorAgreementRouter.post(
  '/:agreementId/terminate',
  ...manageAgreements,
  validateRequest(V.agreementReason),
  Agreements.terminate,
);
adminOperatorAgreementRouter.use(reportDeniedAction);

/** Mounted at `/webhooks/operator-settlements`. Authenticated by the provider's signature. */
export const operatorSettlementWebhookRouter: Router = Router();
operatorSettlementWebhookRouter.post('/status', receiveSettlementWebhook);
