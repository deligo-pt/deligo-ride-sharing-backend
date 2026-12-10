import { Router } from 'express';
import { authenticate, authorize } from '../../middlewares/auth';
import { validateRequest } from '../../middlewares/validateRequest';
import { WalletController } from './wallet.controller';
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

export const walletRouter = router;
