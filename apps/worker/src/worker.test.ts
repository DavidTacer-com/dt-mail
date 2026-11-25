import { createServer } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { healthPortFromEnv, startWorker, type Worker } from "./worker.js";

const sha = "0123456789abcdef0123456789abcdef01234567";
let worker: Worker | undefined;

afterEach(async () => {
  delete process.env.DT_GIT_SHA;
  await worker?.stop().catch(() => undefined);
  worker = undefined;
});

function start(entries: Record<string, unknown>[] = []): Promise<Worker> {
  return startWorker({ log: (e) => entries.push(e), healthPort: 0, healthHost: "127.0.0.1" });
}

describe("healthPortFromEnv", () => {
  it.each([undefined, "", "  "])("defaults to 3002 for %j", (value) => {
    expect(healthPortFromEnv(value)).toBe(3002);
  });
  it.each([["1", 1], ["3002", 3002], ["65535", 65535]])("accepts %s", (value, port) => {
    expect(healthPortFromEnv(value)).toBe(port);
  });
  it.each(["0", "65536", "-1", "abc", "3002x", "1.5"])("rejects %j", (value) => {
    expect(() => healthPortFromEnv(value)).toThrow(/DT_WORKER_HEALTH_PORT/);
  });
});

describe("worker", () => {
  it("logs start and stop as structured entries", async () => {
    const entries: Record<string, unknown>[] = [];
    const w = await start(entries);
    await w.stop();
    expect(entries).toEqual([{ msg: "worker started", healthPort: w.healthPort }, { msg: "worker stopped" }]);
  });

  it("answers GET /healthz with the health shape and the image SHA", async () => {
    process.env.DT_GIT_SHA = sha;
    worker = await start();
    const res = await fetch(`http://127.0.0.1:${worker.healthPort}/healthz`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toMatchObject({ status: "ok", service: "worker", sha });
  });

  it.each(["/", "/health", "/healthz/extra", "/healthz?x=1"])("answers 404 on %s", async (path) => {
    worker = await start();
    const res = await fetch(`http://127.0.0.1:${worker.healthPort}${path}`);
    expect(res.status).toBe(404);
  });

  it("answers 404 to POST /healthz", async () => {
    worker = await start();
    const res = await fetch(`http://127.0.0.1:${worker.healthPort}/healthz`, { method: "POST" });
    expect(res.status).toBe(404);
  });

  it("frees the health port after stop()", async () => {
    const w = await start();
    const port = w.healthPort;
    await w.stop();
    await new Promise<void>((resolve, reject) => {
      const probe = createServer();
      probe.once("error", reject);
      probe.listen(port, "127.0.0.1", () => probe.close(() => resolve()));
    });
  });
});
