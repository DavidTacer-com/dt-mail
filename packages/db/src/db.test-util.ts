import { randomBytes, randomUUID } from "node:crypto";
import { sql, type Kysely } from "kysely";
import { createDb } from "./client.js";
import { DEFAULT_TENANT_ID, type Database } from "./schema.js";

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

/**
 * Test-only: a mailbox row (with its user, a placeholder credential and, outside the default tenant, a server
 * profile), so rows of mailbox-scoped tables satisfy their foreign keys. The credential is random bytes, not a sealed
 * secret: tests that read it use @dt-mail/vault instead.
 */
export async function createTestMailbox(
  db: Kysely<Database>,
  options: { id?: string; tenantId?: string; address?: string; userId?: string } = {},
): Promise<string> {
  const tenantId = options.tenantId ?? DEFAULT_TENANT_ID;
  // `userId`: a further mailbox of an existing user (unified views).
  const user = options.userId ? { id: options.userId } : await db.insertInto("users").values({ tenant_id: tenantId }).returning("id").executeTakeFirstOrThrow();
  let server = await db.selectFrom("mail_servers").select("id").where("tenant_id", "=", tenantId).orderBy("created_at").executeTakeFirst();
  server ??= await db
    .insertInto("mail_servers")
    .values({ tenant_id: tenantId, name: `test-${randomBytes(4).toString("hex")}`, imap_host: "imap.test.example", imap_port: 993, imap_tls: "implicit", smtp_host: "smtp.test.example", smtp_port: 465, smtp_tls: "implicit" })
    .returning("id")
    .executeTakeFirstOrThrow();
  const credentialId = randomUUID();
  await db
    .insertInto("credentials")
    .values({ id: credentialId, tenant_id: tenantId, user_id: user.id, purpose: "mailbox_password", key_version: 1, wrapped_dek: randomBytes(60), nonce: randomBytes(12), ciphertext: randomBytes(32) })
    .execute();
  const address = options.address ?? `t-${randomBytes(6).toString("hex")}@test.example`;
  const row = await db
    .insertInto("mailboxes")
    .values({ ...(options.id ? { id: options.id } : {}), tenant_id: tenantId, user_id: user.id, address, mail_server_id: server.id, username: address, credential_id: credentialId })
    .returning("id")
    .executeTakeFirstOrThrow();
  return row.id;
}
