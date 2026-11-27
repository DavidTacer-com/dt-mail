import type { Database, Kysely } from "@dt-mail/db";
import { ApiException } from "../common/errors.js";
import type { HttpRequest, HttpResponse } from "../common/http.js";
import type { TenantResolver } from "../tenant/tenant.js";

// Checks every capability consumer makes beyond the signature (api.md §Capability URLs): the token's tenant is the
// request host's tenant, and the user it was signed for is still active. Failures look like a bad token (404), so a
// token never tells why it does not work.

export const NOT_FOUND = () => new ApiException("not_found", "Not found");

export async function assertTokenContext(db: Kysely<Database>, tenants: TenantResolver, req: HttpRequest, claims: { tenantId: string; userId: string }): Promise<void> {
  const tenantId = await tenants.forRequest(req);
  if (tenantId !== claims.tenantId) throw NOT_FOUND();
  const user = await db.selectFrom("users").select("id").where("id", "=", claims.userId).where("tenant_id", "=", claims.tenantId).where("status", "=", "active").executeTakeFirst();
  if (!user) throw NOT_FOUND();
}

/** The client closed the connection (e.g. while the request waited for a limiter slot). */
export const clientGone = (req: HttpRequest, res: HttpResponse): boolean => req.destroyed || res.destroyed || res.writableEnded;

/** Aborts when the client closes the connection before the response is complete. */
export function abortOnClose(req: HttpRequest, res: HttpResponse): AbortSignal {
  const ctl = new AbortController();
  res.on("close", () => {
    if (!res.writableFinished) ctl.abort();
  });
  if (clientGone(req, res)) ctl.abort();
  return ctl.signal;
}
