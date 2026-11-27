import type { Kysely } from "kysely";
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
  const results = (set.results ?? []).map(({ migrationName, direction, status }) => ({
    name: migrationName,
    direction,
    status,
  }));
  if (set.error !== undefined) {
    const failed = results.find((r) => r.status === "Error")?.name;
    const cause = set.error instanceof Error ? set.error.message : String(set.error);
    throw new MigrationError(`migration ${failed ?? "run"} failed: ${cause}`, results, { cause: set.error });
  }
  return results;
}

/** Applies all pending migrations in one transaction; throws MigrationError on failure. */
export async function migrateToLatest<DB>(
  db: Kysely<DB>,
  list: Readonly<Record<string, Migration>> = defaultMigrations,
): Promise<MigrationOutcome[]> {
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
