/**
 * The Postman runners serve the API in-process without the BullMQ workers, so nothing would deliver
 * domain events. A prepaid Ride starts its driver search from the payment event.
 */
export const startLocalOutboxRelay = (): (() => void) => {
  /* eslint-disable @typescript-eslint/no-require-imports -- the app must load after the test env */
  const { registerDomainEventSubscribers } =
    require('../../src/modules/events/subscribers') as typeof import('../../src/modules/events/subscribers');
  const { relayOutboxEvents } =
    require('../../src/modules/events/outbox.relay') as typeof import('../../src/modules/events/outbox.relay');
  /* eslint-enable @typescript-eslint/no-require-imports */

  registerDomainEventSubscribers();
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    void relayOutboxEvents()
      .catch((err) => console.warn('Outbox relay failed:', err))
      .finally(() => {
        running = false;
      });
  }, 500);
  return () => clearInterval(timer);
};
