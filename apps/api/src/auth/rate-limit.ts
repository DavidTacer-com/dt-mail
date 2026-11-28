import { createHash } from "node:crypto";
import { isIPv6 } from "node:net";
import { sql, type Database, type Kysely } from "@dt-mail/db";

// Failed sign-ins per address and per client IP (ADR-012). Owner, 2026-11-27: 3 per address, 10 per IP, 15 minutes.
// Check and reservation are one step: an attempt row is written before the IMAP login (under per-key advisory
// locks), so parallel requests count against the limit while they are still in flight.

export const RATE_WINDOW_MS = 15 * 60_000;
// TASK-007b: adding a mailbox counts its failures per address and per IP in the same rows as sign-in (both test a
// mailbox password), and per DT Mail user: 10 per 15 minutes.
export const RATE_LIMITS = { address: 3, ip: 10, user: 10 } as const;

export type RateScope = keyof typeof RATE_LIMITS;
export type RateKeys = Partial<Record<RateScope, string>>;

/** Keys are hashed: neither the address nor the IP is stored. */
export const rateKey = (scope: RateScope, value: string): Buffer => createHash("sha256").update(`dt-mail/rate/v1|${scope}|${value}`).digest();

/** IPv4-mapped IPv6 unwrapped; IPv6 by /64 (one host can hold a whole /64). */
export function ipKey(ip: string): string {
  const v4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (v4) return v4[1]!;
  if (!isIPv6(ip)) return ip;
  const [head, tail = ""] = ip.toLowerCase().split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

export interface Reservation {
  /** Seconds until the caller may try again when refused; 0 when the attempt was reserved. */
  retryAfter: number;
  ids: string[];
}

export class SignInRateLimit {
  constructor(private readonly db: Kysely<Database>) {}

  /** Counts recent attempts (failed and in flight) per key; under the limit, reserves one attempt per key. */
  async reserve(tenantId: string, keys: RateKeys): Promise<Reservation> {
    return this.db.transaction().execute(async (trx) => {
      const scopes = (Object.keys(keys) as RateScope[]).filter((s) => keys[s] !== undefined).sort();
      const key = (scope: RateScope) => rateKey(scope, keys[scope]!);
      for (const scope of scopes) {
        await sql`select pg_advisory_xact_lock(hashtextextended(${`rate:${tenantId}:${scope}:${key(scope).toString("hex")}`}, 0))`.execute(trx);
      }
      let wait = 0;
      for (const scope of scopes) {
        const rows = await trx
          .selectFrom("auth_attempts")
          .select("at")
          .where("tenant_id", "=", tenantId)
          .where("scope", "=", scope)
          .where("key_hash", "=", key(scope))
          .where("at", ">", sql<Date>`now() - make_interval(secs => ${RATE_WINDOW_MS / 1000})`)
          .orderBy("at", "desc")
          .limit(RATE_LIMITS[scope])
          .execute();
        if (rows.length >= RATE_LIMITS[scope]) {
          // The oldest of the last `limit` attempts leaves the window first.
          wait = Math.max(wait, Math.ceil((rows.at(-1)!.at.getTime() + RATE_WINDOW_MS - Date.now()) / 1000), 1);
        }
      }
      if (wait > 0) return { retryAfter: wait, ids: [] };
      const inserted = await trx
        .insertInto("auth_attempts")
        .values(scopes.map((scope) => ({ tenant_id: tenantId, scope, key_hash: key(scope) })))
        .returning("id")
        .execute();
      return { retryAfter: 0, ids: inserted.map((r) => r.id) };
    });
  }

  /** Gives a reserved attempt back (the attempt did not test a password: server unavailable). */
  async release(ids: string[]): Promise<void> {
    if (ids.length) await this.db.deleteFrom("auth_attempts").where("id", "in", ids).execute();
  }

  /** After a successful sign-in: the attempt does not count, and the address's earlier failures are cleared. */
  async succeeded(tenantId: string, keys: RateKeys, ids: string[]): Promise<void> {
    await this.release(ids);
    if (keys.address === undefined) return;
    await this.db
      .deleteFrom("auth_attempts")
      .where("tenant_id", "=", tenantId)
      .where("scope", "=", "address")
      .where("key_hash", "=", rateKey("address", keys.address))
      .execute();
  }
}

/** Removes attempts older than the window; scheduling it is TASK-024 (with the idempotency cleanup). */
export async function deleteOldAuthAttempts(db: Kysely<Database>): Promise<number> {
  const r = await db.deleteFrom("auth_attempts").where("at", "<=", sql<Date>`now() - make_interval(secs => ${RATE_WINDOW_MS / 1000})`).executeTakeFirst();
  return Number(r.numDeletedRows);
}
