import 'dotenv/config';
import http from 'http';

import { createApp } from './app';
import prisma from './config/db';
import { config } from './config';
import { installGracefulShutdown, type ShutdownStep } from './infrastructure/lifecycle';
import { startInternalServer } from './infrastructure/monitoring/internal.server';
import { installStructuredConsole, log } from './infrastructure/monitoring/logger';
import { withStartupLock } from './infrastructure/startup-lock';
import { NotificationService } from './modules/notification/notification.service';
import { initSocketServer } from './sockets';
import { startAllWorkers } from './queues';
import { registerDomainEventTransports } from './modules/dispatch/dispatch.outbox.runtime';
import { ensureRustFSBucketExists } from './utils/rustfs.util';
import { ensurePrivateBucketExists } from './utils/private-storage.util';
import redis from './utils/redis-client';
import { seedSuperAdmin } from './seed/superadmin';
import { initializeAdminAccessControl } from './modules/admin/admin-access-control.startup';
import { initializeSettings } from './modules/settings/settings.startup';

// Server Entry Point

async function bootstrap(): Promise<void> {
  installStructuredConsole('api');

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

  // 3. Startup data, one instance at a time:
  //    - register the admin permission catalogue, refuse an unregistered or unclassified code and
  //      make sure the audit partitions exist;
  //    - create missing platform settings and refuse to run production without a critical value;
  //    - seed the Super Admin.
  await withStartupLock(async () => {
    await initializeAdminAccessControl(prisma, { strict: config.isProduction });
    await initializeSettings(config.isProduction);
    await seedSuperAdmin(prisma, config);
  });

  // 4. Create Express app and HTTP server. Keep-alive must outlast the idle timeout of the load
  //    balancer, or it reuses a connection that was just closed.
  const { requestTimeoutMs, keepAliveTimeoutMs, maxConnections } = config.http;
  const server = http.createServer(createApp());
  server.requestTimeout = requestTimeoutMs;
  server.keepAliveTimeout = keepAliveTimeoutMs;
  server.headersTimeout = Math.min(keepAliveTimeoutMs + 1_000, requestTimeoutMs);
  if (maxConnections > 0) server.maxConnections = maxConnections;

  // 5. Initialize Socket.io
  const io = initSocketServer(server);
  NotificationService.setIo(io);

  // 6. Initialize durable outbox transports and embedded workers if enabled
  registerDomainEventTransports();
  const workers = config.worker.embedded ? await startAllWorkers() : null;
  console.info(
    workers
      ? '⚙️ Embedded BullMQ workers started in the server process'
      : 'ℹ️ Embedded BullMQ workers disabled (ENABLE_WORKER=false)',
  );
  const internal = await startInternalServer('api', io);

  // 7. Graceful shutdown. Closing Socket.io also closes the HTTP server: it stops new connections,
  //    disconnects the sockets and waits for the requests in progress.
  const steps: ShutdownStep[] = [
    { step: 'http', run: () => io.close() },
    { step: 'workers', run: async () => workers?.close() },
    { step: 'internal', run: async () => internal?.close() },
    { step: 'redis', run: () => redis.quit() },
    { step: 'database', run: () => prisma.$disconnect() },
  ];
  installGracefulShutdown(steps);

  // 8. Start HTTP server
  server.listen(config.port, () => {
    log('info', 'process.started', {
      release: config.release,
      port: config.port,
      pid: process.pid,
    });
    console.info(`🚀 Server running on http://localhost:${config.port}`);
    console.info(`   Environment : ${config.appEnv} (NODE_ENV=${config.env})`);
    console.info(`   Health      : http://localhost:${config.port}/health`);
    console.info(`   API         : http://localhost:${config.port}/api/v1`);
    console.info(`   WebSocket   : ws://localhost:${config.port}`);
  });
}

void bootstrap();
