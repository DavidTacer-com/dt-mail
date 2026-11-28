import { sql, type Database, type Kysely } from "@dt-mail/db";
import { ApiException } from "../common/errors.js";
import type { HttpRequest } from "../common/http.js";
import type { TenantResolver } from "../tenant/tenant.js";
import type { Principal, PrincipalSource } from "./principal.js";
import { cookieValues, CSRF_HEADER, csrfMatches, nativeTokenHash, SESSION_COOKIE, SESSION_IDLE_MS, tokenHash } from "./tokens.js";

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);
/** `expires_at` and `last_seen_at` are moved at most this often per session (one write per hour, not per request). */
const TOUCH_EVERY_MS = 3_600_000;

const TOKEN = /^[A-Za-z0-9_-]{43}$/;

/**
 * Principal from the session cookie: the session must exist in the request's tenant, be neither revoked nor
 * expired, its device not revoked and its user active. Mutating requests also need `X-CSRF-Token` (403 otherwise).
 * When several cookies of that name arrive, the first valid one counts.
 */
export function cookiePrincipalSource(db: Kysely<Database>, tenants: TenantResolver): PrincipalSource {
  const bearer = bearerPrincipalSource(db, tenants);
  return async (req: HttpRequest): Promise<Principal | null> => {
    // A request with an Authorization header is a native client: only the access token counts, never a cookie.
    if (req.headers.authorization !== undefined) return bearer(req);
    const tokens = cookieValues(req.headers.cookie, SESSION_COOKIE).filter((t) => TOKEN.test(t)).slice(0, 4);
    if (tokens.length === 0) return null;
    const tenantId = await tenants.forRequest(req);
    let row;
    let token = "";
    for (const candidate of tokens) {
      row = await db
        .selectFrom("sessions as s")
        .leftJoin("devices as d", "d.id", "s.device_id")
        .innerJoin("users as u", "u.id", "s.user_id")
        .select(["s.id", "s.user_id", "s.expires_at", "s.max_expires_at", "s.last_seen_at", "s.device_id"])
        .where("s.token_hash", "=", tokenHash(candidate))
        .where("s.kind", "=", "cookie")
        .where("s.tenant_id", "=", tenantId)
        .where("s.revoked_at", "is", null)
        .where("s.expires_at", ">", sql<Date>`now()`)
        .where((eb) => eb.or([eb("s.max_expires_at", "is", null), eb("s.max_expires_at", ">", sql<Date>`now()`)]))
        .where("d.revoked_at", "is", null)
        .where("u.status", "=", "active")
        .executeTakeFirst();
      if (row) {
        token = candidate;
        break;
      }
    }
    if (!row) return null;
    if (MUTATING.has(req.method ?? "") && !csrfMatches(token, req.headers[CSRF_HEADER])) {
      throw new ApiException("forbidden", "CSRF token missing or invalid");
    }
    if (Date.now() - row.last_seen_at.getTime() > TOUCH_EVERY_MS) await touch(db, row.id, row.device_id);
    return { tenantId, userId: row.user_id, sessionId: row.id, ...(row.device_id ? { deviceId: row.device_id } : {}), via: "cookie" };
  };
}

/** `Authorization: Bearer <access token>` (native clients, TASK-007-2). No CSRF: browsers never add it on their own. */
export function bearerPrincipalSource(db: Kysely<Database>, tenants: TenantResolver): PrincipalSource {
  return async (req: HttpRequest): Promise<Principal | null> => {
    const m = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization ?? "");
    if (!m) return null;
    const tenantId = await tenants.forRequest(req);
    const row = await db
      .selectFrom("sessions as s")
      .innerJoin("devices as d", "d.id", "s.device_id")
      .innerJoin("users as u", "u.id", "s.user_id")
      .select(["s.id", "s.user_id", "s.device_id"])
      .where("s.token_hash", "=", nativeTokenHash("access", m[1]!))
      .where("s.kind", "=", "access")
      .where("s.tenant_id", "=", tenantId)
      .where("s.revoked_at", "is", null)
      .where("s.expires_at", ">", sql<Date>`now()`)
      .where("d.revoked_at", "is", null)
      .where("u.status", "=", "active")
      .executeTakeFirst();
    if (!row) return null;
    return { tenantId, userId: row.user_id, sessionId: row.id, ...(row.device_id ? { deviceId: row.device_id } : {}), via: "bearer" };
  };
}

async function touch(db: Kysely<Database>, sessionId: string, deviceId: string | null): Promise<void> {
  await db
    .updateTable("sessions")
    .set({
      last_seen_at: sql`now()`,
      expires_at: sql`least(now() + make_interval(secs => ${SESSION_IDLE_MS / 1000}), coalesce(max_expires_at, now() + make_interval(secs => ${SESSION_IDLE_MS / 1000})))`,
    })
    .where("id", "=", sessionId)
    .execute();
  if (deviceId) await db.updateTable("devices").set({ last_seen_at: sql`now()` }).where("id", "=", deviceId).execute();
}
