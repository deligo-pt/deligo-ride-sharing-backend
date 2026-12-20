import { Router } from 'express';
import { authenticate, authorize } from '../../middlewares/auth';
import { requireAdminPermission } from '../../middlewares/adminPermission';
import { validateRequest } from '../../middlewares/validateRequest';
import { AdminPaymentController } from './admin-payment.controller';
import {
  adminListPaymentsQuerySchema,
  historyQuerySchema,
  paymentIdParamSchema,
  reconciliationListQuerySchema,
  refundSchema,
} from './payment.validation';

/** Part 17 §17.3 — Admin payment investigation, refunds and reconciliation views. */
export const adminPaymentRouter: Router = Router();

adminPaymentRouter.use(authenticate, authorize('ADMIN', 'SUPER_ADMIN'));

adminPaymentRouter.get(
  '/reconciliation',
  requireAdminPermission('admin:payment-reconciliation:view'),
  validateRequest({ query: reconciliationListQuerySchema }),
  AdminPaymentController.getReconciliation,
);

adminPaymentRouter.get(
  '/discrepancies',
  requireAdminPermission('admin:payment-reconciliation:view'),
  validateRequest({ query: reconciliationListQuerySchema }),
  AdminPaymentController.getDiscrepancies,
);

adminPaymentRouter.get(
  '/',
  requireAdminPermission('admin:payment:view'),
  validateRequest({ query: adminListPaymentsQuerySchema }),
  AdminPaymentController.listPayments,
);

adminPaymentRouter.get(
  '/:paymentId',
  requireAdminPermission('admin:payment:view'),
  validateRequest({ params: paymentIdParamSchema }),
  AdminPaymentController.getPaymentDetail,
);

adminPaymentRouter.get(
  '/:paymentId/history',
  requireAdminPermission('admin:payment:view'),
  validateRequest({ params: paymentIdParamSchema, query: historyQuerySchema }),
  AdminPaymentController.getPaymentHistory,
);

adminPaymentRouter.post(
  '/:paymentId/refund',
  requireAdminPermission('admin:refund:initiate'),
  validateRequest({ params: paymentIdParamSchema, body: refundSchema }),
  AdminPaymentController.initiateRefund,
);
