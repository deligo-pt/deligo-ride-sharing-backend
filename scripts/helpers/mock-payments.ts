/**
 * The ride folders pay for their Rides, so no real payment provider may be called. Import this before
 * anything from `src`: the config is read when it is first loaded.
 */
process.env.PAYMENT_DEFAULT_PROVIDER = 'MOCK';
