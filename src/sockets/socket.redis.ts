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

const channelKey = (): string => `socket.io#${redis.options.db ?? 0}`;

export const attachRedisAdapter = (io: Pick<SocketIoServer, 'adapter'>): (() => Promise<void>) => {
  const publisher = redis.duplicate();
  const subscriber = redis.duplicate({ maxRetriesPerRequest: null });
  for (const client of [publisher, subscriber]) {
    client.on('error', (err: Error) => console.error('[SOCKET] Redis adapter error:', err.message));
  }
  io.adapter(createAdapter(publisher, subscriber, { key: channelKey() }));

  return async () => {
    await Promise.allSettled([publisher.quit(), subscriber.quit()]);
  };
};

export const createSocketPublisher = (): { io: PublisherServer; close: () => Promise<void> } => {
  const io: PublisherServer = new SocketIoServer();
  const close = attachRedisAdapter(io);
  return { io, close };
};
