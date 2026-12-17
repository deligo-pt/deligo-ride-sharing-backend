import { Router } from 'express';
import { authenticate, authorize } from '../../middlewares/auth';
import { requireAdminPermission } from '../../middlewares/adminPermission';
import { validateRequest } from '../../middlewares/validateRequest';
import { AdminPricingController } from './admin-pricing.controller';
import {
  ActivatePricingConfigSchema,
  CreatePricingConfigSchema,
  DeactivatePricingConfigSchema,
  ListPricingConfigsQuerySchema,
  ListPricingHistoryQuerySchema,
  PricingConfigIdParamSchema,
  UpdatePricingConfigSchema,
} from './pricing.config.validation';

/** Part 16 §18.1 — Admin / Super Admin pricing configuration management. */
const router: Router = Router();

router.use(authenticate, authorize('ADMIN', 'SUPER_ADMIN'));

router.post(
  '/configs',
  requireAdminPermission('admin:pricing-config:manage'),
  validateRequest({ body: CreatePricingConfigSchema }),
  AdminPricingController.createConfig,
);

router.get(
  '/configs',
  requireAdminPermission('admin:pricing-config:view'),
  validateRequest({ query: ListPricingConfigsQuerySchema }),
  AdminPricingController.listConfigs,
);

router.get(
  '/configs/:configId',
  requireAdminPermission('admin:pricing-config:view'),
  validateRequest({ params: PricingConfigIdParamSchema }),
  AdminPricingController.getConfig,
);

router.patch(
  '/configs/:configId',
  requireAdminPermission('admin:pricing-config:manage'),
  validateRequest({ params: PricingConfigIdParamSchema, body: UpdatePricingConfigSchema }),
  AdminPricingController.updateConfig,
);

router.post(
  '/configs/:configId/activate',
  requireAdminPermission('admin:pricing-config:approve'),
  validateRequest({ params: PricingConfigIdParamSchema, body: ActivatePricingConfigSchema }),
  AdminPricingController.activateConfig,
);

router.post(
  '/configs/:configId/deactivate',
  requireAdminPermission('admin:pricing-config:manage'),
  validateRequest({ params: PricingConfigIdParamSchema, body: DeactivatePricingConfigSchema }),
  AdminPricingController.deactivateConfig,
);

router.get(
  '/history',
  requireAdminPermission('admin:pricing-config:view'),
  validateRequest({ query: ListPricingHistoryQuerySchema }),
  AdminPricingController.getHistory,
);

router.get(
  '/monitoring',
  requireAdminPermission('admin:pricing-config:view'),
  AdminPricingController.getMonitoring,
);

export const adminPricingRouter = router;
