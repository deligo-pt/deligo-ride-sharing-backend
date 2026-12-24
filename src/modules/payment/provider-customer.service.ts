import prisma from '../../config/db';
import { gatewayOk, type GatewayResult, type PaymentGateway } from './gateway/payment.gateway';
import { PaymentErrors } from './payment.errors';

/**
 * One provider customer per Customer, kept on the profile, so that every saved card, SetupIntent
 * and PaymentIntent belongs to the same place. Null for a provider that has no customers.
 */
export const ensureProviderCustomer = async (
  customerId: string,
  gateway: PaymentGateway,
): Promise<GatewayResult<string | null>> => {
  if (!gateway.ensureCustomer) return gatewayOk(null);
  const profile = await prisma.customerProfile.findUnique({
    where: { id: customerId },
    select: { stripeCustomerId: true },
  });
  if (!profile) throw PaymentErrors.customerInvalid();
  const result = await gateway.ensureCustomer({
    customerId,
    providerCustomerId: profile.stripeCustomerId,
  });
  if (!result.ok) return result;
  const { providerCustomerId } = result.data;
  if (providerCustomerId === profile.stripeCustomerId) return gatewayOk(providerCustomerId);
  // Conditional, so two parallel requests end up with the same stored customer.
  await prisma.customerProfile.updateMany({
    where: { id: customerId, stripeCustomerId: profile.stripeCustomerId },
    data: { stripeCustomerId: providerCustomerId },
  });
  const stored = await prisma.customerProfile.findUniqueOrThrow({
    where: { id: customerId },
    select: { stripeCustomerId: true },
  });
  return gatewayOk(stored.stripeCustomerId);
};
