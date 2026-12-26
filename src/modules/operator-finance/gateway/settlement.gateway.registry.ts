import { config } from '../../../config';
import { createMockTransferGateway } from '../../payout/gateway/mock-payout.gateway';
import type { PayoutGateway } from '../../payout/gateway/payout.gateway';
import { OperatorFinanceErrors } from '../operator-finance.errors';

/**
 * The transfer contract is the one of Part 19. No provider with verified transfers to Operators has
 * been approved yet (§16.2, §16.3), so only the offline mock exists, and never in production.
 */
export const MOCK_SETTLEMENT_SIGNATURE_HEADER = 'x-mock-settlement-signature';

export const mockSettlementGateway = createMockTransferGateway(
  MOCK_SETTLEMENT_SIGNATURE_HEADER,
  () => config.operatorSettlements.webhookSecret,
);

const gateways: Record<string, PayoutGateway> = config.isProduction
  ? {}
  : { MOCK: mockSettlementGateway };

export const getSettlementGateway = (provider: string): PayoutGateway => {
  const gateway = gateways[provider];
  if (!gateway) throw OperatorFinanceErrors.providerUnavailable();
  return gateway;
};
