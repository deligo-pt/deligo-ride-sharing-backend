import prisma from '../../config/db';
import { getPaymentGateway } from './gateway/payment.gateway.registry';

/**
 * Before a session is expired, the intent the app may still confirm is closed at the provider, so
 * no charge can arrive afterwards. False when that could not be done: leave the Payment open.
 */
export const closeClientIntent = async (paymentId: string): Promise<boolean> => {
  const payment = await prisma.payment.findUnique({
    where: { id: paymentId },
    select: { provider: true, providerIntentId: true, providerSessionId: true },
  });
  if (!payment?.providerIntentId || payment.providerSessionId) return true;
  const gateway = getPaymentGateway(payment.provider);
  if (!gateway.expireIntent) return true;
  return (await gateway.expireIntent(payment.providerIntentId)).ok;
};
