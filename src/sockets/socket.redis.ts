import { createAdapter } from '@socket.io/redis-adapter';
import { Server as SocketIoServer } from 'socket.io';
import redis from '../utils/redis-client';
import type { ClientToServerEvents, ServerToClientEvents, SocketData } from './socket.types';

type PublisherServer = SocketIoServer<
  ClientToServerEvents,
  ServerToClientEvents,
  Record<string, never>,
  SocketData
>;

/**
 * Cross-process Socket.IO. Every process that emits (the API instances and the worker) joins the
 * same Redis pub/sub channels, so an emit, an acknowledgement or a disconnect reaches the sockets
 * held by any API instance.
 */

// Redis pub/sub ignores the database number, so it is part of the channel name.
const channelKey = (): string => `socket.io#${redis.options.db ?? 0}`;

/** Joins `io` to the cluster. The returned function leaves it and closes both connections. */
export const attachRedisAdapter = (io: Pick<SocketIoServer, 'adapter'>): (() => Promise<void>) => {
  const publisher = redis.duplicate();
  // Subscriptions must survive an outage: never give up on a queued command.
  const subscriber = redis.duplicate({ maxRetriesPerRequest: null });
  for (const client of [publisher, subscriber]) {
    client.on('error', (err: Error) => console.error('[SOCKET] Redis adapter error:', err.message));
  }
  io.adapter(createAdapter(publisher, subscriber, { key: channelKey() }));

  return async () => {
    await Promise.allSettled([publisher.quit(), subscriber.quit()]);
  };
};

/**
 * An emit-only server for a process that accepts no connections (the worker). It has no HTTP server
 * and no clients of its own: everything it emits is delivered by the API instances.
 */
export const createSocketPublisher = (): { io: PublisherServer; close: () => Promise<void> } => {
  const io: PublisherServer = new SocketIoServer();
  const close = attachRedisAdapter(io);
  return { io, close };
};
