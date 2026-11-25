import { startHealthServer } from "./health.js";

export type Log = (entry: Record<string, unknown>) => void;

export const jsonLog: Log = (entry) => {
  process.stdout.write(`${JSON.stringify(entry)}\n`);
};

export interface Worker {
  /** Port of the health server. */
  healthPort: number;
  stop(): Promise<void>;
}

export interface WorkerOptions {
  log?: Log;
  /** Health server port; `DT_WORKER_HEALTH_PORT` or 3002 by default, 0 picks a free port. */
  healthPort?: number;
  healthHost?: string;
}

/**
 * Starts the worker. Holds only the health server yet; IMAP sync and queues join in later tasks.
 */
export async function startWorker(options: WorkerOptions = {}): Promise<Worker> {
  const log = options.log ?? jsonLog;
  const port = options.healthPort ?? Number(process.env.DT_WORKER_HEALTH_PORT ?? 3002);
  const health = await startHealthServer(port, new Date(), options.healthHost);
  log({ msg: "worker started", healthPort: health.port });
  return {
    healthPort: health.port,
    async stop() {
      await health.close();
      log({ msg: "worker stopped" });
    },
  };
}
