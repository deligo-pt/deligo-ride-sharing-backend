// Part 22 §30: database, Redis, real-time, background job and reliability tests. The API and the
// worker run as real processes, and their connections go through proxies that the test can cut.
import './helpers/isolated-redis-db';
import './helpers/without-step-up';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import path from 'node:path';
import { Prisma } from '@prisma/client';
import { Queue, UnrecoverableError } from 'bullmq';
import jwt from 'jsonwebtoken';
import { io as connectSocket, type Socket } from 'socket.io-client';
import prisma from '../src/config/db';
import { config } from '../src/config';
import { registerCollectors } from '../src/infrastructure/monitoring/collectors';
import { currentContext } from '../src/infrastructure/monitoring/execution-context';
import { metricsRegistry } from '../src/infrastructure/monitoring/metrics';
import {
  DEAD_LETTER_QUEUE_NAME,
  type DeadLetterEntry,
} from '../src/infrastructure/queue/dead-letter.queue';
import { createWorker } from '../src/infrastructure/queue/worker.factory';
import { runLocationMaintenance } from '../src/modules/location/location.maintenance.service';
import { createSocketPublisher } from '../src/sockets/socket.redis';
import { restoreLostScheduledRides } from '../src/modules/ride/ride.maintenance.service';
import { bullmqConnection, rideQueue } from '../src/queues/ride.queue';
import { asDriverId } from '../src/types/identity';
import { DispatchKeys, DriverAvailabilityService, LocationService } from '../src/utils/redis';
import redis from '../src/utils/redis-client';
import { isolatedRedisDb } from './helpers/isolated-redis-db';
import { runner, sleep, until } from './helpers/runner';
import { killServices, startService, type Service } from './helpers/part22-processes';
import { purgeCancellations } from './helpers/purge-cancellations';
import { createTcpProxy } from './helpers/tcp-proxy';

const { section, test, finish } = runner();
const RUN = crypto.randomBytes(4).toString('hex');
const userIds: string[] = [];
const rideIds: string[] = [];
const sockets: Socket[] = [];

const makeUser = async (role: 'CUSTOMER' | 'DRIVER' = 'CUSTOMER') => {
  const user = await prisma.user.create({
    data: {
      email: `p22.${RUN}.${userIds.length}@deligo.test`,
      role,
      status: 'ACTIVE',
      isEmailVerified: true,
      referralCode: `P22${crypto.randomBytes(5).toString('hex')}`.toUpperCase(),
    },
  });
  userIds.push(user.id);
  const session = await prisma.session.create({
    data: {
      userId: user.id,
      tokenHash: crypto.randomBytes(24).toString('hex'),
      expiresAt: new Date(Date.now() + 3_600_000),
    },
  });
  const claims = {
    sub: user.id,
    role,
    sessionId: session.id,
    jti: crypto.randomUUID(),
    iatMs: Date.now(),
  };
  return { id: user.id, token: jwt.sign(claims, config.jwt.accessSecret, { expiresIn: '1h' }) };
};

const makeRide = async (customerUserId: string): Promise<string> => {
  const customer = await prisma.customerProfile.upsert({
    where: { userId: customerUserId },
    update: {},
    create: { userId: customerUserId },
  });
  const ride = await prisma.ride.create({
    data: {
      rideReference: `R22-${crypto.randomBytes(5).toString('hex')}`,
      customerId: customer.id,
      status: 'CANCELLED',
      vehicleType: 'Sedan',
      pickupAddress: 'A',
      pickupLatitude: 38.7,
      pickupLongitude: -9.1,
      dropoffAddress: 'B',
      dropoffLatitude: 38.8,
      dropoffLongitude: -9.2,
      estimatedFare: 10,
    },
  });
  rideIds.push(ride.id);
  return ride.id;
};

const connect = (url: string, token?: string): Socket => {
  const socket = connectSocket(url, {
    auth: token ? { token } : {},
    transports: ['websocket'],
    reconnectionDelay: 100,
    reconnectionDelayMax: 300,
    forceNew: true,
  });
  sockets.push(socket);
  return socket;
};
const next = <T>(socket: Socket, event: string, timeoutMs = 10_000): Promise<T> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no ${event} in time`)), timeoutMs);
    socket.once(event, (payload: T) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });

const databaseTests = async (): Promise<void> => {
  section('Database');

  await test('every migration is applied and none is half finished', async () => {
    const [{ applied, broken }] = await prisma.$queryRaw<{ applied: number; broken: number }[]>`
      SELECT COUNT(*) FILTER (WHERE finished_at IS NOT NULL)::int AS applied,
             COUNT(*) FILTER (WHERE finished_at IS NULL OR rolled_back_at IS NOT NULL)::int AS broken
        FROM _prisma_migrations`;
    assert.ok(applied > 20);
    assert.equal(broken, 0);
  });

  await test('a failed transaction leaves nothing behind, events included', async () => {
    const aggregateId = crypto.randomUUID();
    const work = prisma.$transaction(async (tx) => {
      await tx.outboxEvent.create({
        data: {
          eventName: 'part22.test',
          aggregateType: 'TEST',
          aggregateId,
          payload: {},
        },
      });
      throw new Error('undo');
    });
    await assert.rejects(work, /undo/);
    assert.equal(await prisma.outboxEvent.count({ where: { aggregateId } }), 0);
  });

  await test('a row cannot point to a parent that does not exist', async () => {
    await assert.rejects(
      prisma.customerProfile.create({ data: { userId: crypto.randomUUID() } }),
      (err: { code?: string }) => err.code === 'P2003',
    );
  });

  await test('of ten concurrent changes of one state, exactly one wins', async () => {
    const { id } = await makeUser();
    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        prisma.user.updateMany({
          where: { id, status: 'ACTIVE' },
          data: { status: 'SUSPENDED' },
        }),
      ),
    );
    assert.equal(
      results.reduce((sum, { count }) => sum + count, 0),
      1,
    );
  });

  await test('every lookup named in the specification starts an index', async () => {
    const rows = await prisma.$queryRaw<{ entry: string }[]>`
      SELECT t.relname || '.' || a.attname AS entry
        FROM pg_index i JOIN pg_class t ON t.oid = i.indrelid
        JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = i.indkey[0]
        JOIN pg_namespace n ON n.oid = t.relnamespace AND n.nspname = 'public'`;
    const leading = new Set(rows.map(({ entry }) => entry));
    const expected = EXPECTED_INDEXES.filter((entry) => !leading.has(entry));
    assert.deepEqual(expected, []);
  });

  await test('PostgreSQL uses the new indexes', async () => {
    const plan = (statement: Prisma.Sql): Promise<string> =>
      prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL enable_seqscan = off`;
        return JSON.stringify(await tx.$queryRaw(statement));
      });
    assert.match(
      await plan(
        Prisma.sql`EXPLAIN SELECT id FROM users WHERE role = 'ADMIN' AND status = 'ACTIVE'`,
      ),
      /users_role_status_idx/,
    );
    assert.match(
      await plan(Prisma.sql`EXPLAIN SELECT id FROM error_logs WHERE "requestId" = 'x'`),
      /error_logs_requestId_idx/,
    );
  });
};

const redisTests = async (): Promise<void> => {
  section('Redis');
  const driver = asDriverId(crypto.randomUUID());

  await test('temporary keys expire', async () => {
    await LocationService.updateDriverLocation(driver, -9.13, 38.77, { ttlSeconds: 1 });
    assert.ok((await redis.ttl(DispatchKeys.driverLocation(driver))) > 0);
    await until('the location to expire', async () => {
      return (await redis.exists(DispatchKeys.driverLocation(driver))) === 0;
    });
  });

  await test('the GEO index finds near Drivers only and drops stale members', async () => {
    const far = asDriverId(crypto.randomUUID());
    await LocationService.updateDriverLocation(driver, -9.13, 38.77);
    await LocationService.updateDriverLocation(far, -8.61, 41.15);
    const near = async (): Promise<string[]> =>
      (await LocationService.searchNearbyDrivers(-9.13, 38.77, 5)).map((entry) => entry.driverId);
    assert.deepEqual(await near(), [driver]);
    await redis.del(DispatchKeys.driverHeartbeat(driver));
    assert.deepEqual(await near(), []);
    assert.equal(await redis.zscore(DispatchKeys.geoSet, driver), null);
    await redis.del(DispatchKeys.geoSet);
  });

  await test('an empty Redis is no proof of availability, and maintenance repairs it', async () => {
    await redis.flushdb();
    assert.equal(await DriverAvailabilityService.isAvailable(driver), false);
    const result = await runLocationMaintenance();
    assert.equal(result.redisAvailable, true);
    assert.equal(result.workerErrors, 0);
  });

  await test('a due scheduled Ride whose job was lost in Redis is queued again, once', async () => {
    const rideId = await makeRide((await makeUser()).id);
    const schedule = (minutes: number) =>
      prisma.ride.update({
        where: { id: rideId },
        data: { status: 'SCHEDULED', scheduledAt: new Date(Date.now() + minutes * 60_000) },
      });
    await schedule(120);
    assert.deepEqual(await restoreLostScheduledRides(), [], 'not due yet');
    await schedule(20);
    assert.deepEqual(await restoreLostScheduledRides(), [rideId]);
    assert.deepEqual(await restoreLostScheduledRides(), []);
    assert.equal((await rideQueue.getJob(`scheduled-ride-${rideId}`))?.data.rideId, rideId);
    await prisma.ride.update({ where: { id: rideId }, data: { status: 'CANCELLED' } });
    await rideQueue.obliterate({ force: true });
  });
};

const jobTests = async (): Promise<void> => {
  section('Background jobs');
  const deadLetter = new Queue<DeadLetterEntry>(DEAD_LETTER_QUEUE_NAME, {
    connection: bullmqConnection,
  });
  const open: Array<{ close: () => Promise<void> }> = [deadLetter];
  const setUp = (label: string, processor: Parameters<typeof createWorker>[1], concurrency = 1) => {
    const name = `part22-${label}-${RUN}`;
    const queue = new Queue(name, { connection: bullmqConnection });
    const worker = createWorker(name, processor, { connection: bullmqConnection, concurrency });
    worker.on('error', () => undefined);
    open.push(worker, queue);
    return { name, queue };
  };

  await test('a failed job is retried with a growing delay, in its own correlation', async () => {
    const runs: Array<{ at: number; correlationId?: string }> = [];
    const { queue } = setUp('retry', async () => {
      runs.push({ at: Date.now(), correlationId: currentContext()?.correlationId });
      if (runs.length < 3) throw new Error('not yet');
      return 'done';
    });
    const job = await queue.add(
      'work',
      { correlationId: 'corr-retry' },
      { attempts: 3, backoff: { type: 'exponential', delay: 200 } },
    );
    await until('the job to finish', async () => (await job.getState()) === 'completed');
    assert.equal(runs.length, 3);
    assert.ok(runs[2].at - runs[1].at > runs[1].at - runs[0].at);
    assert.ok(runs.every(({ correlationId }) => correlationId === 'corr-retry'));
  });

  await test('the same job id is queued once', async () => {
    let runs = 0;
    const { queue } = setUp('idempotent', async () => {
      runs += 1;
      await sleep(100);
    });
    await Promise.all(Array.from({ length: 5 }, () => queue.add('work', {}, { jobId: 'one' })));
    await until('the queue to drain', async () => (await queue.getCompletedCount()) === 1);
    await sleep(200);
    assert.equal(runs, 1);
  });

  await test('a worker never exceeds its concurrency, and a backlog drains', async () => {
    let active = 0;
    let highest = 0;
    const { name, queue } = setUp(
      'backlog',
      async () => {
        active += 1;
        highest = Math.max(highest, active);
        await sleep(15);
        active -= 1;
      },
      3,
    );
    await queue.pause();
    await queue.addBulk(Array.from({ length: 60 }, () => ({ name: 'work', data: {} })));
    registerCollectors();
    await queue.resume();
    await until('the backlog to drain', async () => (await queue.getCompletedCount()) === 60);
    assert.equal(highest, 3);
    assert.match(
      await metricsRegistry.metrics(),
      new RegExp(`deligo_jobs_total\\{queue="${name}",outcome="completed"\\} 60`),
    );
  });

  await test('a job without retries left goes to dead letter with references only, and can be run again', async () => {
    let broken = true;
    const { name, queue } = setUp('dead', async () => {
      if (broken) throw new Error('mail to ana@example.com refused');
    });
    const job = await queue.add(
      'work',
      { rideId: 'ride-1', latitude: 38.7, correlationId: 'corr-dead' },
      { attempts: 2, backoff: 50 },
    );
    const id = `${name}-${job.id}`;
    await until('the dead-letter entry', async () => Boolean(await deadLetter.getJob(id)));
    const { data } = (await deadLetter.getJob(id))!;
    assert.deepEqual(data.payloadReference, { rideId: 'ride-1' });
    assert.deepEqual(
      [data.queueName, data.originalJobId, data.attemptsMade, data.correlationId],
      [name, job.id, 2, 'corr-dead'],
    );
    assert.doesNotMatch(JSON.stringify(data), /ana@example|38\.7/);
    assert.equal(data.recoveryStatus, 'PENDING');

    const runAgain = (): void => {
      const cli = spawnSync(
        process.execPath,
        ['-r', 'ts-node/register/transpile-only', 'src/dead-letter.ts', 'retry', id],
        { cwd: path.resolve(__dirname, '..'), env: process.env, encoding: 'utf8' },
      );
      assert.equal(cli.status, 0, cli.stderr);
    };
    runAgain();
    await until('the entry to wait again after another failure', async () => {
      const again = (await deadLetter.getJob(id))?.data;
      return again?.recoveryStatus === 'PENDING' && again.failedAt > data.failedAt;
    });

    broken = false;
    runAgain();
    await until('the retry to succeed', async () => (await job.getState()) === 'completed');
    assert.equal((await deadLetter.getJob(id))?.data.recoveryStatus, 'REQUEUED');
  });

  await test('failure counters exist before the first failure, so an alert sees it', async () => {
    const { name } = setUp('counters', async () => undefined);
    const metrics = await metricsRegistry.metrics();
    assert.ok(metrics.includes(`deligo_dead_letter_jobs_total{queue="${name}"} 0`));
    assert.ok(metrics.includes(`deligo_jobs_total{queue="${name}",outcome="failed"} 0`));
  });

  await test('a job that must not be repeated is given up on at once', async () => {
    let runs = 0;
    const { name, queue } = setUp('unrecoverable', async () => {
      runs += 1;
      throw new UnrecoverableError('the outcome at the provider is unknown');
    });
    const job = await queue.add('work', {}, { attempts: 5 });
    await until('the dead-letter entry', async () =>
      Boolean(await deadLetter.getJob(`${name}-${job.id}`)),
    );
    assert.equal(runs, 1);
  });

  await test('a job that hangs is ended after the time limit and not repeated at once', async () => {
    const worker = config.worker as { jobTimeoutMs: number };
    const original = worker.jobTimeoutMs;
    worker.jobTimeoutMs = 200;
    let runs = 0;
    const { queue } = setUp('timeout', () => {
      runs += 1;
      return new Promise(() => undefined);
    });
    const job = await queue.add('work', {}, { attempts: 3 });
    await until('the job to fail', async () => (await job.getState()) === 'failed');
    worker.jobTimeoutMs = original;
    assert.equal(runs, 1);
  });

  await test('a recurring job that fails is reported but not parked: its next run recovers it', async () => {
    let runs = 0;
    const { name, queue } = setUp('recurring', async () => {
      runs += 1;
      if (runs === 1) throw new Error('once');
    });
    await queue.add('sweep', {}, { repeat: { every: 300 } });
    await until('a good run', async () => (await queue.getCompletedCount()) >= 1);
    const parked = await deadLetter.getJobs(['waiting']);
    assert.equal(parked.filter((entry) => entry.data.queueName === name).length, 0);
  });

  for (const item of open.reverse()) await item.close();
};

const serviceTests = async (): Promise<void> => {
  section('Processes');
  const database = new URL(process.env.DATABASE_URL!);
  const cache = new URL(process.env.REDIS_URL!);
  const [databaseProxy, redisProxy] = await Promise.all([
    createTcpProxy(database.hostname, Number(database.port || 5432)),
    createTcpProxy(cache.hostname, Number(cache.port || 6379)),
  ]);
  const through = (url: URL, port: number): string => {
    const copy = new URL(url);
    copy.hostname = '127.0.0.1';
    copy.port = String(port);
    return copy.toString();
  };
  const viaProxy = {
    DATABASE_URL: through(database, databaseProxy.port),
    DIRECT_URL: through(database, databaseProxy.port),
    REDIS_URL: through(cache, redisProxy.port),
  };
  const customer = await makeUser();
  const stranger = await makeUser();
  const rideId = await makeRide(customer.id);
  const [first, second] = await Promise.all([
    startService('server', viaProxy),
    startService('server', { SHUTDOWN_DRAIN_SECONDS: '1' }),
  ]);
  const call = async (service: Service, target: string, headers: Record<string, string> = {}) => {
    const res = await fetch(`${service.url}${target}`, { headers });
    return { res, body: (await res.json()) as { code?: string; requestId?: string } };
  };

  await test('the process is alive and ready, and reports each dependency', async () => {
    assert.equal((await first.health('live')).status, 200);
    const ready = await first.health('ready');
    assert.equal(ready.status, 200);
    const report = await first.health('dependencies');
    assert.equal(report.status, 200);
    const state = Object.fromEntries(
      report.body.data.dependencies.map((entry) => [entry.dependency, entry.status]),
    );
    assert.equal(state.postgresql, 'UP');
    assert.equal(state.redis, 'UP');
    // Storage is blocked in tests and no worker runs yet: both are optional.
    assert.equal(state['object-storage'], 'DOWN');
    assert.equal(state['job-queue'], 'DEGRADED');
    assert.equal(report.body.data.status, 'degraded');
    assert.doesNotMatch(JSON.stringify(report), /localhost|127\.0\.0\.1|password/i);
  });

  await test('an error carries the request id that the logs use', async () => {
    const ids = { 'x-request-id': `req-${RUN}-0001`, 'x-correlation-id': `corr-${RUN}-1` };
    const { res, body } = await call(first, `/api/v1/rides/${rideId}?note=private`, ids);
    assert.equal(res.status, 401);
    assert.equal(body.requestId, `req-${RUN}-0001`);
    assert.equal(res.headers.get('x-correlation-id'), `corr-${RUN}-1`);
    const [entry] = first
      .events('http.request')
      .filter((line) => line.requestId === `req-${RUN}-0001`);
    assert.equal(entry.route, '/api/v1/rides/:id');
    assert.equal(entry.securityEvent, 'UNAUTHENTICATED');
    assert.doesNotMatch(JSON.stringify(entry), new RegExp(`${rideId}|private`));

    const refused = await call(first, `/api/v1/admin/rides/${rideId}`, {
      authorization: `Bearer ${customer.token}`,
    });
    assert.equal(refused.res.status, 403);
    const [denied] = first
      .events('http.request')
      .filter((line) => line.requestId === refused.body.requestId);
    assert.deepEqual([denied.securityEvent, denied.userId], ['ACCESS_DENIED', customer.id]);
  });

  await test('metrics cover the measured systems and are not on the public port', async () => {
    const metrics = await first.metrics();
    for (const name of [
      'http_requests_total',
      'http_request_duration_seconds_bucket',
      'db_connections',
      'db_query_duration_seconds_bucket',
      'redis_memory_bytes',
      'redis_latency_seconds',
      'queue_jobs',
      'jobs_total',
      'socket_connections',
      'dispatch_assignment_duration_seconds_bucket',
      'payment_counter',
      'provider_available',
      'process_cpu_seconds_total',
      'process_resident_memory_bytes',
    ]) {
      assert.ok(metrics.includes(`deligo_${name}`), name);
    }
    assert.match(metrics, /route="\/api\/v1\/rides\/:id",status="401"/);
    assert.equal((await call(first, '/metrics')).res.status, 404);
  });

  section('Real-time');
  const mine = connect(first.url, customer.token);
  const elsewhere = connect(second.url, customer.token);

  await test('a socket without a valid token is refused', async () => {
    for (const token of [undefined, 'nonsense']) {
      const socket = connect(first.url, token);
      assert.match((await next<Error>(socket, 'connect_error')).message, /authentication failed/);
      socket.close();
    }
    for (const socket of [mine, elsewhere]) {
      if (!socket.connected) await next(socket, 'connect');
    }
  });

  await test('only its participants may join the room of a ride', async () => {
    const other = connect(first.url, stranger.token);
    await next(other, 'connect');
    const refused = next<{ message: string }>(other, 'error');
    other.emit('join_ride', { rideId });
    assert.match((await refused).message, /not allowed/);
    const joined = next<{ room: string }>(mine, 'room_joined');
    mine.emit('join_ride', { rideId });
    assert.equal((await joined).room, `ride_${rideId}`);
    other.close();
  });

  const publisher = createSocketPublisher();
  await test('an event raised by another process reaches the user on every instance', async () => {
    await sleep(300);
    const received = [mine, elsewhere].map((socket) =>
      next<{ n: number }>(socket, 'part22', 5_000),
    );
    (publisher.io as unknown as { to: (room: string) => { emit: (e: string, p: object) => void } })
      .to(`user_${customer.id}`)
      .emit('part22', { n: 1 });
    assert.deepEqual(await Promise.all(received), [{ n: 1 }, { n: 1 }]);
  });

  section('Outages');
  const degraded = async (service: string): Promise<void> => {
    await until(`${service} to be reported down`, async () => {
      const { status, body } = await first.health('ready');
      const entry = body.data.dependencies.find(({ dependency }) => dependency === service);
      return status === 503 && entry?.status === 'DOWN' && body.code === 'SERVICE_NOT_READY';
    });
    assert.equal((await first.health('live')).status, 200);
    assert.equal((await second.health('ready')).status, 200);
  };
  const recovered = (): Promise<void> =>
    until('readiness to return', async () => (await first.health('ready')).status === 200);
  /** The last value would hide the outage from Prometheus. */
  const reported = async (metric: string, expected: boolean): Promise<void> =>
    until(
      `${metric} to be ${expected ? 'reported' : 'left out'}`,
      async () => new RegExp(`^deligo_${metric}[ {]`, 'm').test(await first.metrics()) === expected,
    );

  await test('without Redis the instance is not ready, records its refusals and recovers by itself', async () => {
    redisProxy.cut();
    await degraded('redis');
    const { res, body } = await call(first, `/api/v1/rides/${rideId}`, {
      authorization: `Bearer ${customer.token}`,
      'x-request-id': `req-${RUN}-0002`,
    });
    assert.ok(res.status >= 500, `answered ${res.status}`);
    await reported('redis_memory_bytes', false);
    redisProxy.restore();
    await recovered();
    await reported('redis_memory_bytes', true);
    assert.equal(body.requestId, `req-${RUN}-0002`);
    assert.ok(await prisma.errorLog.findFirst({ where: { requestId: body.requestId } }));
  });

  await test('without PostgreSQL the instance is not ready, hides the reason, then recovers', async () => {
    databaseProxy.cut();
    await degraded('postgresql');
    const { res, body } = await call(first, `/api/v1/rides/${rideId}`, {
      authorization: `Bearer ${customer.token}`,
    });
    assert.ok(res.status >= 500, `answered ${res.status}`);
    // Outside production the answer also has a stack.
    assert.doesNotMatch(JSON.stringify({ ...body, stack: undefined }), /ECONN|prisma|postgres/i);
    await reported('db_connections', false);
    databaseProxy.restore();
    await recovered();
    await reported('db_connections', true);
    const after = await call(first, `/api/v1/rides/${rideId}`, {
      authorization: `Bearer ${customer.token}`,
    });
    assert.equal(after.res.status, 200);
  });

  section('Shutdown and restart');

  await test('a stopping instance drains first: not ready, still serving, then a clean exit', async () => {
    const disconnected = next<string>(elsewhere, 'disconnect');
    second.signal('SIGTERM');
    await until('readiness to turn negative', async () => {
      return (await second.health('ready')).status === 503;
    });
    assert.equal((await second.health('live')).status, 200);
    assert.equal(await second.exited, 0, second.logs().slice(-1_500));
    await disconnected;
    assert.equal(second.events('process.shutdown_completed').length, 1);
    assert.equal(second.events('process.shutdown_step_failed').length, 0);
  });

  await test('after a restart a client reconnects and reads the current state again', async () => {
    const port = new URL(second.url).port;
    const third = await startService('server', { PORT: port });
    if (!elsewhere.connected) await next(elsewhere, 'connect', 15_000);
    const { res } = await call({ ...third, url: second.url }, `/api/v1/rides/${rideId}`, {
      authorization: `Bearer ${customer.token}`,
    });
    assert.equal(res.status, 200);
    third.signal('SIGTERM');
    assert.equal(await third.exited, 0);
  });

  await test('a worker that starts works off waiting events, keeps their correlation and stops cleanly', async () => {
    const { id } = await prisma.outboxEvent.create({
      data: {
        eventName: 'part22.test',
        aggregateType: 'TEST',
        aggregateId: RUN,
        payload: {},
        correlationId: `corr-${RUN}-outbox`,
      },
    });
    const worker = await startService('worker', { TRACING_ENABLED: 'true' });
    await until('the event to be delivered', async () => {
      const row = await prisma.outboxEvent.findUnique({ where: { id } });
      return row?.status === 'PUBLISHED';
    });
    assert.ok(
      worker.events('trace.span').some(({ span, correlationId }) => {
        return span === 'event.consume' && correlationId === `corr-${RUN}-outbox`;
      }),
    );
    await until('the workers to be visible', async () => {
      const { body } = await first.health('dependencies');
      return body.data.dependencies.some(
        ({ dependency, status }) => dependency === 'job-queue' && status === 'UP',
      );
    });
    assert.equal((await worker.health('ready')).status, 200);
    worker.signal('SIGTERM');
    assert.equal(await worker.exited, 0, worker.logs().slice(-1_500));
  });

  await publisher.close();
  databaseProxy.close();
  redisProxy.close();
};

/** Part 22 §7, as table and leading column. */
const EXPECTED_INDEXES = [
  'users.email',
  'users.phone',
  'users.role',
  'customer_profiles.userId',
  'driver_profiles.userId',
  'tvde_operators.userId',
  'operator_members.tvdeOperatorId',
  'operator_members.userId',
  'driver_operator_associations.driverProfileId',
  'driver_operator_associations.tvdeOperatorId',
  'vehicles.tvdeOperatorId',
  'driver_vehicle_assignments.driverProfileId',
  'driver_vehicle_assignments.vehicleId',
  'rides.customerId',
  'rides.driverProfileId',
  'rides.status',
  'rides.createdAt',
  'payments.rideId',
  'wallet_transactions.transactionReference',
  'driver_earnings.earningStatus',
  'operator_settlements.settlementStatus',
];

const main = async (): Promise<void> => {
  assert.notEqual(isolatedRedisDb, 0, 'this suite clears its Redis database');
  await redis.flushdb();
  await databaseTests();
  await redisTests();
  await jobTests();
  await serviceTests();
};

main()
  .catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  })
  .then(async () => {
    for (const socket of sockets) socket.close();
    killServices();
    await prisma.outboxEvent.deleteMany({ where: { eventName: 'part22.test' } });
    await purgeCancellations(prisma, rideIds);
    await prisma.ride.deleteMany({ where: { customerProfile: { userId: { in: userIds } } } });
    await prisma.errorLog.deleteMany({ where: { requestId: { startsWith: `req-${RUN}` } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await redis.flushdb();
  })
  .catch((err: unknown) => {
    console.error('Cleanup failed:', err);
    process.exitCode = 1;
  })
  .finally(() => process.exit(process.exitCode || finish()));
