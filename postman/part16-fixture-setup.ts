/**
 * Part 16 Postman fixtures (local throwaway DB only).
 *
 * Creates authenticated sessions for the seeded Admin, Super Admin and Customer (bypassing the
 * interactive MFA/OTP UI, exactly like the automated tests do) and one completed Ride with an
 * authoritative final fare so the Part 16 Postman requests can run from a clean seed.
 *
 * Usage (local, throwaway DB + local Redis):
 *   npx ts-node --transpile-only postman/part16-fixture-setup.ts
 * Copy the printed JSON values into the Postman environment (DeliGo-TVDE-Local).
 */
import '../scripts/helpers/isolated-redis-db';
import '../scripts/helpers/local-only-env';
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import prisma from '../src/config/db';
import { config } from '../src/config';
import { PricingFinalFareService } from '../src/modules/pricing/pricing.final.service';

const sessionToken = async (user: { id: string; role: string }): Promise<string> => {
  const session = await prisma.session.create({
    data: {
      userId: user.id,
      tokenHash: crypto.randomBytes(24).toString('hex'),
      expiresAt: new Date(Date.now() + 3_600_000),
      mfaVerifiedAt: new Date(),
    },
  });
  return jwt.sign(
    {
      sub: user.id,
      role: user.role,
      sessionId: session.id,
      jti: crypto.randomUUID(),
      iatMs: Date.now(),
    },
    config.jwt.accessSecret,
    { algorithm: 'HS256', expiresIn: 600 },
  );
};

async function main(): Promise<void> {
  const [admin, superAdmin, customer] = await Promise.all([
    prisma.user.findUniqueOrThrow({ where: { email: 'admin@deligo.test' } }),
    prisma.user.findUniqueOrThrow({ where: { email: 'superadmin@deligo.test' } }),
    prisma.user.findUniqueOrThrow({
      where: { email: 'customer@deligo.test' },
      include: { customerProfile: true },
    }),
  ]);
  if (!customer.customerProfile)
    throw new Error('Seeded customer profile missing: run npm run seed:dev');
  const driver = await prisma.driverProfile.findFirst({
    where: { user: { email: 'driver.ready@deligo.test' } },
    select: { id: true },
  });
  if (!driver) throw new Error('Seeded driver profile missing: run npm run seed:dev');

  const now = new Date();
  const ride = await prisma.ride.create({
    data: {
      rideReference: `RIDE-P16-POSTMAN-${Date.now()}`,
      customerId: customer.customerProfile.id,
      driverProfileId: driver.id,
      status: 'COMPLETED',
      vehicleType: 'Sedan',
      vehicleClass: 'COMFORT',
      pickupAddress: 'Aeroporto de Lisboa',
      pickupLatitude: 38.7742,
      pickupLongitude: -9.1342,
      dropoffAddress: 'Gare do Oriente',
      dropoffLatitude: 38.7678,
      dropoffLongitude: -9.099,
      estimatedFare: 10,
      startedAt: new Date(now.getTime() - 10 * 60_000),
      completedAt: now,
    },
  });
  const fare = await PricingFinalFareService.recoverFinalFareForRide(ride.id);
  if (!fare) throw new Error('Could not calculate the fixture final fare');

  const tokens = {
    part16AdminToken: await sessionToken(admin),
    part16SuperAdminToken: await sessionToken(superAdmin),
    part16CustomerToken: await sessionToken(customer),
    part16RideId: ride.id,
    part16Run: String(Date.now()),
  };
  console.log(JSON.stringify(tokens, null, 2));
  await prisma.$disconnect();
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
