import 'dotenv/config'; // Must be the VERY FIRST import to load .env
import Redis from 'ioredis';
import prisma from './config/db';
import { config } from './config';
import { rideWorker } from './queues/ride.worker';
import { startExpiryReminderWorkers } from './queues/expiry-reminder.worker';
import { scheduleVehicleExpirySweep } from './queues/vehicle-expiry.queue';
import { vehicleExpiryWorker } from './queues/vehicle-expiry.worker';
import { startReferralSweepWorker } from './queues/referral-sweep.worker';
import { startEligibilitySweepWorker } from './queues/eligibility-sweep.worker';
import { startRideMaintenanceWorker } from './queues/ride-maintenance.worker';
import { startDispatchMaintenanceWorker } from './queues/dispatch-maintenance.worker';
import { startOutboxRelayWorker } from './queues/outbox-relay.worker';
import { startApprovalExpiryWorker } from './queues/approval-expiry.worker';
import { startLocationMaintenanceWorker } from './queues/location-maintenance.worker';
import { startLocationHistoryWorker } from './queues/location-history.worker';
import { startPricingMaintenanceWorker } from './queues/pricing-maintenance.worker';
import { startPaymentMaintenanceWorker } from './queues/payment-maintenance.worker';
import { startWalletMaintenanceWorker } from './queues/wallet-maintenance.worker';
import { startDriverEarningsMaintenanceWorker } from './queues/driver-earnings-maintenance.worker';
import { startOperatorFinanceMaintenanceWorker } from './queues/operator-finance-maintenance.worker';
import { startCancellationRefundMaintenanceWorker } from './queues/cancellation-refund-maintenance.worker';
import { registerDomainEventTransports } from './modules/dispatch/dispatch.outbox.runtime';
import { initializeSettings } from './modules/settings/settings.startup';
import { NotificationService } from './modules/notification/notification.service';
import { createSocketPublisher } from './sockets/socket.redis';

async function bootstrapWorker(): Promise<void> {
  console.info('🛠️  Starting Deligo Dedicated BullMQ Worker Service...');

  // ── 1. Verify database connectivity ─────────────────────────────────────────
  try {
    await prisma.$connect();
    console.info('✅ Database connection established (Worker)');
  } catch (err) {
    console.error('❌ Failed to connect to the database (Worker):', err);
    process.exit(1);
  }

  await initializeSettings(config.isProduction);

  // ── 2. Verify Redis connectivity ───────────────────────────────────────────
  const redisProbe = new Redis(config.redis.url, {
    maxRetriesPerRequest: 3,
    lazyConnect: false,
  });

  try {
    await redisProbe.ping();
    console.info('✅ Redis connection verified (Worker)');
    await redisProbe.quit();
  } catch (err) {
    console.error('❌ Failed to connect to Redis (Worker):', err);
    process.exit(1);
  }

  try {
    await scheduleVehicleExpirySweep();
    console.info('🗓️ Vehicle expiry sweep scheduled');
  } catch (err) {
    console.error('⚠️ Could not schedule the vehicle expiry sweep:', err);
  }

  console.info('🚀 BullMQ Worker Service is active and listening for scheduled jobs');

  // Offers, expiries, withdrawals and ride status updates raised by a job reach the clients
  // connected to the API through Redis. Set before any worker starts.
  const socketPublisher = createSocketPublisher();
  NotificationService.setIo(socketPublisher.io);

  registerDomainEventTransports();

  const expiryReminders = await startExpiryReminderWorkers();
  const referralSweep = await startReferralSweepWorker();
  const eligibilitySweep = await startEligibilitySweepWorker();
  const rideMaintenance = await startRideMaintenanceWorker();
  const dispatchMaintenance = await startDispatchMaintenanceWorker();
  const outboxRelay = await startOutboxRelayWorker();
  const approvalExpiry = await startApprovalExpiryWorker();
  const locationMaintenance = await startLocationMaintenanceWorker();
  const locationHistory = await startLocationHistoryWorker();
  const pricingMaintenance = await startPricingMaintenanceWorker();
  const paymentMaintenance = await startPaymentMaintenanceWorker();
  const walletMaintenance = await startWalletMaintenanceWorker();
  const driverEarningsMaintenance = await startDriverEarningsMaintenanceWorker();
  const operatorFinanceMaintenance = await startOperatorFinanceMaintenanceWorker();
  const cancellationRefundMaintenance = await startCancellationRefundMaintenanceWorker();

  // ── 3. Graceful Shutdown ───────────────────────────────────────────────────
  const shutdown = async (signal: string): Promise<void> => {
    console.info(`\n🛑 Received ${signal}. Shutting down worker gracefully...`);

    try {
      await rideWorker.close();
      await expiryReminders?.close();
      await referralSweep.close();
      await eligibilitySweep.close();
      await rideMaintenance.close();
      await dispatchMaintenance.close();
      await outboxRelay.close();
      await approvalExpiry.close();
      await locationMaintenance.close();
      await locationHistory.close();
      await pricingMaintenance.close();
      await paymentMaintenance.close();
      await walletMaintenance.close();
      await driverEarningsMaintenance.close();
      await operatorFinanceMaintenance.close();
      await cancellationRefundMaintenance.close();
      await vehicleExpiryWorker.close();
      console.info('   BullMQ worker closed');
      await socketPublisher.close();
      await prisma.$disconnect();
      console.info('   Database disconnected');
      console.info('✅ Worker shutdown complete');
      process.exit(0);
    } catch (err) {
      console.error('   Error during worker shutdown cleanup:', err);
      process.exit(1);
    }
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  // ── 4. Unhandled rejection / exception handlers ────────────────────────────
  process.on('unhandledRejection', (reason: unknown) => {
    console.error('💥 Unhandled Promise Rejection in Worker:', reason);
    void shutdown('unhandledRejection');
  });

  process.on('uncaughtException', (err: Error) => {
    console.error('💥 Uncaught Exception in Worker:', err);
    void shutdown('uncaughtException');
  });
}

void bootstrapWorker();
