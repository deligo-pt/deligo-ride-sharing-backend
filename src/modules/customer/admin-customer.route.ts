import { Router } from 'express';
import { adminRoute } from '../../middlewares/protect';
import { requireStepUp } from '../../middlewares/stepUp';
import { validateRequest } from '../../middlewares/validateRequest';
import { CustomerController } from './customer.controller';
import { CustomerSchemas, validateBody } from './customer.validation';

/** Mounted at /admin/customers. An administrator may only read and change status. */
const router: Router = Router();

const params = validateRequest({ params: CustomerSchemas.customerParams });
const statusBody = validateBody(CustomerSchemas.adminStatusChange, 'CUSTOMER_PROFILE_INVALID');

router.get(
  '/',
  ...adminRoute('admin:customer:view'),
  validateRequest({ query: CustomerSchemas.adminList }),
  CustomerController.adminList,
);
router.get(
  '/:customerId',
  ...adminRoute('admin:customer:view'),
  params,
  CustomerController.adminDetail,
);
router.get(
  '/:customerId/pii',
  ...adminRoute('admin:customer:view-pii'),
  requireStepUp('SENSITIVE_DATA_ACCESS'),
  validateRequest({ params: CustomerSchemas.customerParams, query: CustomerSchemas.piiQuery }),
  CustomerController.adminPersonalData,
);
router.get(
  '/:customerId/deactivation-check',
  ...adminRoute('admin:customer:view'),
  params,
  CustomerController.adminDeactivationCheck,
);
router.post(
  '/:customerId/suspend',
  ...adminRoute('admin:customer:suspend'),
  params,
  statusBody,
  CustomerController.adminSuspend,
);
router.post(
  '/:customerId/reactivate',
  ...adminRoute('admin:customer:reactivate'),
  params,
  statusBody,
  CustomerController.adminReactivate,
);
router.post(
  '/:customerId/deactivate',
  ...adminRoute('admin:customer:deactivate'),
  params,
  statusBody,
  CustomerController.adminDeactivate,
);

export const adminCustomerRouter = router;
