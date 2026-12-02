import { Router } from 'express';
import { authenticate } from '../../middlewares/auth';
import { validateRequest } from '../../middlewares/validateRequest';
import { TvdeOperatorValidation } from './tvde-document.validation';
import { TvdeOperatorController } from './tvde-document.controller';

const router: Router = Router();

router.patch(
  '/details',
  authenticate,
  validateRequest(TvdeOperatorValidation.upsertBusinessDetails),
  TvdeOperatorController.upsertBusinessDetails,
);

router.get('/documents', authenticate, TvdeOperatorController.getCurrentDocuments);

router.get('/documents/history', authenticate, TvdeOperatorController.getDocumentHistory);

router.post(
  '/documents',
  authenticate,
  validateRequest(TvdeOperatorValidation.submitDocuments),
  TvdeOperatorController.submitDocuments,
);

export const tvdeDocumentRouter: Router = router;
