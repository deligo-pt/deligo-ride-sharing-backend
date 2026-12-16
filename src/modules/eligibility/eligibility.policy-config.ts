import { config } from '../../config';
import { ConfigProvider } from '../settings/config.provider';

/**
 * Eligibility switches (Part 9), read through ConfigProvider.
 *
 * Production forces the document and licence requirements on, whatever is stored: a setting cannot
 * weaken a compliance rule there. `requireApprovedOperator` stays an environment value because its
 * only other setting is the local test bypass.
 */
export const loadOperatorLicenceExpiryRequired = async (): Promise<boolean> =>
  config.isProduction ||
  (await ConfigProvider.getBoolean('eligibility.operator_licence_expiry.required'));

export const loadEligibilityPolicyDefaults = async () => {
  const [vehicleDocuments, vehicleDocumentExpiry, operatorLicenceExpiry] = await Promise.all([
    ConfigProvider.getBoolean('eligibility.vehicle_documents.required'),
    ConfigProvider.getBoolean('eligibility.vehicle_document_expiry.required'),
    loadOperatorLicenceExpiryRequired(),
  ]);
  return {
    requireApprovedOperator: config.dispatch.requireApprovedOperator,
    requireVehicleDocuments: config.isProduction || vehicleDocuments,
    requireVehicleDocumentExpiry: config.isProduction || vehicleDocumentExpiry,
    requireOperatorLicenceExpiry: operatorLicenceExpiry,
  };
};
