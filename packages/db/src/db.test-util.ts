import { randomBytes } from "node:crypto";
import { sql, type Kysely } from "kysely";
import { createDb } from "./client.js";
import type { Database } from "./schema.js";

// Test-only helpers: every test file gets its own throwaway database on the local Postgres (pnpm env:up).

export function localPgEnv(database: string): NodeJS.ProcessEnv {
  return {
    PGHOST: process.env.PGHOST ?? "127.0.0.1",
    PGPORT: process.env.PGPORT ?? "5432",
    PGUSER: process.env.PGUSER ?? "dtmail",
    PGPASSWORD: process.env.PGPASSWORD ?? process.env.DT_LOCAL_PG_PASSWORD ?? "dtmail-local",
    PGDATABASE: database,
  };
}

export interface TestDatabase {
  name: string;
  env: NodeJS.ProcessEnv;
  db: Kysely<Database>;
  drop(): Promise<void>;
}

export async function createTestDatabase(): Promise<TestDatabase> {
  const name = `dtmail_t_${randomBytes(6).toString("hex")}`;
  const admin = createDb({ env: localPgEnv(process.env.PGDATABASE ?? "dtmail"), max: 1 });
  try {
    await sql`create database ${sql.id(name)}`.execute(admin);
  } finally {
    await admin.destroy();
  }
  const env = localPgEnv(name);
  const db = createDb({ env, max: 4 });
  return {
    name,
    env,
    db,
    async drop() {
      await db.destroy();
      const cleanup = createDb({ env: localPgEnv(process.env.PGDATABASE ?? "dtmail"), max: 1 });
      try {
        await sql`drop database if exists ${sql.id(name)} with (force)`.execute(cleanup);
      } finally {
        await cleanup.destroy();
      }
    },
  };
}

export async function columnsOf(db: Kysely<Database>): Promise<Record<string, string[]>> {
  const rows = await sql<{ table_name: string; column_name: string }>`
    select table_name, column_name from information_schema.columns
    where table_schema = 'public' order by table_name, ordinal_position`.execute(db);
  const out: Record<string, string[]> = {};
  for (const r of rows.rows) (out[r.table_name] ??= []).push(r.column_name);
  return out;
}

/** PostgreSQL error code (SQLSTATE) of a rejected promise. */
export async function pgCode(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string") return code;
    throw error;
  }
  throw new Error("expected the statement to fail, it succeeded");
}
