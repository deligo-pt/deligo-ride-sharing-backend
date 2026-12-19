import { randomUUID } from 'node:crypto';
import { Prisma, type MakerCheckerRequest, type PricingConfig } from '@prisma/client';
import prisma, { type TransactionClient } from '../../config/db';
import { buildPaginationMeta } from '../../types/api.types';
import { AdminAuditService, type AdminAuditStepUp } from '../admin/admin-audit.service';
import type { AdminActionContext } from '../admin/admin-actor';
import { approvalError } from '../approvals/approval.errors';
import { ApprovalGate } from '../approvals/approval.gate';
import { registerApprovalExecutor } from '../approvals/approval.registry';
import type { ApprovalExecutor } from '../approvals/approval.types';
import { MakerCheckerService } from '../approvals/maker-checker.service';
import { loadPricingConfig } from './pricing.config';
import { PricingErrors } from './pricing.errors';
import { PRICING_AUDIT_EVENTS } from './pricing.constants';
import { PricingMetrics } from './pricing.observability';
import {
  CreatePricingConfigSchema,
  type CreatePricingConfigInput,
  type ListPricingConfigsQuery,
  type ListPricingHistoryQuery,
  type UpdatePricingConfigInput,
} from './pricing.config.validation';
import './pricing.audit';

type ConfigWithCharges = Prisma.PricingConfigGetPayload<{
  include: { additionalCharges: true };
}>;

type Db = TransactionClient | typeof prisma;

interface HistorySnapshotRecord {
  name: string;
  version: number;
  status: string;
  serviceType: string | null;
  vehicleCategory: string | null;
  serviceAreaId: string | null;
  baseFare: string;
  pricePerKm: string;
  pricePerMinute: string;
  minimumFare: string;
  waitingChargePerMinute: string;
  freeWaitingMinutes: number;
  bookingFee: string;
  surgeMultiplier: string;
  surgeEnabled: boolean;
  surgeEligibleComponents: string[];
  currency: string;
  taxPolicy: unknown;
  effectiveFrom: string;
  effectiveUntil: string | null;
  additionalCharges: Array<{
    chargeType: string;
    description: string;
    amount: string;
    calculationMethod: string;
    applicability: unknown;
    effectiveFrom: string | null;
    effectiveUntil: string | null;
    currency: string;
    taxTreatment: string | null;
    evidenceRequired: boolean;
    isActive: boolean;
  }>;
}

const historySnapshot = (config: ConfigWithCharges): HistorySnapshotRecord => ({
  name: config.name,
  version: config.version,
  status: config.status,
  serviceType: config.serviceType,
  vehicleCategory: config.vehicleCategory,
  serviceAreaId: config.serviceAreaId,
  baseFare: config.baseFare.toString(),
  pricePerKm: config.pricePerKm.toString(),
  pricePerMinute: config.pricePerMinute.toString(),
  minimumFare: config.minimumFare.toString(),
  waitingChargePerMinute: config.waitingChargePerMinute.toString(),
  freeWaitingMinutes: config.freeWaitingMinutes,
  bookingFee: config.bookingFee.toString(),
  surgeMultiplier: config.surgeMultiplier.toString(),
  surgeEnabled: config.surgeEnabled,
  surgeEligibleComponents: [...config.surgeEligibleComponents],
  currency: config.currency,
  taxPolicy: config.taxPolicy,
  effectiveFrom: config.effectiveFrom.toISOString(),
  effectiveUntil: config.effectiveUntil ? config.effectiveUntil.toISOString() : null,
  additionalCharges: config.additionalCharges.map((charge) => ({
    chargeType: charge.chargeType,
    description: charge.description,
    amount: charge.amount.toString(),
    calculationMethod: charge.calculationMethod,
    applicability: charge.applicability,
    effectiveFrom: charge.effectiveFrom ? charge.effectiveFrom.toISOString() : null,
    effectiveUntil: charge.effectiveUntil ? charge.effectiveUntil.toISOString() : null,
    currency: charge.currency,
    taxTreatment: charge.taxTreatment,
    evidenceRequired: charge.evidenceRequired,
    isActive: charge.isActive,
  })),
});

const asJson = (value: unknown): Prisma.InputJsonValue =>
  JSON.parse(JSON.stringify(value ?? null)) as Prisma.InputJsonValue;

const configSubjectVersion = (config: { version: number; updatedAt: Date }): string =>
  `${config.version}:${config.updatedAt.toISOString()}`;

const loadConfigInTx = async (db: Db, id: string): Promise<ConfigWithCharges> => {
  const config = await db.pricingConfig.findUnique({
    where: { id },
    include: { additionalCharges: { orderBy: { createdAt: 'asc' } } },
  });
  if (!config) throw PricingErrors.configNotFound(id);
  return config;
};

const validateBusinessRules = async (input: CreatePricingConfigInput): Promise<void> => {
  if (input.effectiveUntil && input.effectiveUntil <= input.effectiveFrom) {
    throw PricingErrors.configEffectiveDateInvalid('effectiveUntil must be after effectiveFrom');
  }
  if (input.surgeEnabled) {
    if (input.surgeEligibleComponents.length === 0) {
      throw PricingErrors.configInvalid(
        'surgeEligibleComponents is required when surge pricing is enabled',
      );
    }
    const runtime = await loadPricingConfig();
    if (input.surgeMultiplier > runtime.surgeMaxMultiplier) {
      throw PricingErrors.configInvalid(
        `surgeMultiplier cannot exceed the configured maximum of ${runtime.surgeMaxMultiplier}`,
      );
    }
  }
  const currencies = new Set<string>([input.currency]);
  for (const charge of input.additionalCharges) {
    if (charge.currency) currencies.add(charge.currency);
    if (
      charge.effectiveFrom &&
      charge.effectiveUntil &&
      charge.effectiveUntil <= charge.effectiveFrom
    ) {
      throw PricingErrors.configEffectiveDateInvalid(
        `additional charge "${charge.description}" has an invalid effective period`,
      );
    }
  }
  if (currencies.size > 1) {
    throw PricingErrors.configInvalid(
      'All additional charges must use the same currency as the pricing configuration',
    );
  }
};

const chargeCreateInput = (
  charge: CreatePricingConfigInput['additionalCharges'][number],
  configCurrency: string,
) => ({
  chargeType: charge.chargeType,
  description: charge.description,
  amount: charge.amount,
  calculationMethod: charge.calculationMethod,
  applicability: charge.applicability ? asJson(charge.applicability) : undefined,
  effectiveFrom: charge.effectiveFrom ?? null,
  effectiveUntil: charge.effectiveUntil ?? null,
  currency: charge.currency ?? configCurrency,
  taxTreatment: charge.taxTreatment ?? null,
  evidenceRequired: charge.evidenceRequired ?? false,
  isActive: charge.isActive ?? true,
});

const writeHistory = async (
  tx: TransactionClient,
  config: ConfigWithCharges,
  action: 'CREATED' | 'UPDATED' | 'ACTIVATED' | 'DEACTIVATED' | 'SCHEDULED' | 'ARCHIVED',
  options: {
    before?: ConfigWithCharges | null;
    changedByUserId?: string | null;
    reason?: string | null;
  } = {},
): Promise<void> => {
  await tx.pricingHistory.create({
    data: {
      pricingConfigId: config.id,
      version: config.version,
      action,
      beforeSnapshot: options.before ? asJson(historySnapshot(options.before)) : undefined,
      afterSnapshot: asJson(historySnapshot(config)),
      changedByUserId: options.changedByUserId ?? null,
      reason: options.reason ?? null,
    },
  });
  PricingMetrics.increment('pricingConfigChanges');
};

const writeAudit = async (
  tx: TransactionClient,
  actor: AdminActionContext | { type: 'SYSTEM' },
  input: {
    eventType: string;
    action: 'CREATE' | 'UPDATE' | 'STATUS_CHANGE' | 'APPROVE';
    config: ConfigWithCharges;
    before?: ConfigWithCharges | null;
    changedFields: string[];
    permissionCode?: string;
    reason?: string;
    stepUp?: AdminAuditStepUp | null;
    requestId?: string | null;
    correlationId?: string;
    makerCheckerRequestId?: string | null;
  },
): Promise<void> => {
  const auditActor =
    'type' in actor && actor.type === 'SYSTEM'
      ? ({ type: 'SYSTEM' } as const)
      : {
          type: (actor as AdminActionContext).role,
          userId: (actor as AdminActionContext).userId,
          sessionId: (actor as AdminActionContext).sessionId ?? null,
        };
  await AdminAuditService.record(tx, {
    actor: auditActor,
    module: 'pricing',
    eventType: input.eventType,
    action: input.action,
    resourceType: 'PRICING_CONFIG',
    resourceId: input.config.id,
    permissionCode: input.permissionCode ?? null,
    stepUp:
      'type' in actor && actor.type === 'SYSTEM'
        ? null
        : ((actor as AdminActionContext).stepUp ?? input.stepUp ?? null),
    reason: input.reason ?? null,
    changedFields: input.changedFields,
    before: input.before ? historySnapshot(input.before) : undefined,
    after: historySnapshot(input.config),
    makerCheckerRequestId: input.makerCheckerRequestId ?? null,
    requestId:
      input.requestId ??
      ('type' in actor && actor.type === 'SYSTEM'
        ? null
        : ((actor as AdminActionContext).requestId ?? null)),
    correlationId:
      input.correlationId ??
      ('type' in actor && actor.type === 'SYSTEM'
        ? randomUUID()
        : ((actor as AdminActionContext).correlationId ?? randomUUID())),
  });
};

const scopeWhere = (
  config: Pick<PricingConfig, 'serviceType' | 'vehicleCategory' | 'serviceAreaId'>,
) => ({
  serviceType: config.serviceType,
  vehicleCategory: config.vehicleCategory,
  serviceAreaId: config.serviceAreaId,
});

const scopeLockKey = (
  config: Pick<PricingConfig, 'serviceType' | 'vehicleCategory' | 'serviceAreaId'>,
): string =>
  `pricing-config-scope:${config.serviceType ?? '*'}:${config.vehicleCategory ?? '*'}:${config.serviceAreaId ?? '*'}`;

const lockConfigRow = async (tx: TransactionClient, id: string): Promise<void> => {
  await tx.$executeRaw`SELECT 1 FROM "pricing_configs" WHERE "id" = ${id} FOR UPDATE`;
};

const scopeLock = async (tx: TransactionClient, key: string): Promise<void> => {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
};

const activateInTx = async (
  tx: TransactionClient,
  configId: string,
  options: {
    now: Date;
    actor: AdminActionContext | { type: 'SYSTEM' };
    reason: string;
    permissionCode?: string;
    makerCheckerRequestId?: string | null;
  },
): Promise<ConfigWithCharges> => {
  await lockConfigRow(tx, configId);
  const config = await loadConfigInTx(tx, configId);
  if (config.status === 'ACTIVE' && config.effectiveFrom <= options.now) return config;
  if (config.status === 'ARCHIVED') {
    throw PricingErrors.configConflict();
  }
  if (config.effectiveUntil && config.effectiveUntil <= options.now) {
    throw PricingErrors.configEffectiveDateInvalid(
      'Cannot activate a pricing configuration whose effective period has already ended.',
    );
  }

  await scopeLock(tx, scopeLockKey(config));
  const mergingNow = config.effectiveFrom <= options.now;

  if (mergingNow) {
    const live = await tx.pricingConfig.findMany({
      where: {
        ...scopeWhere(config),
        id: { not: config.id },
        status: { in: ['ACTIVE', 'SCHEDULED'] },
      },
      include: { additionalCharges: true },
    });
    const conflicting = live.find(
      (previous) => previous.effectiveFrom.getTime() >= config.effectiveFrom.getTime(),
    );
    if (conflicting) {
      throw PricingErrors.configEffectiveDateInvalid(
        'The activation effectiveFrom must be after the effectiveFrom of the configuration it supersedes.',
      );
    }
    for (const previous of live) {
      const newEnd =
        config.effectiveFrom > previous.effectiveFrom
          ? new Date(
              Math.min(
                config.effectiveFrom.getTime(),
                previous.effectiveUntil
                  ? previous.effectiveUntil.getTime()
                  : config.effectiveFrom.getTime(),
              ),
            )
          : options.now;
      const updated = await tx.pricingConfig.update({
        where: { id: previous.id },
        data: { status: 'INACTIVE', effectiveUntil: newEnd },
        include: { additionalCharges: true },
      });
      await writeHistory(tx, updated, 'DEACTIVATED', {
        before: previous,
        changedByUserId:
          'type' in options.actor && options.actor.type === 'SYSTEM'
            ? null
            : (options.actor as AdminActionContext).userId,
        reason: `Superseded by pricing configuration ${config.name} v${config.version}`,
      });
      await writeAudit(tx, options.actor, {
        eventType: PRICING_AUDIT_EVENTS.CONFIG_DEACTIVATED,
        action: 'STATUS_CHANGE',
        config: updated,
        before: previous,
        changedFields: ['status', 'effectiveUntil'],
        permissionCode: options.permissionCode,
        reason: options.reason,
        requestId:
          'type' in options.actor && options.actor.type === 'SYSTEM'
            ? null
            : (options.actor as AdminActionContext).requestId,
      });
    }
  } else {
    const scheduled = await tx.pricingConfig.findFirst({
      where: {
        ...scopeWhere(config),
        id: { not: config.id },
        status: 'SCHEDULED',
      },
      select: { id: true },
    });
    if (scheduled) {
      throw PricingErrors.configScopeConflict(
        'Another pricing configuration is already scheduled for this scope.',
      );
    }
  }

  const nextStatus = mergingNow ? 'ACTIVE' : 'SCHEDULED';
  const updated = await tx.pricingConfig.update({
    where: { id: config.id },
    data: { status: nextStatus },
    include: { additionalCharges: true },
  });
  await writeHistory(tx, updated, mergingNow ? 'ACTIVATED' : 'SCHEDULED', {
    before: config,
    changedByUserId:
      'type' in options.actor && options.actor.type === 'SYSTEM'
        ? null
        : (options.actor as AdminActionContext).userId,
    reason: options.reason,
  });
  await writeAudit(tx, options.actor, {
    eventType: mergingNow
      ? PRICING_AUDIT_EVENTS.CONFIG_ACTIVATED
      : PRICING_AUDIT_EVENTS.CONFIG_SCHEDULED,
    action: 'STATUS_CHANGE',
    config: updated,
    before: config,
    changedFields: ['status'],
    permissionCode: options.permissionCode,
    reason: options.reason,
    makerCheckerRequestId: options.makerCheckerRequestId ?? null,
    requestId:
      'type' in options.actor && options.actor.type === 'SYSTEM'
        ? null
        : (options.actor as AdminActionContext).requestId,
  });
  return updated;
};

const listConfigs = async (query: ListPricingConfigsQuery) => {
  const where: Prisma.PricingConfigWhereInput = {
    ...(query.status ? { status: query.status } : {}),
    ...(query.vehicleCategory ? { vehicleCategory: query.vehicleCategory } : {}),
    ...(query.serviceType ? { serviceType: query.serviceType } : {}),
    ...(query.serviceAreaId ? { serviceAreaId: query.serviceAreaId } : {}),
  };
  const [rows, total] = await prisma.$transaction([
    prisma.pricingConfig.findMany({
      where,
      include: { additionalCharges: true },
      orderBy: [{ createdAt: 'desc' }, { version: 'desc' }],
      skip: (query.page - 1) * query.limit,
      take: query.limit,
    }),
    prisma.pricingConfig.count({ where }),
  ]);
  return { configs: rows, meta: buildPaginationMeta(total, query.page, query.limit) };
};

const getConfig = async (id: string) => {
  const config = await prisma.pricingConfig.findUnique({
    where: { id },
    include: {
      additionalCharges: { orderBy: { createdAt: 'asc' } },
      history: { orderBy: { createdAt: 'desc' }, take: 20 },
    },
  });
  if (!config) throw PricingErrors.configNotFound(id);
  return config;
};

const createConfig = async (actor: AdminActionContext, rawInput: CreatePricingConfigInput) => {
  const input = CreatePricingConfigSchema.parse(rawInput);
  await validateBusinessRules(input);
  const correlationId = actor.correlationId ?? randomUUID();

  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`pricing-config-name:${input.name}`}))`;
    const latest = await tx.pricingConfig.findFirst({
      where: { name: input.name },
      orderBy: { version: 'desc' },
      select: { version: true },
    });
    const version = (latest?.version ?? 0) + 1;
    const created = await tx.pricingConfig.create({
      data: {
        name: input.name,
        version,
        serviceType: input.serviceType ?? null,
        vehicleCategory: input.vehicleCategory ?? null,
        serviceAreaId: input.serviceAreaId ?? null,
        baseFare: input.baseFare,
        pricePerKm: input.pricePerKm,
        pricePerMinute: input.pricePerMinute,
        minimumFare: input.minimumFare,
        waitingChargePerMinute: input.waitingChargePerMinute,
        freeWaitingMinutes: input.freeWaitingMinutes,
        bookingFee: input.bookingFee,
        surgeMultiplier: input.surgeMultiplier,
        surgeEnabled: input.surgeEnabled,
        surgeEligibleComponents: input.surgeEligibleComponents,
        currency: input.currency,
        taxPolicy: input.taxPolicy ? asJson(input.taxPolicy) : undefined,
        status: 'DRAFT',
        effectiveFrom: input.effectiveFrom,
        effectiveUntil: input.effectiveUntil ?? null,
        createdBy: actor.userId,
        additionalCharges: {
          create: input.additionalCharges.map((charge) =>
            chargeCreateInput(charge, input.currency),
          ),
        },
      },
      include: { additionalCharges: true },
    });
    await writeHistory(tx, created, 'CREATED', {
      changedByUserId: actor.userId,
      reason: input.reason,
    });
    await writeAudit(tx, actor, {
      eventType: PRICING_AUDIT_EVENTS.CONFIG_CREATED,
      action: 'CREATE',
      config: created,
      changedFields: [
        'name',
        'version',
        'serviceType',
        'vehicleCategory',
        'serviceAreaId',
        'baseFare',
        'pricePerKm',
        'pricePerMinute',
        'minimumFare',
        'waitingChargePerMinute',
        'freeWaitingMinutes',
        'bookingFee',
        'surgeMultiplier',
        'surgeEnabled',
        'surgeEligibleComponents',
        'currency',
        'taxPolicy',
        'effectiveFrom',
        'effectiveUntil',
        'additionalCharges',
      ],
      permissionCode: 'admin:pricing-config:manage',
      reason: input.reason,
      correlationId,
    });
    return created;
  });
};

const rawInputFromConfig = (config: ConfigWithCharges): CreatePricingConfigInput => ({
  name: config.name,
  serviceType: config.serviceType,
  vehicleCategory: config.vehicleCategory,
  serviceAreaId: config.serviceAreaId,
  baseFare: config.baseFare.toNumber(),
  pricePerKm: config.pricePerKm.toNumber(),
  pricePerMinute: config.pricePerMinute.toNumber(),
  minimumFare: config.minimumFare.toNumber(),
  waitingChargePerMinute: config.waitingChargePerMinute.toNumber(),
  freeWaitingMinutes: config.freeWaitingMinutes,
  bookingFee: config.bookingFee.toNumber(),
  surgeMultiplier: config.surgeMultiplier.toNumber(),
  surgeEnabled: config.surgeEnabled,
  surgeEligibleComponents:
    config.surgeEligibleComponents as CreatePricingConfigInput['surgeEligibleComponents'],
  currency: config.currency,
  taxPolicy: (config.taxPolicy as CreatePricingConfigInput['taxPolicy']) ?? null,
  effectiveFrom: config.effectiveFrom,
  effectiveUntil: config.effectiveUntil,
  additionalCharges: config.additionalCharges
    .filter((charge) =>
      ['AIRPORT_SURCHARGE', 'SPECIAL_SERVICE_FEE', 'ADDITIONAL_STOP', 'OTHER'].includes(
        charge.chargeType,
      ),
    )
    .map((charge) => ({
      chargeType:
        charge.chargeType as CreatePricingConfigInput['additionalCharges'][number]['chargeType'],
      description: charge.description,
      amount: charge.amount.toNumber(),
      calculationMethod:
        charge.calculationMethod as CreatePricingConfigInput['additionalCharges'][number]['calculationMethod'],
      applicability: (charge.applicability as Record<string, unknown> | null) ?? null,
      effectiveFrom: charge.effectiveFrom,
      effectiveUntil: charge.effectiveUntil,
      currency: charge.currency,
      taxTreatment: charge.taxTreatment,
      evidenceRequired: charge.evidenceRequired,
      isActive: charge.isActive,
    })),
  reason: 'update',
});

const updateConfigDraft = async (
  actor: AdminActionContext,
  id: string,
  input: UpdatePricingConfigInput,
) => {
  const correlationId = actor.correlationId ?? randomUUID();
  return prisma.$transaction(async (tx) => {
    await lockConfigRow(tx, id);
    const existing = await loadConfigInTx(tx, id);
    if (existing.status !== 'DRAFT') {
      throw PricingErrors.configNotEditable();
    }
    const base = rawInputFromConfig(existing);
    const mergedRaw = { ...base };
    for (const [key, value] of Object.entries(input)) {
      if (key === 'reason' || value === undefined) continue;
      (mergedRaw as Record<string, unknown>)[key] = value;
    }
    const merged = CreatePricingConfigSchema.parse(mergedRaw);
    await validateBusinessRules(merged);

    const updated = await tx.pricingConfig.update({
      where: { id },
      data: {
        name: merged.name,
        serviceType: merged.serviceType ?? null,
        vehicleCategory: merged.vehicleCategory ?? null,
        serviceAreaId: merged.serviceAreaId ?? null,
        baseFare: merged.baseFare,
        pricePerKm: merged.pricePerKm,
        pricePerMinute: merged.pricePerMinute,
        minimumFare: merged.minimumFare,
        waitingChargePerMinute: merged.waitingChargePerMinute,
        freeWaitingMinutes: merged.freeWaitingMinutes,
        bookingFee: merged.bookingFee,
        surgeMultiplier: merged.surgeMultiplier,
        surgeEnabled: merged.surgeEnabled,
        surgeEligibleComponents: merged.surgeEligibleComponents,
        currency: merged.currency,
        taxPolicy: merged.taxPolicy ? asJson(merged.taxPolicy) : Prisma.DbNull,
        effectiveFrom: merged.effectiveFrom,
        effectiveUntil: merged.effectiveUntil ?? null,
        additionalCharges: {
          deleteMany: {},
          create: merged.additionalCharges.map((charge) =>
            chargeCreateInput(charge, merged.currency),
          ),
        },
      },
      include: { additionalCharges: true },
    });
    const changedFields = Object.keys(input).filter((key) => key !== 'reason');
    await writeHistory(tx, updated, 'UPDATED', {
      before: existing,
      changedByUserId: actor.userId,
      reason: input.reason,
    });
    await writeAudit(tx, actor, {
      eventType: PRICING_AUDIT_EVENTS.CONFIG_UPDATED,
      action: 'UPDATE',
      config: updated,
      before: existing,
      changedFields,
      permissionCode: 'admin:pricing-config:manage',
      reason: input.reason,
      correlationId,
    });
    return updated;
  });
};

const submitActivation = async (
  actor: AdminActionContext,
  id: string,
  reason: string,
  idempotencyKey?: string | null,
) => {
  const gate = ApprovalGate.evaluate({ actionType: 'PRICING_CONFIG_ACTIVATION' });
  const correlationId = actor.correlationId ?? randomUUID();
  return prisma.$transaction(async (tx) => {
    await lockConfigRow(tx, id);
    const config = await loadConfigInTx(tx, id);
    if (config.status !== 'DRAFT' && config.status !== 'INACTIVE') {
      throw config.status === 'ACTIVE'
        ? PricingErrors.configAlreadyActive()
        : PricingErrors.configConflict();
    }
    const raw = { ...rawInputFromConfig(config), reason };
    const validated = CreatePricingConfigSchema.parse(raw);
    await validateBusinessRules(validated);
    const approval = await MakerCheckerService.submit(tx, {
      actionType: 'PRICING_CONFIG_ACTIVATION',
      subjectType: 'PricingConfig',
      subjectId: config.id,
      subjectVersion: configSubjectVersion(config),
      payload: {
        pricingConfigId: config.id,
        version: config.version,
        effectiveFrom: config.effectiveFrom.toISOString(),
      },
      gate,
      reason,
      requestedBy: {
        userId: actor.userId,
        source: 'ADMIN',
        sessionId: actor.sessionId ?? null,
        stepUp: actor.stepUp ?? null,
      },
      idempotencyKey: idempotencyKey ?? null,
      requestId: actor.requestId ?? null,
      correlationId,
    });
    return { pricingConfigId: config.id, approval };
  });
};

const deactivateConfig = async (actor: AdminActionContext, id: string, reason: string) => {
  const correlationId = actor.correlationId ?? randomUUID();
  return prisma.$transaction(async (tx) => {
    await lockConfigRow(tx, id);
    const existing = await loadConfigInTx(tx, id);
    if (existing.status !== 'ACTIVE' && existing.status !== 'SCHEDULED') {
      throw PricingErrors.configConflict();
    }
    await scopeLock(tx, scopeLockKey(existing));
    if (existing.status === 'ACTIVE') {
      // Never leave a scope unpriced: estimates and Ride creation fail closed without a config.
      // Another ACTIVE config that is in effect and at least as general still covers the scope.
      const now = new Date();
      const covers = (
        value: string | null,
        field: 'serviceType' | 'vehicleCategory' | 'serviceAreaId',
      ) => (value === null ? { [field]: null } : { OR: [{ [field]: null }, { [field]: value }] });
      const replacement = await tx.pricingConfig.findFirst({
        where: {
          id: { not: existing.id },
          status: 'ACTIVE',
          effectiveFrom: { lte: now },
          AND: [
            { OR: [{ effectiveUntil: null }, { effectiveUntil: { gt: now } }] },
            covers(existing.serviceType, 'serviceType'),
            covers(existing.vehicleCategory, 'vehicleCategory'),
            covers(existing.serviceAreaId, 'serviceAreaId'),
          ],
        },
        select: { id: true },
      });
      if (!replacement) throw PricingErrors.configLastActive();
    }
    const updated = await tx.pricingConfig.update({
      where: { id },
      data: { status: 'INACTIVE' },
      include: { additionalCharges: true },
    });
    await writeHistory(tx, updated, 'DEACTIVATED', {
      before: existing,
      changedByUserId: actor.userId,
      reason,
    });
    await writeAudit(tx, actor, {
      eventType: PRICING_AUDIT_EVENTS.CONFIG_DEACTIVATED,
      action: 'STATUS_CHANGE',
      config: updated,
      before: existing,
      changedFields: ['status'],
      permissionCode: 'admin:pricing-config:manage',
      reason,
      correlationId,
    });
    return updated;
  });
};

const listHistory = async (query: ListPricingHistoryQuery) => {
  const where: Prisma.PricingHistoryWhereInput = {
    ...(query.pricingConfigId ? { pricingConfigId: query.pricingConfigId } : {}),
    ...(query.action ? { action: query.action } : {}),
  };
  const [rows, total] = await prisma.$transaction([
    prisma.pricingHistory.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (query.page - 1) * query.limit,
      take: query.limit,
      include: {
        pricingConfig: {
          select: { id: true, name: true, version: true, status: true, currency: true },
        },
      },
    }),
    prisma.pricingHistory.count({ where }),
  ]);
  return { history: rows, meta: buildPaginationMeta(total, query.page, query.limit) };
};

/** Activates due SCHEDULED configurations (Part 16 §24.2). Safe for concurrent workers. */
const activateDueScheduledConfigs = async (
  now = new Date(),
): Promise<{ activated: number; failed: number }> => {
  const due = await prisma.pricingConfig.findMany({
    where: { status: 'SCHEDULED', effectiveFrom: { lte: now } },
    orderBy: { effectiveFrom: 'asc' },
    select: { id: true },
    take: 100,
  });
  let activated = 0;
  let failed = 0;
  for (const row of due) {
    try {
      await prisma.$transaction(async (tx) => {
        await lockConfigRow(tx, row.id);
        const config = await loadConfigInTx(tx, row.id);
        if (config.status !== 'SCHEDULED' || config.effectiveFrom > now) return;
        if (config.effectiveUntil && config.effectiveUntil <= now) {
          const archived = await tx.pricingConfig.update({
            where: { id: config.id },
            data: { status: 'ARCHIVED' },
            include: { additionalCharges: true },
          });
          await writeHistory(tx, archived, 'ARCHIVED', {
            before: config,
            reason: 'Scheduled configuration effective period ended before activation',
          });
          return;
        }
        await activateInTx(tx, config.id, {
          now,
          actor: { type: 'SYSTEM' },
          reason: 'Scheduled pricing configuration activation',
        });
        activated += 1;
      });
    } catch {
      failed += 1;
    }
  }
  return { activated, failed };
};

interface PricingConfigActivationPayload {
  pricingConfigId: string;
  version: number;
  effectiveFrom: string;
}

const payloadOf = (request: MakerCheckerRequest): PricingConfigActivationPayload =>
  request.payload as unknown as PricingConfigActivationPayload;

export const pricingConfigActivationExecutor: ApprovalExecutor = {
  actionType: 'PRICING_CONFIG_ACTIVATION',
  checkerRule: 'admin:pricing-config:approve',
  makerPermissionCode: 'admin:pricing-config:approve',
  stepUpScopes: ['GLOBAL_PRICING_CONFIG_CHANGE'],

  async checkStillValid(tx, request) {
    const payload = payloadOf(request);
    const config = await tx.pricingConfig.findUnique({
      where: { id: payload.pricingConfigId },
      select: { version: true, updatedAt: true, status: true, effectiveFrom: true },
    });
    const valid =
      config &&
      (config.status === 'DRAFT' || config.status === 'INACTIVE') &&
      configSubjectVersion(config) === request.subjectVersion &&
      config.effectiveFrom.toISOString() === payload.effectiveFrom;
    if (!valid) throw approvalError('ADMIN_APPROVAL_STALE');
  },

  async onApproved(tx, request, decider) {
    const payload = payloadOf(request);
    const updated = await activateInTx(tx, payload.pricingConfigId, {
      now: new Date(),
      actor: {
        userId: decider.userId,
        role: decider.role,
        sessionId: decider.sessionId,
        requestId: request.requestId,
        correlationId: request.correlationId,
      },
      reason: request.requestReason,
      permissionCode: 'admin:pricing-config:approve',
      makerCheckerRequestId: request.id,
    });
    return {
      executionRef: {
        pricingConfigId: updated.id,
        status: updated.status,
        version: updated.version,
      },
    };
  },
};
registerApprovalExecutor(pricingConfigActivationExecutor);

export const PricingConfigService = {
  listConfigs,
  getConfig,
  createConfig,
  updateConfigDraft,
  submitActivation,
  deactivateConfig,
  listHistory,
  activateDueScheduledConfigs,
};
