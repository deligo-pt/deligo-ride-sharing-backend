/**
 * End-to-end ride billing: estimate -> request with WELCOME20 -> complete -> check the final fare.
 *
 * Needs a LOCAL database and Redis, NODE_ENV=development and `pnpm run seed:dev`.
 * Run with `pnpm run test:ride`. It removes the customer and rides it creates.
 */
import { network } from './helpers/local-only-env';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { createApp } from '../src/app';
import prisma from '../src/config/db';
import { redis } from '../src/utils/redis';
import { payForRide } from './helpers/prepay';

const AIRPORT = { lat: 38.7742, lng: -9.1342 };
const ORIENTE = { lat: 38.7678, lng: -9.099 };
const ROUTE = {
  pickupLat: AIRPORT.lat,
  pickupLng: AIRPORT.lng,
  dropoffLat: ORIENTE.lat,
  dropoffLng: ORIENTE.lng,
};
const TRIP = { actualDistanceKm: 10, actualDurationMinutes: 20 };
const PROMO_CODE = 'WELCOME20';

const round2 = (n: number): number => Math.round(n * 100) / 100;
const step = (message: string): void => {
  process.stdout.write(`✅ ${message}\n`);
};

interface ApiResult {
  status: number;
  body: { code?: string; message?: string; data?: any };
}

async function run(): Promise<void> {
  const server = http.createServer(createApp());
  await new Promise<void>((resolve) => server.listen(0, () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;

  const call = async (
    method: string,
    path: string,
    token?: string,
    body?: unknown,
  ): Promise<ApiResult> => {
    const limiterKeys = await redis.keys('rl:*');
    if (limiterKeys.length > 0) await redis.del(...limiterKeys);

    const response = await fetch(`http://127.0.0.1:${port}/api/v1${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, body: (await response.json()) as ApiResult['body'] };
  };

  const ok = (result: ApiResult, label: string): any => {
    assert.ok(result.status < 300, `${label}: HTTP ${result.status} ${result.body.message}`);
    return result.body.data;
  };

  const signInWithDevOtp = async (email: string): Promise<string> => {
    await redis.del(`otp:cooldown:${email}`, `otp:hourly:${email}`);
    const session = ok(
      await call('POST', '/auth/customer/request-otp', undefined, { email }),
      'request-otp',
    );
    const login = ok(
      await call('POST', '/auth/customer/verify-otp', undefined, {
        authSessionId: session.authSessionId,
        email,
        otp: '123456',
      }),
      'verify-otp',
    );
    return login.tokens.accessToken;
  };

  const customerEmail = `billing.${crypto.randomBytes(4).toString('hex')}@deligo.test`;
  const driverEmail = 'driver.ready@deligo.test';
  let driverTotalRides: number | null = null;

  try {
    const promo = await prisma.promoCode.findUnique({ where: { code: PROMO_CODE } });
    const rule = await prisma.pricingRule.findUnique({ where: { vehicleType: 'Sedan' } });
    const pricingConfig = await prisma.pricingConfig.findUnique({
      where: { name_version: { name: 'baseline-sedan', version: 1 } },
    });
    const driver = await prisma.user.findUnique({
      where: { email: driverEmail },
      include: { driverProfile: true },
    });
    assert.ok(
      promo && rule && pricingConfig && driver?.driverProfile,
      'Seed data missing: run pnpm run seed:dev',
    );
    assert.ok(
      driver.driverProfile.isAvailable,
      `${driverEmail} is not available: finish or cancel its active ride first`,
    );
    driverTotalRides = driver.driverProfile.totalRides;
    const usesBefore = promo.currentUses;

    await signInWithDevOtp('customer@deligo.test');
    step('customer@deligo.test signed in with the development OTP');
    const customer = await signInWithDevOtp(customerEmail);

    // A reserved test phone, so that completing the ride also exercises the receipt SMS.
    const reservedPhones = [3, 4, 5, 6, 7, 8, 9].map((n) => `+35191000000${n}`);
    const takenPhones = await prisma.user.findMany({
      where: { phone: { in: reservedPhones } },
      select: { phone: true },
    });
    const freePhone = reservedPhones.find((p) => !takenPhones.some((u) => u.phone === p));
    assert.ok(freePhone, 'No free reserved test phone (+351910000003 to +351910000009)');
    await prisma.user.update({ where: { email: customerEmail }, data: { phone: freePhone } });
    const driverToken = ok(
      await call('POST', '/auth/driver/login', undefined, {
        email: driverEmail,
        password: 'Driver@123',
      }),
      'driver login',
    ).tokens.accessToken;
    ok(await call('PATCH', '/rides/location', driverToken, AIRPORT), 'driver location');
    step('fresh test customer and the seeded ready driver signed in');

    const estimateBody = { ...ROUTE, vehicleType: 'Sedan', promoCode: PROMO_CODE };
    const [quote] = ok(await call('POST', '/rides/estimate', customer, estimateBody), 'estimate');
    assert.equal(quote.zoneSurchargeTotal, 7.5, 'both Lisbon zones should apply');
    assert.equal(quote.promoCode, PROMO_CODE);
    assert.ok(quote.discountAmount > 0 && quote.discountAmount <= 5);
    step(
      `estimate ${quote.grandTotal} (zones +${quote.zoneSurchargeTotal}, promo -${quote.discountAmount})`,
    );

    const rideBody = {
      ...ROUTE,
      pickupAddress: 'Aeroporto de Lisboa',
      dropoffAddress: 'Gare do Oriente',
      vehicleType: 'Sedan',
      vehicleCategory: 'COMFORT',
      estimatedFare: quote.grandTotal,
      promoCode: PROMO_CODE,
    };
    const { ride } = ok(await call('POST', '/rides/request', customer, rideBody), 'request ride');

    await payForRide(ride.id);
    const requested = await prisma.ride.findUniqueOrThrow({ where: { id: ride.id } });
    assert.equal(requested.promoCodeId, promo.id);
    assert.equal(Number(requested.promoDiscount), quote.discountAmount);
    assert.deepEqual(requested.zoneSurcharges, quote.zoneSurcharges);
    assert.equal(await prisma.promoUsage.count({ where: { rideId: ride.id } }), 1);
    const claimed = await prisma.promoCode.findUniqueOrThrow({ where: { id: promo.id } });
    assert.equal(claimed.currentUses, usesBefore + 1);
    step('ride stored the zones and promo, and recorded one redemption');

    ok(await call('PATCH', `/rides/${ride.id}/accept`, driverToken), 'accept');
    for (const status of ['DRIVER_ARRIVED', 'IN_PROGRESS']) {
      ok(await call('PATCH', `/rides/${ride.id}/status`, driverToken, { status }), status);
    }
    // Part 16 final fare uses verified Part 15 tracking and authoritative Ride timestamps.
    const startedAt = new Date(Date.now() - (TRIP.actualDurationMinutes * 60_000 - 2_000));
    await prisma.ride.update({ where: { id: ride.id }, data: { startedAt } });
    const deltaLat = TRIP.actualDistanceKm / 111.195;
    const acceptedRide = await prisma.ride.findUniqueOrThrow({ where: { id: ride.id } });
    for (let index = 0; index <= 28; index += 1) {
      const recordedAt = new Date(startedAt.getTime() + index * 40_000);
      await prisma.driverLocationHistory.create({
        data: {
          driverProfileId: acceptedRide.driverProfileId!,
          rideId: ride.id,
          latitude: AIRPORT.lat + (deltaLat * index) / 28,
          longitude: AIRPORT.lng,
          accuracy: 10,
          recordedAt,
          receivedAt: recordedAt,
          sequence: index + 1,
          source: 'GPS',
          dedupeKey: `billing:verified:${ride.id}:${index}`,
        },
      });
    }
    const completion = ok(
      await call('PATCH', `/rides/${ride.id}/status`, driverToken, {
        status: 'COMPLETED',
        ...TRIP,
      }),
      'complete',
    );

    // Worked out here from the stored configuration, independently of the pricing service:
    // metered -> minimum fare -> booking fee/zones -> discount -> tax (Part 16 §14.2 order).
    const metered = round2(
      round2(rule.baseFare) +
        round2(TRIP.actualDistanceKm * rule.perKmRate) +
        round2(TRIP.actualDurationMinutes * rule.perMinRate),
    );
    const minimumFare = Number(pricingConfig.minimumFare);
    const afterMinimum = Math.max(metered, minimumFare);
    const beforeDiscount = round2(afterMinimum + Number(pricingConfig.bookingFee) + 7.5);
    const discount = Math.min(round2(beforeDiscount * 0.2), 5);
    const tax = round2(beforeDiscount * 0.05);
    const expectedFinal = round2(beforeDiscount - discount + tax);

    const completed = await prisma.ride.findUniqueOrThrow({ where: { id: ride.id } });
    assert.equal(Number(completed.finalFare), expectedFinal, 'final fare');
    assert.equal(completion.fareBreakdown.zoneSurchargeTotal, 7.5);
    assert.equal(completion.fareBreakdown.discountAmount, discount);
    assert.equal(Number(completed.promoDiscount), discount);
    assert.ok(
      completion.fareBreakdown.components && completion.fareBreakdown.components.length > 0,
    );
    const usage = await prisma.promoUsage.findFirstOrThrow({ where: { rideId: ride.id } });
    assert.equal(usage.discountApplied, discount);
    step(
      `final fare ${expectedFinal} = ${beforeDiscount} (includes 7.50 zones) - ${discount} promo + ${tax} tax`,
    );

    const [second] = ok(await call('POST', '/rides/estimate', customer, estimateBody), 'estimate');
    assert.equal(second.discountAmount, 0);
    assert.equal(second.promoCode, null);
    const validation = await call('POST', '/promotions/validate', customer, {
      code: PROMO_CODE,
      estimatedFare: second.grandTotal,
    });
    assert.equal(validation.body.message, 'You have already used this promo code');
    const reuse = await call('POST', '/rides/request', customer, {
      ...rideBody,
      estimatedFare: second.grandTotal,
    });
    assert.equal(reuse.body.message, 'You have already used this promo code');
    step('a second use is refused by estimate, validate and ride request');

    // Receipts are sent in the background; give them a moment before checking.
    await new Promise((resolve) => setTimeout(resolve, 1000));
    assert.equal(network.blockedPosts, 0, 'an SMS provider call was attempted for a test number');
    step('no SMS provider call was attempted');
  } finally {
    const user = await prisma.user.findUnique({
      where: { email: customerEmail },
      include: { customerProfile: true },
    });
    if (user) {
      for (const usage of await prisma.promoUsage.findMany({ where: { userId: user.id } })) {
        await prisma.promoUsage.delete({ where: { id: usage.id } });
        await prisma.promoCode.updateMany({
          where: { id: usage.promoCodeId, currentUses: { gt: 0 } },
          data: { currentUses: { decrement: 1 } },
        });
      }
      if (user.customerProfile) {
        await prisma.payment.deleteMany({ where: { customerId: user.customerProfile.id } });
        await prisma.ride.deleteMany({ where: { customerId: user.customerProfile.id } });
      }
      await prisma.user.delete({ where: { id: user.id } });
    }
    if (driverTotalRides !== null) {
      await prisma.driverProfile.updateMany({
        where: { user: { email: driverEmail } },
        data: { totalRides: driverTotalRides, isAvailable: true },
      });
    }
    server.close();
    await prisma.$disconnect();
    redis.disconnect();
  }
}

run()
  .then(() => {
    process.stdout.write('\n🎉 Ride billing end-to-end test passed\n');
    process.exit(0);
  })
  .catch((err: unknown) => {
    console.error('\n❌ Ride billing test failed:', err);
    process.exit(1);
  });
