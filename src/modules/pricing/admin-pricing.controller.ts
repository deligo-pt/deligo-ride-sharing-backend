import type { Request } from 'express';
import { adminActionContext } from '../admin/admin-actor';
import { sendResponse } from '../../utils/sendResponse';
import { catchAsync } from '../../utils/catchAsync';
import { PricingConfigService } from './pricing.config.service';
import { PricingMonitoringService } from './pricing.monitoring.service';
import type {
  CreatePricingConfigInput,
  DeactivatePricingConfigSchema,
  ListPricingConfigsQuery,
  ListPricingHistoryQuery,
  UpdatePricingConfigInput,
} from './pricing.config.validation';
import type { z } from 'zod';

const idempotencyKeyFrom = (req: Request): string | undefined => {
  const raw = req.headers['idempotency-key'];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
};

const createConfig = catchAsync(async (req, res) => {
  const config = await PricingConfigService.createConfig(
    adminActionContext(req),
    req.body as CreatePricingConfigInput,
  );
  sendResponse(res, {
    statusCode: 201,
    success: true,
    message: 'Pricing configuration created successfully',
    data: { config },
  });
});

const listConfigs = catchAsync(async (req, res) => {
  const result = await PricingConfigService.listConfigs(
    req.query as unknown as ListPricingConfigsQuery,
  );
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Pricing configurations retrieved successfully',
    meta: result.meta,
    data: { configs: result.configs },
  });
});

const getConfig = catchAsync(async (req, res) => {
  const config = await PricingConfigService.getConfig(String(req.params.configId));
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Pricing configuration retrieved successfully',
    data: { config },
  });
});

const updateConfig = catchAsync(async (req, res) => {
  const config = await PricingConfigService.updateConfigDraft(
    adminActionContext(req),
    String(req.params.configId),
    req.body as UpdatePricingConfigInput,
  );
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Pricing configuration updated successfully',
    data: { config },
  });
});

const activateConfig = catchAsync(async (req, res) => {
  const { reason } = req.body as { reason: string };
  const result = await PricingConfigService.submitActivation(
    adminActionContext(req),
    String(req.params.configId),
    reason,
    idempotencyKeyFrom(req) ?? null,
  );
  sendResponse(res, {
    statusCode: 202,
    success: true,
    message: 'Pricing configuration activation is awaiting approval',
    data: result,
  });
});

const deactivateConfig = catchAsync(async (req, res) => {
  const { reason } = req.body as z.infer<typeof DeactivatePricingConfigSchema>;
  const config = await PricingConfigService.deactivateConfig(
    adminActionContext(req),
    String(req.params.configId),
    reason,
  );
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Pricing configuration deactivated successfully',
    data: { config },
  });
});

const getHistory = catchAsync(async (req, res) => {
  const result = await PricingConfigService.listHistory(
    req.query as unknown as ListPricingHistoryQuery,
  );
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Pricing configuration history retrieved successfully',
    meta: result.meta,
    data: { history: result.history },
  });
});

const getMonitoring = catchAsync(async (_req, res) => {
  sendResponse(res, {
    statusCode: 200,
    success: true,
    message: 'Pricing monitoring snapshot retrieved successfully',
    data: await PricingMonitoringService.getMonitoringSnapshot(),
  });
});

export const AdminPricingController = {
  createConfig,
  listConfigs,
  getConfig,
  updateConfig,
  activateConfig,
  deactivateConfig,
  getHistory,
  getMonitoring,
};
