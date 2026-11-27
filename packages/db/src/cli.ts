#!/usr/bin/env node
import { parseCommand } from "./cli-args.js";
import { createDb, DbConfigError } from "./client.js";
import { migrateDown, migrateToLatest, migrationStatus, type MigrationOutcome } from "./migrate.js";

// dt-db latest | down | status (TASK-004). Prints migration names and outcomes only, never connection settings.

function print(results: MigrationOutcome[]): void {
  if (results.length === 0) console.log("dt-db: nothing to do");
  for (const r of results) console.log(`dt-db: ${r.direction.toLowerCase()} ${r.name}: ${r.status}`);
}

async function main(): Promise<void> {
  const command = parseCommand(process.argv.slice(2));
  if (command === "down" && process.env.NODE_ENV === "production") {
    throw new DbConfigError("down is refused in production; fix forward with a new migration");
  }
  // Migrations are bounded by the server-side statement_timeout (PGOPTIONS on prod), not a client timeout.
  const db = createDb({ max: 1, statementTimeoutMs: 0 });
  try {
    if (command === "latest") print(await migrateToLatest(db));
    else if (command === "down") print(await migrateDown(db));
    else {
      for (const m of await migrationStatus(db)) {
        console.log(`dt-db: ${m.name}: ${m.executedAt ? `applied ${m.executedAt.toISOString()}` : "pending"}`);
      }
    }
  } finally {
    await db.destroy();
  }
}

/** Message only: a stack or the error object could carry connection details. */
export function describeError(error: unknown): string {
  const cause = error instanceof Error && error.cause !== undefined ? error.cause : error;
  const first = cause instanceof AggregateError ? (cause.errors[0] as unknown) : cause;
  const code = (first as { code?: unknown } | null)?.code;
  // Node socket errors (ECONNREFUSED, ENOTFOUND, …) name host and port in their message: print the code only.
  if (typeof code === "string" && /^E[A-Z]+$/.test(code)) return `database connection failed (${code})`;
  return error instanceof Error ? error.message || error.name : String(error);
}

main().catch((error: unknown) => {
  console.error(`dt-db: ${describeError(error)}`);
  process.exitCode = 1;
});
