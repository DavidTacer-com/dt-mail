import { startWorker } from "./worker.js";

const worker = await startWorker();

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => {
    void worker.stop();
  });
}
