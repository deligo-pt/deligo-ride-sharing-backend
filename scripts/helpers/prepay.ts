/**
 * The platform is prepaid-only: a test Ride has to be paid for before it can be dispatched,
 * assigned or started. Modules are loaded lazily, so a suite can set its environment first.
 */
import crypto from 'node:crypto';

const load = (): {
  prisma: typeof import('../../src/config/db').default;
  RidePrepaymentService: typeof import('../../src/modules/ride/ride.prepayment.service').RidePrepaymentService;
} => ({
  /* eslint-disable @typescript-eslint/no-require-imports */
  prisma: (require('../../src/config/db') as typeof import('../../src/config/db')).default,
  RidePrepaymentService: (
    require('../../src/modules/ride/ride.prepayment.service') as typeof import('../../src/modules/ride/ride.prepayment.service')
  ).RidePrepaymentService,
  /* eslint-enable @typescript-eslint/no-require-imports */
});

/** A successful card payment for the Ride, as Part 17 would have left it. */
export const recordPayment = async (rideId: string): Promise<void> => {
  const { prisma } = load();
  const ride = await prisma.ride.findUniqueOrThrow({
    where: { id: rideId },
    select: { customerId: true, estimatedFare: true },
  });
  // Skips a Ride that is already paid, also when two requests book it at once.
  await prisma.payment.createMany({
    skipDuplicates: true,
    data: {
      paymentReference: `TEST-${crypto.randomBytes(8).toString('hex')}`,
      customerId: ride.customerId,
      rideId,
      amount: ride.estimatedFare,
      status: 'SUCCEEDED',
      provider: 'MOCK',
    },
  });
};

/** What a client does after booking: pay, which starts the Driver search. */
export const payForRide = async (rideId: string): Promise<void> => {
  await recordPayment(rideId);
  await load().RidePrepaymentService.startSearchForPaidRide(rideId);
};
