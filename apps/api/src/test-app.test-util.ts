import "reflect-metadata";
import type { INestApplication, Type } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { fakeOpenAiEndpoints, FakeProvider } from "./ai/fake.provider.js";
import { AI_OPENAI } from "./ai/openai-endpoint.js";
import { AI_PROVIDER } from "./ai/provider.js";
import { AppModule } from "./app.module.js";
import { PRINCIPAL_SOURCE, type Principal, type PrincipalSource } from "./auth/principal.js";
import { MX_LOOKUP } from "./auth/sign-in.service.js";
import { DB, DB_PING, type DbPing } from "./db/db.module.js";
import { configureApp } from "./setup.js";

// Test-only: the real app (same configureApp as main.ts) with the database replaced unless `db` is given.

export interface TestAppOptions {
  ping?: DbPing;
  controllers?: Type[];
  /** Real providers instead of fakes (integration tests). */
  realDb?: boolean;
  /** Replaces the principal source (default: the real one, the session cookie). */
  principal?: PrincipalSource;
  /** Further provider overrides (token → value). */
  overrides?: [unknown, unknown][];
}

/** Test principal source: the caller named in `X-Test-Principal: <tenantId>/<userId>`. */
export const headerPrincipal: PrincipalSource = (req) => {
  const value = req.headers["x-test-principal"];
  if (typeof value !== "string") return Promise.resolve(null);
  const [tenantId, userId] = value.split("/");
  return Promise.resolve(tenantId && userId ? { tenantId, userId } : null);
};

export const asPrincipal = (p: Principal): Record<string, string> => ({ "X-Test-Principal": `${p.tenantId}/${p.userId}` });

export async function createTestApp(options: TestAppOptions = {}): Promise<{ app: INestApplication; url: string }> {
  let builder = Test.createTestingModule({ imports: [AppModule], controllers: options.controllers ?? [] });
  if (!options.realDb) {
    builder = builder
      .overrideProvider(DB)
      .useValue({ destroy: async () => {} })
      .overrideProvider(DB_PING)
      .useValue(options.ping ?? (async () => {}));
  }
  // Tests never use real DNS: no domain has MX records unless a test provides its own lookup.
  builder = builder.overrideProvider(MX_LOOKUP).useValue(async () => []);
  // Tests never call a real model provider (ADR-014): the fake unless a test provides its own.
  builder = builder.overrideProvider(AI_PROVIDER).useValue(new FakeProvider());
  builder = builder.overrideProvider(AI_OPENAI).useValue(fakeOpenAiEndpoints());
  for (const [token, value] of options.overrides ?? []) builder = builder.overrideProvider(token as never).useValue(value);
  if (options.principal) builder = builder.overrideProvider(PRINCIPAL_SOURCE).useValue(options.principal);
  const moduleRef = await builder.compile();
  const app = moduleRef.createNestApplication({ logger: false });
  configureApp(app);
  await app.listen(0, "127.0.0.1");
  return { app, url: await app.getUrl() };
}
