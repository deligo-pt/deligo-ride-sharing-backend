import { ConfigProvider } from '../settings/config.provider';

/** The Driver-Operator association rules (Part 6), read through ConfigProvider. */
export const AssociationConfig = {
  allowDriverInitiated: () =>
    ConfigProvider.getBoolean('associations.driver_initiation.enabled'),
  requireTerminationConfirmation: () =>
    ConfigProvider.getBoolean('associations.termination.confirmation_required'),
  requireContractOnActivation: () =>
    ConfigProvider.getBoolean('associations.contract.required_on_activation'),
};
