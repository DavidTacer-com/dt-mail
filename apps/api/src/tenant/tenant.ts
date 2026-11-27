import { DEFAULT_TENANT_ID, type Database, type Kysely } from "@dt-mail/db";
import { ApiException } from "../common/errors.js";
import type { HttpRequest } from "../common/http.js";

// Tenant by request host (ADR-006, architecture §8): `tenants.primary_domain`, otherwise the default tenant.

/** Host header without port, lower case; never X-Forwarded-Host (a client could set it). */
export function hostOf(req: HttpRequest): string {
  const raw = req.headers.host ?? "";
  const host = raw.startsWith("[") ? raw.slice(0, raw.indexOf("]") + 1) : raw.split(":")[0]!;
  return host.toLowerCase().replace(/\.$/, "");
}

const CACHE_MS = 60_000;

export class TenantResolver {
  private readonly cache = new Map<string, { id: string | null; until: number }>();

  constructor(private readonly db: Kysely<Database>) {}

  /** Tenant id for the request; 403 when the host belongs to a suspended tenant. */
  async forRequest(req: HttpRequest): Promise<string> {
    const host = hostOf(req);
    const now = Date.now();
    let hit = this.cache.get(host);
    if (!hit || hit.until < now) {
      const row = host
        ? await this.db.selectFrom("tenants").select(["id", "status"]).where("primary_domain", "=", host).executeTakeFirst()
        : undefined;
      hit = { id: row ? (row.status === "active" ? row.id : null) : DEFAULT_TENANT_ID, until: now + CACHE_MS };
      // Bounded: drop the oldest entry, so random Host headers cannot grow it (they still cost one query each).
      if (this.cache.size >= 1000) this.cache.delete(this.cache.keys().next().value!);
      this.cache.set(host, hit);
    }
    if (!hit.id) throw new ApiException("forbidden", "Tenant suspended");
    return hit.id;
  }
}
