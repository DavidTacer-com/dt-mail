import { Global, Inject, Module, type OnApplicationShutdown } from "@nestjs/common";
import { createDb, sql, type Database, type Kysely } from "@dt-mail/db";

/** Injection token of the Kysely instance (libpq variables, ADR-020). */
export const DB = Symbol("DB");
/** Injection token of the health ping; tests replace it. */
export const DB_PING = Symbol("DB_PING");
export type DbPing = () => Promise<void>;

const PING_TIMEOUT_MS = 2_000;

export function pingWith(db: Kysely<Database>): DbPing {
  return async () => {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("database ping timed out")), PING_TIMEOUT_MS);
    });
    try {
      await Promise.race([sql`select 1`.execute(db), timeout]);
    } finally {
      clearTimeout(timer);
    }
  };
}

@Global()
@Module({
  providers: [
    { provide: DB, useFactory: () => createDb({ max: 10, statementTimeoutMs: 10_000 }) },
    { provide: DB_PING, useFactory: pingWith, inject: [DB] },
  ],
  exports: [DB, DB_PING],
})
export class DbModule implements OnApplicationShutdown {
  constructor(@Inject(DB) private readonly db: Kysely<Database>) {}

  async onApplicationShutdown(): Promise<void> {
    await this.db.destroy();
  }
}
