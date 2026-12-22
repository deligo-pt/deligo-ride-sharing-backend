import { config } from '../../../config';
import { PayoutErrors } from '../payout.errors';
import { mockPayoutGateway } from './mock-payout.gateway';
import type { PayoutGateway } from './payout.gateway';

/**
 * No provider with verified outbound transfers has been approved yet (§2.5, §14.2). The Part 17
 * payment gateways are deliberately not listed: collecting money does not imply paying it out.
 */
const gateways: Record<string, PayoutGateway> = config.isProduction
  ? {}
  : { MOCK: mockPayoutGateway };

export const getPayoutGateway = (provider: string): PayoutGateway => {
  const gateway = gateways[provider.toUpperCase()];
  if (!gateway) throw PayoutErrors.providerUnavailable();
  return gateway;
};
