import { createHash } from "node:crypto";
import { sql, type Database, type Kysely } from "@dt-mail/db";

// Failed sign-ins per address and per client IP (ADR-012). Owner, 2026-11-27: 3 per address, 10 per IP, 15 minutes.

export const RATE_WINDOW_MS = 15 * 60_000;
export const RATE_LIMITS = { address: 3, ip: 10 } as const;

export type RateScope = keyof typeof RATE_LIMITS;

/** Keys are hashed: neither the address nor the IP is stored. */
export const rateKey = (scope: RateScope, value: string): Buffer => createHash("sha256").update(`dt-mail/rate/v1|${scope}|${value}`).digest();

export class SignInRateLimit {
  constructor(private readonly db: Kysely<Database>) {}

  /** Seconds until the caller may try again, or 0 when no limit is reached. */
  async retryAfter(tenantId: string, keys: Partial<Record<RateScope, string>>): Promise<number> {
    let wait = 0;
    for (const scope of Object.keys(keys) as RateScope[]) {
      const value = keys[scope];
      if (value === undefined) continue;
      const rows = await this.db
        .selectFrom("auth_attempts")
        .select("at")
        .where("tenant_id", "=", tenantId)
        .where("scope", "=", scope)
        .where("key_hash", "=", rateKey(scope, value))
        .where("at", ">", sql<Date>`now() - make_interval(secs => ${RATE_WINDOW_MS / 1000})`)
        .orderBy("at", "desc")
        .limit(RATE_LIMITS[scope])
        .execute();
      if (rows.length >= RATE_LIMITS[scope]) {
        // The oldest of the last `limit` failures leaves the window first.
        const oldest = rows.at(-1)!.at.getTime();
        wait = Math.max(wait, Math.ceil((oldest + RATE_WINDOW_MS - Date.now()) / 1000));
      }
    }
    return Math.max(0, wait);
  }

  async recordFailure(tenantId: string, keys: Partial<Record<RateScope, string>>): Promise<void> {
    const rows = (Object.keys(keys) as RateScope[])
      .filter((scope) => keys[scope] !== undefined)
      .map((scope) => ({ tenant_id: tenantId, scope, key_hash: rateKey(scope, keys[scope]!) }));
    if (rows.length) await this.db.insertInto("auth_attempts").values(rows).execute();
  }

  /** A successful sign-in clears the address's failures (not the IP's). */
  async clearAddress(tenantId: string, address: string): Promise<void> {
    await this.db.deleteFrom("auth_attempts").where("tenant_id", "=", tenantId).where("scope", "=", "address").where("key_hash", "=", rateKey("address", address)).execute();
  }
}

/** Removes attempts older than the window; scheduling it is TASK-024 (with the idempotency cleanup). */
export async function deleteOldAuthAttempts(db: Kysely<Database>): Promise<number> {
  const r = await db.deleteFrom("auth_attempts").where("at", "<=", sql<Date>`now() - make_interval(secs => ${RATE_WINDOW_MS / 1000})`).executeTakeFirst();
  return Number(r.numDeletedRows);
}
