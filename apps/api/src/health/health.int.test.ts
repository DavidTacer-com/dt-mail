import { afterEach, describe, expect, it } from "vitest";
import type { INestApplication } from "@nestjs/common";
import { createTestApp } from "../test-app.test-util.js";

// Real database (pnpm env:up): the DbModule reads the libpq variables when the app starts.
const LOCAL = {
  PGHOST: process.env.PGHOST ?? "127.0.0.1",
  PGPORT: process.env.PGPORT ?? "5432",
  PGUSER: process.env.PGUSER ?? "dtmail",
  PGPASSWORD: process.env.PGPASSWORD ?? process.env.DT_LOCAL_PG_PASSWORD ?? "dtmail-local",
  PGDATABASE: process.env.PGDATABASE ?? "dtmail",
};
const saved = { ...process.env };
let app: INestApplication | undefined;

afterEach(async () => {
  await app?.close();
  app = undefined;
  for (const k of Object.keys(LOCAL)) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

async function healthWith(env: Record<string, string>) {
  Object.assign(process.env, env);
  const t = await createTestApp({ realDb: true });
  app = t.app;
  const res = await fetch(`${t.url}/api/v1/health`);
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

describe("health against a real database", () => {
  it("reports db ok", async () => {
    expect(await healthWith(LOCAL)).toMatchObject({ status: 200, body: { status: "ok", checks: { db: "ok" } } });
  });

  it("reports 503 degraded when the database is unreachable", async () => {
    expect(await healthWith({ ...LOCAL, PGPORT: "1" })).toMatchObject({
      status: 503,
      body: { status: "degraded", checks: { db: "fail" } },
    });
  });
});
