import 'dotenv/config'; // Must be the VERY FIRST import to load .env
import prisma from './config/db';
import { config } from './config';
import { installGracefulShutdown, type ShutdownStep } from './infrastructure/lifecycle';
import { startInternalServer } from './infrastructure/monitoring/internal.server';
import { installStructuredConsole, log } from './infrastructure/monitoring/logger';
import { withStartupLock } from './infrastructure/startup-lock';
import { startAllWorkers } from './queues';
import { registerDomainEventTransports } from './modules/dispatch/dispatch.outbox.runtime';
import { initializeSettings } from './modules/settings/settings.startup';
import { NotificationService } from './modules/notification/notification.service';
import { createSocketPublisher } from './sockets/socket.redis';
import redis from './utils/redis-client';

async function bootstrapWorker(): Promise<void> {
  installStructuredConsole('worker');
  console.info('🛠️  Starting Deligo Dedicated BullMQ Worker Service...');

  // ── 1. Verify database and Redis connectivity ──────────────────────────────
  try {
    await prisma.$connect();
    console.info('✅ Database connection established (Worker)');
  } catch (err) {
    console.error('❌ Failed to connect to the database (Worker):', err);
    process.exit(1);
  }

  await withStartupLock(() => initializeSettings(config.isProduction));

  try {
    await redis.ping();
    console.info('✅ Redis connection verified (Worker)');
  } catch (err) {
    console.error('❌ Failed to connect to Redis (Worker):', err);
    process.exit(1);
  }

  // ── 2. Workers ─────────────────────────────────────────────────────────────
  // Offers, expiries, withdrawals and ride status updates raised by a job reach the clients
  // connected to the API through Redis. Set before any worker starts.
  const socketPublisher = createSocketPublisher();
  NotificationService.setIo(socketPublisher.io);

  registerDomainEventTransports();
  const workers = await startAllWorkers();
  const internal = await startInternalServer('worker');

  // ── 3. Graceful Shutdown ───────────────────────────────────────────────────
  const steps: ShutdownStep[] = [
    { step: 'workers', run: () => workers.close() },
    { step: 'internal', run: async () => internal?.close() },
    { step: 'sockets', run: () => socketPublisher.close() },
    { step: 'redis', run: () => redis.quit() },
    { step: 'database', run: () => prisma.$disconnect() },
  ];
  installGracefulShutdown(steps);

  log('info', 'process.started', { release: config.release, pid: process.pid });
  console.info('🚀 BullMQ Worker Service is active and listening for scheduled jobs');
}

void bootstrapWorker();
