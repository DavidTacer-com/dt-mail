import { afterEach, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";
import { createTestApp } from "../test-app.test-util.js";

const SHA = "0123456789abcdef0123456789abcdef01234567";
let app: INestApplication | undefined;
afterEach(async () => {
  delete process.env.DT_GIT_SHA;
  await app?.close();
  app = undefined;
});

describe("GET /api/v1/health", () => {
  it("answers 200 with the image SHA, db ok and no caching", async () => {
    process.env.DT_GIT_SHA = SHA;
    const t = await createTestApp();
    app = t.app;
    const res = await fetch(`${t.url}/api/v1/health`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ status: "ok", service: "api", sha: SHA, checks: { db: "ok" } });
    expect(Number.isNaN(Date.parse(String(body.startedAt)))).toBe(false);
  });

  it("answers 503 degraded without error text when the database ping fails", async () => {
    const t = await createTestApp({ ping: () => Promise.reject(new Error("connect ECONNREFUSED 10.0.0.1:5432")) });
    app = t.app;
    const res = await fetch(`${t.url}/api/v1/health`);
    expect(res.status).toBe(503);
    const text = await res.text();
    expect(JSON.parse(text)).toMatchObject({ status: "degraded", checks: { db: "fail" } });
    expect(text).not.toContain("ECONNREFUSED");
  });

  it("is only under the /api/v1 prefix", async () => {
    const t = await createTestApp();
    app = t.app;
    expect((await fetch(`${t.url}/health`)).status).toBe(404);
    // Unknown paths under the prefix get the API error format (outside it, Express answers).
    const res = await fetch(`${t.url}/api/v1/nope?q=secretMarker`);
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ error: { code: "not_found", message: "Not found" } });
  });
});
