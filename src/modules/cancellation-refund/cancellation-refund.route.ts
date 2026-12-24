import { Router } from 'express';
import { authenticate, authorize } from '../../middlewares/auth';
import { requireOperatorScope } from '../../middlewares/operatorScope';
import { adminRoute } from '../../middlewares/protect';
import { paymentRateLimiter } from '../../middlewares/rateLimiter';
import { validateRequest } from '../../middlewares/validateRequest';
import { approvalDecisionLimiter } from '../approvals/approval.http';
import { PERMISSION } from './cancellation-refund.constant';
import {
  AdminCancellationController as Admin,
  AdminRefundController as AdminRefund,
  CustomerCancellationController as Customer,
  DriverCancellationController as Driver,
  OperatorCancellationController as Operator,
} from './cancellation-refund.controller';
import { CancellationRefundValidation as V } from './cancellation-refund.validation';

const customer = [authenticate, authorize('CUSTOMER')];
const driver = [authenticate, authorize('DRIVER')];

/** Mounted at `/rides`, before Part 13. Only the paths below are handled here. */
export const customerRideCancellationRouter: Router = Router();
customerRideCancellationRouter.get(
  '/:rideId/cancellation',
  ...customer,
  validateRequest(V.ride),
  Customer.cancellation,
);
customerRideCancellationRouter.post(
  '/:rideId/refund-requests',
  ...customer,
  paymentRateLimiter,
  validateRequest(V.refundRequest),
  Customer.requestRefund,
);
customerRideCancellationRouter.post(
  '/:rideId/driver-no-show',
  ...customer,
  validateRequest(V.driverNoShow),
  Customer.reportDriverNoShow,
);
customerRideCancellationRouter.post(
  '/:rideId/cancellation/disputes',
  ...customer,
  paymentRateLimiter,
  validateRequest(V.rideDispute),
  Customer.dispute,
);

/** Mounted at `/refunds`. */
export const customerRefundRouter: Router = Router();
customerRefundRouter.use(...customer);
customerRefundRouter.get('/', validateRequest(V.refundList), Customer.refunds);
customerRefundRouter.get('/:refundId', validateRequest(V.refundById), Customer.refund);
customerRefundRouter.post(
  '/:refundId/disputes',
  paymentRateLimiter,
  validateRequest(V.refundDispute),
  Customer.disputeRefund,
);

/** Mounted at `/driver/rides`, before Part 13. */
export const driverRideCancellationRouter: Router = Router();
driverRideCancellationRouter.post(
  '/:rideId/no-show',
  ...driver,
  validateRequest(V.customerNoShow),
  Driver.reportCustomerNoShow,
);
driverRideCancellationRouter.get(
  '/:rideId/cancellation',
  ...driver,
  validateRequest(V.ride),
  Driver.cancellation,
);
driverRideCancellationRouter.post(
  '/:rideId/cancellation/disputes',
  ...driver,
  paymentRateLimiter,
  validateRequest(V.rideDispute),
  Driver.dispute,
);

/** Mounted at `/operator/cancellations`: the owner of the Operator. */
export const operatorCancellationRouter: Router = Router();
operatorCancellationRouter.use(
  authenticate,
  authorize('TVDE_OPERATOR'),
  requireOperatorScope({ operatorStatus: 'ANY' }),
);
operatorCancellationRouter.get('/', validateRequest(V.operatorCancellationList), Operator.list);
operatorCancellationRouter.get('/summary', validateRequest(V.operatorSummary), Operator.summary);
operatorCancellationRouter.post(
  '/rides/:rideId/disputes',
  paymentRateLimiter,
  validateRequest(V.rideDispute),
  Operator.dispute,
);

/** Mounted at `/fleet/cancellations`: a Fleet Manager who may see the Operator's Drivers. */
export const fleetCancellationRouter: Router = Router();
fleetCancellationRouter.use(
  authenticate,
  authorize('FLEET_MANAGER'),
  requireOperatorScope({ permission: 'DRIVER_VIEW', operatorStatus: 'ANY' }),
);
fleetCancellationRouter.get('/', validateRequest(V.operatorCancellationList), Operator.list);
fleetCancellationRouter.get('/summary', validateRequest(V.operatorSummary), Operator.summary);

/** Mounted at `/admin/cancellation-policies`. */
export const adminCancellationPolicyRouter: Router = Router();
const managePolicies = adminRoute(PERMISSION.POLICY_MANAGE);
adminCancellationPolicyRouter.get(
  '/',
  ...managePolicies,
  validateRequest(V.policyList),
  Admin.policies,
);
adminCancellationPolicyRouter.post(
  '/',
  ...managePolicies,
  validateRequest(V.policyCreate),
  Admin.createPolicy,
);
adminCancellationPolicyRouter.get(
  '/:policyId',
  ...managePolicies,
  validateRequest(V.policyById),
  Admin.policy,
);
adminCancellationPolicyRouter.post(
  '/:policyId/activate',
  ...managePolicies,
  validateRequest(V.policyChange),
  Admin.activatePolicy,
);
adminCancellationPolicyRouter.post(
  '/:policyId/deactivate',
  ...managePolicies,
  validateRequest(V.policyChange),
  Admin.deactivatePolicy,
);

/** Mounted at `/admin/cancellations`. */
export const adminCancellationRouter: Router = Router();
const viewCancellations = adminRoute(PERMISSION.CANCELLATION_VIEW);
const reviewCancellations = adminRoute(PERMISSION.CANCELLATION_REVIEW);
adminCancellationRouter.get(
  '/',
  ...viewCancellations,
  validateRequest(V.cancellationList),
  Admin.cancellations,
);
adminCancellationRouter.get(
  '/:cancellationId',
  ...viewCancellations,
  validateRequest(V.cancellationById),
  Admin.cancellation,
);
adminCancellationRouter.post(
  '/:cancellationId/review',
  ...reviewCancellations,
  validateRequest(V.cancellationReview),
  Admin.review,
);
adminCancellationRouter.post(
  '/:cancellationId/reason-correction',
  ...reviewCancellations,
  validateRequest(V.reasonCorrection),
  Admin.correctReason,
);
adminCancellationRouter.post(
  '/:cancellationId/fee-adjustments',
  ...adminRoute(PERMISSION.FEE_ADJUST),
  validateRequest(V.feeAdjustment),
  Admin.adjustFee,
);

/** Mounted at `/admin/no-shows`. */
export const adminNoShowRouter: Router = Router();
adminNoShowRouter.get('/', ...viewCancellations, validateRequest(V.noShowList), Admin.noShows);
adminNoShowRouter.post(
  '/:noShowId/review',
  ...adminRoute(PERMISSION.NO_SHOW_REVIEW),
  validateRequest(V.noShowReview),
  Admin.reviewNoShow,
);

/** Mounted at `/admin/refunds`. */
export const adminRefundRouter: Router = Router();
const viewRefunds = adminRoute(PERMISSION.REFUND_VIEW);
adminRefundRouter.get('/', ...viewRefunds, validateRequest(V.adminRefundList), AdminRefund.list);
adminRefundRouter.get(
  '/:refundId',
  ...viewRefunds,
  validateRequest(V.refundById),
  AdminRefund.detail,
);
adminRefundRouter.post(
  '/:refundId/approve',
  ...adminRoute(PERMISSION.REFUND_APPROVE),
  approvalDecisionLimiter,
  validateRequest(V.refundApprove),
  AdminRefund.approve,
);
adminRefundRouter.post(
  '/:refundId/reject',
  ...adminRoute(PERMISSION.REFUND_REJECT),
  approvalDecisionLimiter,
  validateRequest(V.refundReject),
  AdminRefund.reject,
);

/** Mounted at `/admin/rides`, before Part 13. */
export const adminRideRefundRouter: Router = Router();
adminRideRefundRouter.post(
  '/:rideId/refund',
  ...adminRoute(PERMISSION.REFUND_INITIATE),
  validateRequest(V.adminRefund),
  AdminRefund.create,
);

/** Mounted at `/admin/refund-disputes`. */
export const adminRefundDisputeRouter: Router = Router();
adminRefundDisputeRouter.get('/', ...viewRefunds, validateRequest(V.disputeList), Admin.disputes);
adminRefundDisputeRouter.post(
  '/:disputeId/resolve',
  ...adminRoute(PERMISSION.DISPUTE_RESOLVE),
  validateRequest(V.disputeResolve),
  Admin.resolveDispute,
);
