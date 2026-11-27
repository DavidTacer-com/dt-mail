import "reflect-metadata";
import type { INestApplication, Type } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { AppModule } from "./app.module.js";
import { DB, DB_PING, type DbPing } from "./db/db.module.js";
import { configureApp } from "./setup.js";

// Test-only: the real app (same configureApp as main.ts) with the database replaced unless `db` is given.

export interface TestAppOptions {
  ping?: DbPing;
  controllers?: Type[];
  /** Real providers instead of fakes (integration tests). */
  realDb?: boolean;
}

export async function createTestApp(options: TestAppOptions = {}): Promise<{ app: INestApplication; url: string }> {
  let builder = Test.createTestingModule({ imports: [AppModule], controllers: options.controllers ?? [] });
  if (!options.realDb) {
    builder = builder
      .overrideProvider(DB)
      .useValue({ destroy: async () => {} })
      .overrideProvider(DB_PING)
      .useValue(options.ping ?? (async () => {}));
  }
  const moduleRef = await builder.compile();
  const app = moduleRef.createNestApplication({ logger: false });
  configureApp(app);
  await app.listen(0, "127.0.0.1");
  return { app, url: await app.getUrl() };
}
