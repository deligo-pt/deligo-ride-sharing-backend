import type { PaymentMethodKind, UserRole } from '@prisma/client';
import prisma from '../../config/db';
import { config } from '../../config';
import { PaymentErrors } from './payment.errors';
import { PAYMENT_LEGACY_METHOD_BY_TYPE } from './payment.constant';
import { getPaymentGateway } from './gateway/payment.gateway.registry';
import { presentSavedMethod } from './payment.service';
import { ensureProviderCustomer } from './provider-customer.service';
import type { PaymentActor, PaymentSavedMethodView } from './payment.interface';
import type { CreatePaymentMethodDto } from './payment.validation';

const USER_ROLES = new Set<string>([
  'CUSTOMER',
  'DRIVER',
  'TVDE_OPERATOR',
  'FLEET_MANAGER',
  'ADMIN',
  'SUPER_ADMIN',
]);

const resolveCustomerId = async (userId: string): Promise<string> => {
  const profile = await prisma.customerProfile.findUnique({
    where: { userId },
    select: { id: true, accountStatus: true },
  });
  if (!profile || profile.accountStatus === 'DELETED_ANONYMIZED') {
    throw PaymentErrors.customerInvalid();
  }
  return profile.id;
};

const listPaymentMethods = async (userId: string): Promise<PaymentSavedMethodView[]> => {
  const customerId = await resolveCustomerId(userId);
  const methods = await prisma.paymentMethod.findMany({
    where: { customerId, status: { not: 'REMOVED' } },
    orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
  });
  return methods.map(presentSavedMethod);
};

const registerPaymentMethod = async (
  userId: string,
  dto: CreatePaymentMethodDto,
  _actor?: PaymentActor,
): Promise<{ method: PaymentSavedMethodView; replayed: boolean }> => {
  const customerId = await resolveCustomerId(userId);
  const provider = config.payment.defaultProvider.trim().toUpperCase();
  const gateway = getPaymentGateway(provider);
  if (!gateway.capabilities.retrievePaymentMethod) {
    throw PaymentErrors.capabilityUnsupported('saved payment methods');
  }
  const verification = await gateway.retrievePaymentMethod({
    providerMethodId: dto.providerMethodId,
  });
  if (!verification.ok) {
    if (verification.error.code === 'CAPABILITY_UNSUPPORTED') {
      throw PaymentErrors.capabilityUnsupported('saved payment methods');
    }
    throw PaymentErrors.methodInvalid(
      'The provider payment method reference is invalid or expired.',
    );
  }
  if (verification.data.status && verification.data.status.toUpperCase() !== 'ACTIVE') {
    throw PaymentErrors.methodInactive();
  }

  if (gateway.attachPaymentMethod) {
    const known = await prisma.paymentMethod.findUnique({
      where: {
        provider_providerMethodId: { provider, providerMethodId: dto.providerMethodId },
      },
    });
    if (known && known.customerId !== customerId) throw PaymentErrors.methodAlreadyRegistered();
    const customer = await ensureProviderCustomer(customerId, gateway);
    if (!customer.ok || !customer.data) throw PaymentErrors.providerUnavailable();
    const owner = verification.data.providerCustomerId;
    if (!owner) {
      const attached = await gateway.attachPaymentMethod({
        providerMethodId: dto.providerMethodId,
        providerCustomerId: customer.data,
      });
      if (!attached.ok) {
        throw PaymentErrors.methodInvalid('The payment method could not be saved.');
      }
    } else if (owner !== customer.data && !known) {
      // Saved under someone else's provider customer.
      throw PaymentErrors.methodInvalid('The payment method belongs to another customer.');
    }
  }

  const result = await prisma.$transaction(async (tx) => {
    const existing = await tx.paymentMethod.findUnique({
      where: {
        provider_providerMethodId: {
          provider,
          providerMethodId: dto.providerMethodId,
        },
      },
    });
    const activeCount = await tx.paymentMethod.count({
      where: { customerId, status: 'ACTIVE' },
    });
    const shouldBeDefault = dto.isDefault === true || activeCount === 0;

    if (existing) {
      if (existing.customerId !== customerId) {
        throw PaymentErrors.methodAlreadyRegistered();
      }
      if (existing.status === 'ACTIVE') {
        return { method: existing, replayed: true };
      }
      if (shouldBeDefault) {
        await tx.paymentMethod.updateMany({
          where: { customerId, isDefault: true, id: { not: existing.id } },
          data: { isDefault: false },
        });
      }
      const reactivated = await tx.paymentMethod.update({
        where: { id: existing.id },
        data: {
          status: 'ACTIVE',
          type: dto.type,
          brand: dto.brand ?? verification.data.brand ?? existing.brand,
          lastFourDigits:
            dto.lastFourDigits ?? verification.data.lastFourDigits ?? existing.lastFourDigits,
          expiryMonth: dto.expiryMonth ?? verification.data.expiryMonth ?? existing.expiryMonth,
          expiryYear: dto.expiryYear ?? verification.data.expiryYear ?? existing.expiryYear,
          isDefault: shouldBeDefault,
        },
      });
      return { method: reactivated, replayed: false };
    }

    if (shouldBeDefault) {
      await tx.paymentMethod.updateMany({
        where: { customerId, isDefault: true },
        data: { isDefault: false },
      });
    }
    const method = await tx.paymentMethod.create({
      data: {
        customerId,
        provider,
        providerMethodId: dto.providerMethodId,
        type: dto.type,
        brand: dto.brand ?? verification.data.brand ?? null,
        lastFourDigits: dto.lastFourDigits ?? verification.data.lastFourDigits ?? null,
        expiryMonth: dto.expiryMonth ?? verification.data.expiryMonth ?? null,
        expiryYear: dto.expiryYear ?? verification.data.expiryYear ?? null,
        isDefault: shouldBeDefault,
        status: 'ACTIVE',
      },
    });
    return { method, replayed: false };
  });

  return {
    method: presentSavedMethod(result.method),
    replayed: result.replayed,
  };
};

const removePaymentMethod = async (
  userId: string,
  methodId: string,
  actor?: PaymentActor,
): Promise<PaymentSavedMethodView> => {
  const customerId = await resolveCustomerId(userId);
  const method = await prisma.paymentMethod.findUnique({ where: { id: methodId } });
  if (!method || method.customerId !== customerId) throw PaymentErrors.methodNotFound();
  if (method.status === 'REMOVED') return presentSavedMethod(method);

  const gateway = getPaymentGateway(method.provider);
  if (!gateway.capabilities.deactivatePaymentMethod) {
    throw PaymentErrors.capabilityUnsupported('deactivatePaymentMethod');
  }
  const deactivation = await gateway.deactivatePaymentMethod({
    providerMethodId: method.providerMethodId,
  });
  if (!deactivation.ok) {
    if (deactivation.error.code === 'CAPABILITY_UNSUPPORTED') {
      throw PaymentErrors.capabilityUnsupported('deactivatePaymentMethod');
    }
    throw PaymentErrors.gatewayFailure(deactivation.error.code, deactivation.error.message);
  }

  const updated = await prisma.$transaction(async (tx) => {
    const fresh = await tx.paymentMethod.findUniqueOrThrow({ where: { id: methodId } });
    const removed = await tx.paymentMethod.update({
      where: { id: methodId },
      data: { status: 'REMOVED', isDefault: false },
    });
    const actorRole = actor?.role && USER_ROLES.has(actor.role) ? (actor.role as UserRole) : null;
    await tx.auditLog.create({
      data: {
        actorId: actor?.userId ?? userId,
        actorRole,
        action: 'PAYMENT_METHOD_REMOVED',
        resourceType: 'PAYMENT_METHOD',
        resourceId: removed.id,
        description: 'Saved payment method removed',
        metadata: {
          customerId: fresh.customerId,
          provider: fresh.provider,
          type: fresh.type,
        },
      },
    });
    return removed;
  });
  return presentSavedMethod(updated);
};

const legacyMethodKindForType = (type: string): PaymentMethodKind =>
  PAYMENT_LEGACY_METHOD_BY_TYPE[type] ?? 'CARD';

export const PaymentMethodService = {
  listPaymentMethods,
  registerPaymentMethod,
  removePaymentMethod,
  legacyMethodKindForType,
};
