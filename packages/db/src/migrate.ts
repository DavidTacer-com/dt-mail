import { sql, type Kysely } from "kysely";
import { Migrator, type Migration, type MigrationResult } from "kysely/migration";
import { migrations as defaultMigrations } from "./migrations/index.js";

export interface MigrationOutcome {
  name: string;
  direction: "Up" | "Down";
  status: MigrationResult["status"];
}

export interface MigrationState {
  name: string;
  executedAt: Date | null;
}

export class MigrationError extends Error {
  override name = "MigrationError";
  constructor(
    message: string,
    readonly results: MigrationOutcome[],
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

function migrator<DB>(db: Kysely<DB>, list: Readonly<Record<string, Migration>>): Migrator {
  return new Migrator({ db, provider: { getMigrations: () => Promise.resolve({ ...list }) } });
}

function outcome(set: { error?: unknown; results?: MigrationResult[] }): MigrationOutcome[] {
  const failed = set.error !== undefined;
  const results = (set.results ?? []).map(({ migrationName, direction, status }) => ({
    name: migrationName,
    direction,
    // One transaction per run: on failure, migrations reported "Success" were rolled back with it.
    status: failed && status === "Success" ? ("NotExecuted" as const) : status,
  }));
  if (failed) {
    const name = results.find((r) => r.status === "Error")?.name;
    const cause = set.error instanceof Error ? set.error.message : String(set.error);
    throw new MigrationError(`migration ${name ?? "run"} failed: ${cause}`, results, { cause: set.error });
  }
  return results;
}

/** Names recorded in kysely_migration (empty before the first run). */
async function appliedNames<DB>(db: Kysely<DB>): Promise<string[]> {
  const exists = await sql<{ t: string | null }>`select to_regclass('kysely_migration')::text as t`.execute(db);
  if (!exists.rows[0]?.t) return [];
  const rows = await sql<{ name: string }>`select name from kysely_migration order by name`.execute(db);
  return rows.rows.map((r) => r.name);
}

/**
 * Applies all pending migrations in one transaction; throws MigrationError on failure.
 * When the database already has migrations this code does not know (a rollback to an older release after a newer one
 * migrated, DEVELOPMENT-RULES §9) and every known migration is applied, nothing runs: expand-only migrations keep the
 * older code working. Unknown applied migrations with known ones still pending is an error.
 */
export async function migrateToLatest<DB>(
  db: Kysely<DB>,
  list: Readonly<Record<string, Migration>> = defaultMigrations,
): Promise<MigrationOutcome[]> {
  const applied = await appliedNames(db);
  const unknown = applied.filter((name) => !(name in list));
  if (unknown.length > 0) {
    const pending = Object.keys(list).filter((name) => !applied.includes(name));
    if (pending.length > 0) {
      throw new MigrationError(
        `database has migrations unknown to this code (${unknown.join(", ")}) and pending ones (${pending.join(", ")})`,
        [],
      );
    }
    return [];
  }
  return outcome(await migrator(db, list).migrateToLatest());
}

/** Reverts the latest applied migration (local and CI only; the CLI refuses on production). */
export async function migrateDown<DB>(
  db: Kysely<DB>,
  list: Readonly<Record<string, Migration>> = defaultMigrations,
): Promise<MigrationOutcome[]> {
  return outcome(await migrator(db, list).migrateDown());
}

export async function migrationStatus<DB>(
  db: Kysely<DB>,
  list: Readonly<Record<string, Migration>> = defaultMigrations,
): Promise<MigrationState[]> {
  const infos = await migrator(db, list).getMigrations();
  return infos.map((m) => ({ name: m.name, executedAt: m.executedAt ?? null }));
}
