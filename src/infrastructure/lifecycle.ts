import { config } from '../config';
import { log } from './monitoring/logger';

let shuttingDown = false;

/** True from the first stop signal on. Readiness turns negative, so a load balancer drains us. */
export const isShuttingDown = (): boolean => shuttingDown;

export interface ShutdownStep {
  step: string;
  run: () => Promise<unknown>;
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Stops the process in order on SIGTERM, SIGINT or a fatal error. New traffic is refused first,
 * work in progress finishes, and connections close last. A step that fails does not skip the rest.
 */
export const installGracefulShutdown = (steps: ShutdownStep[]): void => {
  const shutdown = async (reason: string, exitCode: number): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    log('info', 'process.shutdown_started', { reason });

    setTimeout(() => {
      log('error', 'process.shutdown_forced', { reason });
      process.exit(1);
    }, config.shutdown.timeoutSeconds * 1_000).unref();

    if (exitCode === 0) await wait(config.shutdown.drainSeconds * 1_000);
    let failed = false;
    for (const { step, run } of steps) {
      try {
        await run();
      } catch (err) {
        failed = true;
        log('error', 'process.shutdown_step_failed', {
          step,
          error: err instanceof Error ? err.message : 'unknown',
        });
      }
    }
    log('info', 'process.shutdown_completed', { reason });
    process.exit(failed ? 1 : exitCode);
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM', 0));
  process.on('SIGINT', () => void shutdown('SIGINT', 0));
  process.on('unhandledRejection', (reason: unknown) => {
    console.error('💥 Unhandled promise rejection:', reason);
    void shutdown('unhandledRejection', 1);
  });
  process.on('uncaughtException', (err: Error) => {
    console.error('💥 Uncaught exception:', err);
    void shutdown('uncaughtException', 1);
  });
};
