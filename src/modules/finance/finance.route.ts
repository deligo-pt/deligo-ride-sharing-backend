import { Router } from 'express';
import { validateRequest } from '../../middlewares/validateRequest';
import { FinanceController } from './finance.controller';
import { FinanceValidation } from './finance.validation';
import { adminRoute } from '../../middlewares/protect';

const router: Router = Router();

router.get(
  '/ledger',
  ...adminRoute('admin:wallet-ledger:view'),
  validateRequest(FinanceValidation.ledger),
  FinanceController.getLedger,
);

export const financeRouter = router;
