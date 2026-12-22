import { Router } from 'express';
import { authenticate, authorize } from '../../middlewares/auth';
import { adminRoute } from '../../middlewares/protect';
import { paymentRateLimiter } from '../../middlewares/rateLimiter';
import { validateRequest } from '../../middlewares/validateRequest';
import { requireCustomerFor } from '../customer/customer.middleware';
import { rejectSensitiveCardFields } from '../payment/payment.middleware';
import { AdminWalletController, WalletController } from './wallet.controller';
import { WalletValidation } from './wallet.validation';

const router: Router = Router();

// Every account that can earn a reward has a wallet; back-office accounts do not.
const WALLET_ROLES = ['CUSTOMER', 'DRIVER', 'TVDE_OPERATOR', 'FLEET_MANAGER'] as const;

router.get('/me', authenticate, authorize(...WALLET_ROLES), WalletController.getMyWallet);

router.get(
  '/me/transactions',
  authenticate,
  authorize(...WALLET_ROLES),
  validateRequest(WalletValidation.transactions),
  WalletController.listMyTransactions,
);

// Part 18 §19.1 — Customer wallet. The wallet is always the caller's own.
router.get(
  '/',
  authenticate,
  authorize('CUSTOMER'),
  requireCustomerFor('WALLET_VIEW'),
  WalletController.getWallet,
);

router.get(
  '/balance',
  authenticate,
  authorize('CUSTOMER'),
  requireCustomerFor('WALLET_VIEW'),
  WalletController.getBalance,
);

router.get(
  '/transactions',
  authenticate,
  authorize('CUSTOMER'),
  requireCustomerFor('WALLET_VIEW'),
  validateRequest(WalletValidation.history),
  WalletController.listTransactions,
);

router.post(
  '/top-up',
  authenticate,
  authorize('CUSTOMER'),
  requireCustomerFor('WALLET_TOP_UP'),
  rejectSensitiveCardFields,
  paymentRateLimiter,
  validateRequest(WalletValidation.topUp),
  WalletController.topUp,
);

router.post(
  '/payments',
  authenticate,
  authorize('CUSTOMER'),
  requireCustomerFor('WALLET_SPEND'),
  rejectSensitiveCardFields,
  paymentRateLimiter,
  validateRequest(WalletValidation.payment),
  WalletController.pay,
);

export const walletRouter = router;

/** Part 18 §19.5 — mounted at `/admin/wallets`. */
const adminWalletRouter: Router = Router();

adminWalletRouter.get(
  '/',
  ...adminRoute('admin:wallet:view'),
  validateRequest(WalletValidation.adminWallets),
  AdminWalletController.listWallets,
);

adminWalletRouter.get(
  '/:walletId',
  ...adminRoute('admin:wallet:view'),
  validateRequest(WalletValidation.walletIdParam),
  AdminWalletController.getWallet,
);

adminWalletRouter.get(
  '/:walletId/transactions',
  ...adminRoute('admin:wallet:view'),
  validateRequest(WalletValidation.adminTransactions),
  AdminWalletController.listTransactions,
);

adminWalletRouter.post(
  '/:walletId/adjustments',
  ...adminRoute('admin:financial-adjustment:create'),
  validateRequest(WalletValidation.adjustment),
  AdminWalletController.requestAdjustment,
);

adminWalletRouter.patch(
  '/:walletId/status',
  ...adminRoute('admin:wallet:status-change'),
  validateRequest(WalletValidation.status),
  AdminWalletController.changeStatus,
);

export { adminWalletRouter };

/** Part 18 §19.5 — mounted at `/admin/ledger`. */
const adminLedgerRouter: Router = Router();

adminLedgerRouter.get(
  '/transactions',
  ...adminRoute('admin:wallet-ledger:view'),
  validateRequest(WalletValidation.ledger),
  AdminWalletController.listLedger,
);

adminLedgerRouter.get(
  '/reconciliation',
  ...adminRoute('admin:wallet-reconciliation:view'),
  validateRequest(WalletValidation.reconciliation),
  AdminWalletController.reconciliation,
);

export { adminLedgerRouter };
