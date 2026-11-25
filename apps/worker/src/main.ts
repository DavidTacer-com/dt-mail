import { startWorker } from "./worker.js";

const worker = startWorker();

// Keep the process alive until a signal arrives; later tasks replace this with real work.
const keepAlive = setInterval(() => undefined, 60_000);

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => {
    clearInterval(keepAlive);
    void worker.stop();
  });
}
