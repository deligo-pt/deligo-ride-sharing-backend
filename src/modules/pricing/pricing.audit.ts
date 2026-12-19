import { registerAuditProjection } from '../admin/admin-audit.projection';

/** Allow-list projections for Part 16 admin audit summaries (ids/codes/amounts only). */
registerAuditProjection('PRICING_CONFIG', [
  { path: 'name', masking: 'NONE' },
  { path: 'version', masking: 'NONE' },
  { path: 'status', masking: 'NONE' },
  { path: 'serviceType', masking: 'NONE' },
  { path: 'vehicleCategory', masking: 'NONE' },
  { path: 'serviceAreaId', masking: 'NONE' },
  { path: 'currency', masking: 'NONE' },
  { path: 'baseFare', masking: 'NONE' },
  { path: 'pricePerKm', masking: 'NONE' },
  { path: 'pricePerMinute', masking: 'NONE' },
  { path: 'minimumFare', masking: 'NONE' },
  { path: 'waitingChargePerMinute', masking: 'NONE' },
  { path: 'freeWaitingMinutes', masking: 'NONE' },
  { path: 'bookingFee', masking: 'NONE' },
  { path: 'surgeEnabled', masking: 'NONE' },
  { path: 'effectiveFrom', masking: 'NONE' },
  { path: 'effectiveUntil', masking: 'NONE' },
]);

registerAuditProjection('FARE_ADJUSTMENT', [
  { path: 'rideId', masking: 'NONE' },
  { path: 'rideFareId', masking: 'NONE' },
  { path: 'adjustmentType', masking: 'NONE' },
  { path: 'originalAmount', masking: 'NONE' },
  { path: 'adjustmentAmount', masking: 'NONE' },
  { path: 'adjustedAmount', masking: 'NONE' },
  { path: 'currency', masking: 'NONE' },
  { path: 'approvalStatus', masking: 'NONE' },
]);

registerAuditProjection('RIDE_FARE', [
  { path: 'rideId', masking: 'NONE' },
  { path: 'pricingConfigId', masking: 'NONE' },
  { path: 'pricingConfigVersion', masking: 'NONE' },
  { path: 'currency', masking: 'NONE' },
  { path: 'finalPayableAmount', masking: 'NONE' },
  { path: 'calculationVersion', masking: 'NONE' },
]);
