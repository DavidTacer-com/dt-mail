import { Kysely, PostgresDialect } from "kysely";
import pg from "pg";
import type { Database } from "./schema.js";

/** Missing or invalid connection settings; thrown before any connection attempt. */
export class DbConfigError extends Error {
  override name = "DbConfigError";
}

export interface CreateDbOptions {
  /** Pool size (default 5). */
  max?: number;
  /**
   * Server-side `statement_timeout` in ms (default 30 000; 0 = leave the server's setting, e.g. PGOPTIONS). The server
   * cancels the statement and the pooled connection is free again, so slow queries cannot pin the whole pool.
   */
  statementTimeoutMs?: number;
  /** Environment to read the libpq variables from (default `process.env`). */
  env?: NodeJS.ProcessEnv;
  /**
   * Called when an idle pooled connection fails (e.g. the server restarts). Without a listener pg's pool emits an
   * unhandled "error" event and the process exits. Default: one JSON line on stderr with the error code only.
   */
  onIdleError?: (error: Error) => void;
}

function logIdleError(error: Error): void {
  const code = (error as { code?: unknown }).code;
  process.stderr.write(`${JSON.stringify({ msg: "db idle connection error", code: typeof code === "string" ? code : "unknown" })}\n`);
}

const REQUIRED = ["PGHOST", "PGDATABASE"] as const;

/**
 * Kysely on a pg pool. Connection settings come only from the libpq variables PGHOST, PGPORT, PGUSER,
 * PGPASSWORD and PGDATABASE (ADR-020); there is no localhost default.
 */
export function createDb(options: CreateDbOptions = {}): Kysely<Database> {
  const env = options.env ?? process.env;
  const missing = REQUIRED.filter((name) => !env[name]);
  if (missing.length > 0) {
    throw new DbConfigError(`database connection not configured: set ${missing.join(" and ")}`);
  }
  const port = env.PGPORT ? Number(env.PGPORT) : 5432;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new DbConfigError("PGPORT must be a port number");
  }
  const config: pg.PoolConfig = {
    host: env.PGHOST,
    port,
    database: env.PGDATABASE,
    max: options.max ?? 5,
    connectionTimeoutMillis: 10_000,
  };
  // TCP keepalive: a connection to a host that stopped answering is detected and dropped by the OS.
  config.keepAlive = true;
  const statementTimeout = options.statementTimeoutMs ?? 30_000;
  if (statementTimeout > 0) config.statement_timeout = statementTimeout;
  if (env.PGUSER) config.user = env.PGUSER;
  if (env.PGPASSWORD !== undefined) config.password = env.PGPASSWORD;
  const pool = new pg.Pool(config);
  pool.on("error", options.onIdleError ?? logIdleError);
  return new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
}
