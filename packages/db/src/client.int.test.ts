import { sql } from "kysely";
import { describe, expect, it } from "vitest";
import { createDb } from "./client.js";
import { localPgEnv } from "./db.test-util.js";

describe("createDb pool", () => {
  it("survives a server-side termination of an idle connection", async () => {
    const errors: Error[] = [];
    const db = createDb({ env: localPgEnv(process.env.PGDATABASE ?? "dtmail"), max: 1, onIdleError: (e) => errors.push(e) });
    const killer = createDb({ env: localPgEnv(process.env.PGDATABASE ?? "dtmail"), max: 1 });
    try {
      const pid = (await sql<{ pid: number }>`select pg_backend_pid() as pid`.execute(db)).rows[0]!.pid;
      await sql`select pg_terminate_backend(${pid})`.execute(killer);
      for (let i = 0; i < 50 && errors.length === 0; i++) await new Promise((r) => setTimeout(r, 20));
      expect(errors).toHaveLength(1);
      // The pool replaces the connection: the next query works.
      expect((await sql<{ one: number }>`select 1 as one`.execute(db)).rows).toEqual([{ one: 1 }]);
    } finally {
      await db.destroy();
      await killer.destroy();
    }
  });
});

describe("createDb statement timeout", () => {
  it("cancels a slow statement on the server and keeps the pool usable", async () => {
    const db = createDb({ env: localPgEnv(process.env.PGDATABASE ?? "dtmail"), max: 1, statementTimeoutMs: 300 });
    try {
      const started = Date.now();
      await expect(sql`select pg_sleep(5)`.execute(db)).rejects.toMatchObject({ code: "57014" });
      expect(Date.now() - started).toBeLessThan(3_000);
      expect((await sql<{ one: number }>`select 1 as one`.execute(db)).rows).toEqual([{ one: 1 }]);
    } finally {
      await db.destroy();
    }
  });
});
