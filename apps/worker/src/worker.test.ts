import { describe, expect, it } from "vitest";
import { startWorker } from "./worker.js";

describe("worker", () => {
  it("logs start and stop as structured entries", async () => {
    const entries: Record<string, unknown>[] = [];
    const worker = startWorker((e) => entries.push(e));
    await worker.stop();
    expect(entries).toEqual([{ msg: "worker started" }, { msg: "worker stopped" }]);
  });
});
