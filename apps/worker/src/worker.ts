export type Log = (entry: Record<string, unknown>) => void;

export const jsonLog: Log = (entry) => {
  process.stdout.write(`${JSON.stringify(entry)}\n`);
};

export interface Worker {
  stop(): Promise<void>;
}

/**
 * Starts the worker. Holds no handles yet; IMAP sync and queues join in later tasks.
 */
export function startWorker(log: Log = jsonLog): Worker {
  log({ msg: "worker started" });
  return {
    async stop() {
      log({ msg: "worker stopped" });
    },
  };
}
