import 'dotenv/config';
import http from 'http';
import type { Worker } from 'bullmq';

import { createApp } from './app';
import prisma from './config/db';
import { config } from './config';
import { NotificationService } from './modules/notification/notification.service';
import { initSocketServer } from './sockets';
import { rideWorker } from './queues/ride.worker';
import { startExpiryReminderWorkers } from './queues/expiry-reminder.worker';
import type { ExpiryReminderRuntime } from './queues/expiry-reminder.runtime';
import { scheduleVehicleExpirySweep } from './queues/vehicle-expiry.queue';
import { vehicleExpiryWorker } from './queues/vehicle-expiry.worker';
import { startReferralSweepWorker } from './queues/referral-sweep.worker';
import { startEligibilitySweepWorker } from './queues/eligibility-sweep.worker';
import { startRideMaintenanceWorker } from './queues/ride-maintenance.worker';
import { startDispatchMaintenanceWorker } from './queues/dispatch-maintenance.worker';
import { registerDomainEventTransports } from './modules/dispatch/dispatch.outbox.runtime';
import { ensureRustFSBucketExists } from './utils/rustfs.util';
import { ensurePrivateBucketExists } from './utils/private-storage.util';
import { seedSuperAdmin } from './seed/superadmin';
import { initializeAdminAccessControl } from './modules/admin/admin-access-control.startup';
import { initializeSettings } from './modules/settings/settings.startup';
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

// Server Entry Point

async function bootstrap(): Promise<void> {
  // 1. Verify database connectivity
  try {
    await prisma.$connect();
    console.info('✅ Database connection established');
  } catch (err) {
    console.error('❌ Failed to connect to the database:', err);
    process.exit(1);
  }

  // 2. Ensure object storage bucket exists
  await ensureRustFSBucketExists();
  await ensurePrivateBucketExists();

  // 3. Admin access control: register the permission catalogue, refuse to start on an unregistered
  //    or unclassified admin permission code, make sure the audit partitions exist.
  await initializeAdminAccessControl(prisma, { strict: config.isProduction });

  // 3a. Platform settings: create missing rows and refuse to run production without a critical value.
  await initializeSettings(config.isProduction);

  // 3b. Seed Super Admin
  await seedSuperAdmin(prisma, config);

  // 4. Create Express app and HTTP server
  const app = createApp();
  const server = http.createServer(app);

  // 5. Initialize Socket.io
  const io = initSocketServer(server);
  NotificationService.setIo(io);

  // 6. Initialize durable outbox transports and embedded worker if enabled
  registerDomainEventTransports();
  let activeWorker: Worker | null = null;
  let expiryReminders: ExpiryReminderRuntime | null = null;
  let referralSweep: { close: () => Promise<void> } | null = null;
  let eligibilitySweep: { close: () => Promise<void> } | null = null;
  let rideMaintenance: { close: () => Promise<void> } | null = null;
  let dispatchMaintenance: { close: () => Promise<void> } | null = null;
  let outboxRelay: { close: () => Promise<void> } | null = null;
  let approvalExpiry: { close: () => Promise<void> } | null = null;
  let locationMaintenance: { close: () => Promise<void> } | null = null;
  let locationHistory: { close: () => Promise<void> } | null = null;
  let pricingMaintenance: { close: () => Promise<void> } | null = null;
  let paymentMaintenance: { close: () => Promise<void> } | null = null;
  let walletMaintenance: { close: () => Promise<void> } | null = null;
  let driverEarningsMaintenance: { close: () => Promise<void> } | null = null;
  let operatorFinanceMaintenance: { close: () => Promise<void> } | null = null;
  let cancellationRefundMaintenance: { close: () => Promise<void> } | null = null;

  if (config.worker.embedded) {
    activeWorker = rideWorker;
    console.info('⚙️ Embedded BullMQ worker initialized in server process');
    expiryReminders = await startExpiryReminderWorkers();
    referralSweep = await startReferralSweepWorker();
    eligibilitySweep = await startEligibilitySweepWorker();
    rideMaintenance = await startRideMaintenanceWorker();
    dispatchMaintenance = await startDispatchMaintenanceWorker();
    outboxRelay = await startOutboxRelayWorker();
    approvalExpiry = await startApprovalExpiryWorker();
    locationMaintenance = await startLocationMaintenanceWorker();
    locationHistory = await startLocationHistoryWorker();
    pricingMaintenance = await startPricingMaintenanceWorker();
    paymentMaintenance = await startPaymentMaintenanceWorker();
    walletMaintenance = await startWalletMaintenanceWorker();
    driverEarningsMaintenance = await startDriverEarningsMaintenanceWorker();
    operatorFinanceMaintenance = await startOperatorFinanceMaintenanceWorker();
    cancellationRefundMaintenance = await startCancellationRefundMaintenanceWorker();
    await scheduleVehicleExpirySweep();
    // The vehicle-expiry worker is a module-level Worker that starts on import; this reference
    // keeps it alive and exposes it to the shutdown path.
    void vehicleExpiryWorker;
  } else {
    console.info('ℹ️ Embedded BullMQ workers disabled (ENABLE_WORKER=false)');
  }

  // 7. Start HTTP server
  server.listen(config.port, () => {
    console.info(`🚀 Server running on http://localhost:${config.port}`);
    console.info(`   Environment : ${config.env}`);
    console.info(`   Health      : http://localhost:${config.port}/health`);
    console.info(`   API         : http://localhost:${config.port}/api/v1`);
    console.info(`   WebSocket   : ws://localhost:${config.port}`);
  });

  // 8. Graceful Shutdown
  const shutdown = (signal: string): void => {
    console.info(`\n🛑 Received ${signal}. Shutting down gracefully...`);

    const cleanup = async (): Promise<void> => {
      try {
        await expiryReminders?.close();
        await referralSweep?.close();
        await eligibilitySweep?.close();
        await rideMaintenance?.close();
        await dispatchMaintenance?.close();
        await outboxRelay?.close();
        await approvalExpiry?.close();
        await locationMaintenance?.close();
        await locationHistory?.close();
        await pricingMaintenance?.close();
        await paymentMaintenance?.close();
        await walletMaintenance?.close();
        await driverEarningsMaintenance?.close();
        await operatorFinanceMaintenance?.close();
        await cancellationRefundMaintenance?.close();
        await vehicleExpiryWorker.close();
        if (activeWorker) {
          await activeWorker.close();
          console.info('   BullMQ worker closed');
        }

        await prisma.$disconnect();
        console.info('   Database disconnected');
      } catch (err) {
        console.error('   Error during shutdown cleanup:', err);
      }

      console.info('✅ Shutdown complete');
      process.exit(0);
    };

    server.close(() => {
      console.info('   HTTP server closed');
      void cleanup();
    });

    setTimeout(() => {
      console.error('⚠️ Force shutdown after timeout');
      process.exit(1);
    }, 10_000);
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  // 9. Unhandled errors
  process.on('unhandledRejection', (reason: unknown) => {
    console.error('💥 Unhandled Promise Rejection:', reason);
    shutdown('unhandledRejection');
  });

  process.on('uncaughtException', (err: Error) => {
    console.error('💥 Uncaught Exception:', err);
    shutdown('uncaughtException');
  });
}

void bootstrap();
