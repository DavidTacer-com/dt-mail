import type { INestApplication, Type } from "@nestjs/common";
import { DEFAULT_TENANT_ID, migrateToLatest } from "@dt-mail/db";
import { createTestDatabase, type TestDatabase } from "@dt-mail/db/test-util";
import type { Principal } from "./auth/principal.js";
import { createTestApp, headerPrincipal } from "./test-app.test-util.js";

// Test-only: the real app on its own throwaway database (migrated), with the X-Test-Principal source.

export interface IntApp {
  app: INestApplication;
  url: string;
  t: TestDatabase;
  newUser(tenantId?: string): Promise<Principal>;
  close(): Promise<void>;
}

const PG_VARS = ["PGHOST", "PGPORT", "PGUSER", "PGPASSWORD", "PGDATABASE"] as const;

/** `realAuth`: the real cookie principal source instead of `X-Test-Principal`. */
export async function createIntApp(controllers: Type[] = [], options: { realAuth?: boolean; overrides?: [unknown, unknown][] } = {}): Promise<IntApp> {
  const t = await createTestDatabase();
  await migrateToLatest(t.db);
  const saved = Object.fromEntries(PG_VARS.map((k) => [k, process.env[k]]));
  Object.assign(process.env, Object.fromEntries(PG_VARS.map((k) => [k, t.env[k]])));
  let started: { app: INestApplication; url: string };
  try {
    started = await createTestApp({ realDb: true, controllers, ...(options.realAuth ? {} : { principal: headerPrincipal }), ...(options.overrides ? { overrides: options.overrides } : {}) });
  } finally {
    for (const k of PG_VARS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
  return {
    ...started,
    t,
    async newUser(tenantId = DEFAULT_TENANT_ID) {
      const { id } = await t.db.insertInto("users").values({ tenant_id: tenantId }).returning("id").executeTakeFirstOrThrow();
      return { tenantId, userId: id };
    },
    async close() {
      await started.app.close();
      await t.drop();
    },
  };
}
