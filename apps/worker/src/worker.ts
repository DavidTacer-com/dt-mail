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

/** `DT_WORKER_HEALTH_PORT`: unset or empty → 3002; otherwise an integer 1–65535, anything else throws. */
export function healthPortFromEnv(value: string | undefined): number {
  if (value === undefined || value.trim() === "") return 3002;
  const port = Number(value);
  if (!/^\d+$/.test(value.trim()) || port < 1 || port > 65535) {
    throw new Error(`DT_WORKER_HEALTH_PORT must be a port number 1-65535, got "${value}"`);
  }
  return port;
}

/**
 * Starts the worker. Holds only the health server yet; IMAP sync and queues join in later tasks.
 */
export async function startWorker(options: WorkerOptions = {}): Promise<Worker> {
  const log = options.log ?? jsonLog;
  const port = options.healthPort ?? healthPortFromEnv(process.env.DT_WORKER_HEALTH_PORT);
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
