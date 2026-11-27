import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { columnsOf, createTestDatabase, type TestDatabase } from "./db.test-util.js";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const cli = fileURLToPath(new URL("./cli.ts", import.meta.url));
const tsx = `${root}node_modules/.bin/tsx`;

function run(args: string[], env: NodeJS.ProcessEnv) {
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("PG") && k !== "NODE_ENV"));
  const r = spawnSync(tsx, ["--conditions=@dt-mail/source", cli, ...args], {
    env: { ...clean, ...env },
    encoding: "utf8",
    timeout: 30_000,
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

let t: TestDatabase;
beforeAll(async () => {
  t = await createTestDatabase();
});
afterAll(async () => {
  await t.drop();
});

describe("dt-db CLI", () => {
  it("refuses without PGHOST before connecting", () => {
    const r = run(["latest"], { PGDATABASE: "dtmail" });
    expect(r.code).toBe(1);
    // The whole output is the config error: no connection error, so no attempt was made.
    expect(r.out).toBe("dt-db: database connection not configured: set PGHOST\n");
  });

  it("never prints the password or connection settings", () => {
    const secret = "Marker-7f3c-not-a-real-password";
    const wrongPassword = run(["latest"], { ...t.env, PGPASSWORD: secret });
    expect(wrongPassword.code).toBe(1);
    expect(wrongPassword.out).toMatch(/^dt-db: .*password authentication failed/m);
    expect(wrongPassword.out).not.toContain(secret);
    const refused = run(["latest"], { ...t.env, PGHOST: "localhost", PGPORT: "1", PGPASSWORD: secret });
    expect(refused).toEqual({ code: 1, out: "dt-db: database connection failed (ECONNREFUSED)\n" });
  });

  it("applies, reports and refuses down in production", async () => {
    const latest = run(["latest"], t.env);
    expect(latest).toEqual({
      code: 0,
      out: "dt-db: up 0001_baseline: Success\ndt-db: up 0002_idempotency_keys: Success\ndt-db: up 0003_changes: Success\ndt-db: up 0004_credentials: Success\n",
    });
    expect(run(["status"], t.env).out).toMatch(/^dt-db: 0001_baseline: applied \d{4}-/);
    const down = run(["down"], { ...t.env, NODE_ENV: "production" });
    expect(down.code).toBe(1);
    expect(down.out).toContain("down is refused in production");
    expect(Object.keys(await columnsOf(t.db))).toContain("changes");
  });
});
