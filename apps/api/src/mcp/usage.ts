import { sql, type Database, type Kysely } from "@dt-mail/db";

// Per-grant limits and the audit rows of MCP tool calls (TASK-042-2, ADR-068). Rows hold ids, the tool name, the outcome,
// a count and a duration — never arguments or results.

export const MCP_LIMITS = { perMinute: 60, perHour: 1_000 } as const;
export const MCP_USAGE_DAYS = 90;

export type McpOutcome = "ok" | "error" | "rate_limited" | "forbidden";

/** Seconds until the grant may call again, or 0. Counts calls that ran (not refused ones). */
export async function retryAfter(db: Kysely<Database>, grantId: string): Promise<number> {
  const row = await db
    .selectFrom("mcp_usage")
    .select([
      sql<string>`count(*) filter (where created_at > now() - interval '1 minute')`.as("minute"),
      sql<string>`count(*)`.as("hour"),
      sql<Date | null>`min(created_at) filter (where created_at > now() - interval '1 minute')`.as("minute_oldest"),
      sql<Date | null>`min(created_at)`.as("hour_oldest"),
    ])
    .where("grant_id", "=", grantId)
    .where("created_at", ">", sql<Date>`now() - interval '1 hour'`)
    .where("outcome", "<>", "rate_limited")
    .executeTakeFirstOrThrow();
  const now = Date.now();
  if (Number(row.hour) >= MCP_LIMITS.perHour && row.hour_oldest) return Math.max(1, Math.ceil((row.hour_oldest.getTime() + 3_600_000 - now) / 1000));
  if (Number(row.minute) >= MCP_LIMITS.perMinute && row.minute_oldest) return Math.max(1, Math.ceil((row.minute_oldest.getTime() + 60_000 - now) / 1000));
  return 0;
}

export async function recordUsage(
  db: Kysely<Database>,
  u: { tenantId: string; userId: string; grantId: string; tool: string; outcome: McpOutcome; count: number; ms: number },
): Promise<void> {
  // Unknown tool names are recorded as "unknown": the column holds our names only.
  const tool = /^[a-z_]{1,64}$/.test(u.tool) ? u.tool : "unknown";
  await db
    .insertInto("mcp_usage")
    .values({ tenant_id: u.tenantId, user_id: u.userId, grant_id: u.grantId, tool, outcome: u.outcome, result_count: Math.max(0, u.count), duration_ms: Math.max(0, Math.round(u.ms)) })
    .execute();
}

/** Deletes usage rows older than 90 days. */
export async function deleteOldUsage(db: Kysely<Database>): Promise<number> {
  const r = await db.deleteFrom("mcp_usage").where("created_at", "<", sql<Date>`now() - make_interval(days => ${MCP_USAGE_DAYS})`).executeTakeFirst();
  return Number(r.numDeletedRows);
}
