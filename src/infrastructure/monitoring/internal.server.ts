import http from 'node:http';
import express from 'express';
import type { Server } from 'socket.io';
import { config } from '../../config';
import { healthRouter } from '../health/health.route';
import { registerCollectors } from './collectors';
import { metricsRegistry, startProcessMetrics } from './metrics';

export interface InternalServer {
  port: number;
  close: () => Promise<void>;
}

/**
 * A second listener for Prometheus and container probes, kept off the public port. Closed unless
 * INTERNAL_PORT is set. The worker has no other port, so this is also how its health is checked.
 */
export const startInternalServer = async (
  service: string,
  io?: Pick<Server, 'engine'>,
): Promise<InternalServer | null> => {
  const { port, host } = config.internal;
  if (port === 0) return null;
  startProcessMetrics(service);
  registerCollectors(io);

  const app = express().disable('x-powered-by');
  app.use('/health', healthRouter);
  app.get('/metrics', async (_req, res) => {
    res.type(metricsRegistry.contentType).send(await metricsRegistry.metrics());
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  console.info(`   Internal    : http://${host}:${port}/metrics`);
  return {
    port,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
};
