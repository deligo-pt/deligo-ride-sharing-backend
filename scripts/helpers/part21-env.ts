/** Part 21 flags default to off; the suites turn them on for their own process only. */
import './part20-env';

Object.assign(process.env, {
  PAYMENT_DEFAULT_PROVIDER: 'MOCK',
  WALLET_PAYMENT_ENABLED: 'true',
  WALLET_SPLIT_PAYMENT_ENABLED: 'true',
  WALLET_MAX_BALANCE: '1000',
  CANCELLATION_FEES_ENABLED: 'true',
  CANCELLATION_COMPENSATION_ENABLED: 'true',
  REFUND_COMPLETED_RIDE_REQUESTS_ENABLED: 'true',
  NO_SHOW_CUSTOMER_ENABLED: 'true',
  NO_SHOW_DRIVER_ENABLED: 'true',
  NO_SHOW_DRIVER_DETECTION_ENABLED: 'true',
  NO_SHOW_DISPUTES_ENABLED: 'true',
});
