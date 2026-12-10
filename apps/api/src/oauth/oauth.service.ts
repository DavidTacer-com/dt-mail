import { Inject, Injectable } from "@nestjs/common";
import { createHash } from "node:crypto";
import { sql, type Database, type Kysely, type Transaction } from "@dt-mail/db";
import { authorizationServerMetadata, isOauthScope, MCP_PATH, OAUTH_DEFAULT_SCOPES, OAUTH_OPT_IN_SCOPES, OAUTH_SCOPES, type OauthScope } from "@dt-mail/core";
import { cancelAppSends } from "../mcp/app-sends.js";
import { DB } from "../db/db.module.js";
import { CIMD_FETCHER, CimdError, cleanClientName, isCimdClientId, JWKS_FETCHER, type CimdFetcher, type JwksFetcher } from "./cimd.js";
import { ASSERTION_TYPE, checkClaims, CLOCK_SKEW_S, ClientAuthError, JwksCache, parseAssertion, signatureValid, unverifiedSubject } from "./client-auth.js";
import { parseRedirectUri, redirectUriMatches } from "./redirect.js";
import {
  ACCESS_TTL_S,
  CODE_TTL_MS,
  GRANT_MAX_MS,
  newOauthSecret,
  OAUTH_SECRET,
  oauthHash,
  PKCE_CHALLENGE,
  PKCE_VERIFIER,
  REFRESH_GRACE_MS,
  REFRESH_IDLE_MS,
  REQUEST_TTL_MS,
  s256,
} from "./tokens.js";

// The authorization server of the MCP endpoint (TASK-042-1, ADR-068). Public clients and, for metadata documents that
// name it, private_key_jwt clients (TASK-042b, ADR-071); authorization code + PKCE S256 always, rotating refresh tokens,
// grants a user can list and revoke. Logged: only refusals of a client (tenant id, client_id URL of a CIMD client, which
// check failed) — never a token, assertion, document content, name or redirect URI.

/** An OAuth protocol error (RFC 6749 §5.2 / §4.1.2.1, RFC 7591 §3.2.2). */
export class OauthError extends Error {
  constructor(
    readonly error: string,
    readonly description: string,
    readonly status = 400,
  ) {
    super(description);
    this.name = "OauthError";
  }
}

/** DCR limits per client address (hashed) and per tenant. */
export const DCR_PER_IP_HOUR = 10;
export const DCR_PER_TENANT_DAY = 200;
/** A DCR client that never got a grant is deleted after this long. */
export const UNUSED_CLIENT_MS = 86_400_000;

export interface ClientRow {
  id: string;
  client_id: string;
  kind: "dcr" | "cimd";
  client_name: string | null;
  redirect_uris: string[];
  created_at: Date;
  token_endpoint_auth_method: "none" | "private_key_jwt";
  jwks_uri: string | null;
  token_endpoint_auth_signing_alg: "RS256" | "ES256" | null;
}

const CLIENT_COLUMNS = ["id", "client_id", "kind", "client_name", "redirect_uris", "created_at", "token_endpoint_auth_method", "jwks_uri", "token_endpoint_auth_signing_alg"] as const;

/** One JSON line per refused client: ids and the failed check only. */
function logRefusal(event: string, tenantId: string, clientId: string | null, reason: string): void {
  console.warn(JSON.stringify({ level: "warn", event, tenant: tenantId, ...(clientId ? { client_id: clientId.slice(0, 300) } : {}), reason }));
}

export interface IssuedTokens {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token: string;
  scope: string;
}

export interface McpPrincipal {
  tenantId: string;
  userId: string;
  grantId: string;
  scopes: OauthScope[];
}

export interface PendingRequest {
  clientName: string | null;
  kind: "dcr" | "cimd";
  clientRegisteredAt: Date;
  redirectHost: string;
  loopbackOnly: boolean;
  scopes: OauthScope[];
  mailboxCount: number;
  expiresAt: Date;
}

export interface ConnectedApp {
  id: string;
  clientName: string | null;
  redirectHost: string;
  scopes: string[];
  createdAt: Date;
  lastUsedAt: Date | null;
}

const ipHash = (ip: string) => createHash("sha256").update(`dt-mail/oauth-ip/v1|${ip}`).digest();
const now = () => new Date();
const plus = (ms: number) => new Date(Date.now() + ms);
const isLoopbackUri = (u: string) => parseRedirectUri(u)?.protocol === "http:";

/**
 * Scope string → known scopes, always with `mail.read`, in canonical order. `offline_access` and unknown ones dropped. No
 * scope at all (absent or only unknown values) = the defaults, as the 401 challenge asks for them.
 */
export function normaliseScopes(scope: unknown): OauthScope[] {
  const known = typeof scope === "string" ? scope.split(" ").filter(isOauthScope) : [];
  const asked = new Set<OauthScope>(known.length ? known : OAUTH_DEFAULT_SCOPES);
  asked.add("mail.read");
  return OAUTH_SCOPES.filter((s) => asked.has(s));
}

/** The resource indicator, compared case-insensitively in scheme and host (MCP: SHOULD accept uppercase), no trailing slash. */
export function sameResource(given: string, expected: string): boolean {
  try {
    const a = new URL(given);
    const b = new URL(expected);
    return a.origin === b.origin && a.pathname.replace(/\/$/, "") === b.pathname && !a.search && !a.hash;
  } catch {
    return false;
  }
}

@Injectable()
export class OauthService {
  private lastCleanup = 0;

  constructor(
    @Inject(DB) private readonly db: Kysely<Database>,
    @Inject(CIMD_FETCHER) private readonly fetchCimd: CimdFetcher,
    @Inject(JWKS_FETCHER) fetchJwks: JwksFetcher,
  ) {
    this.jwks = new JwksCache(fetchJwks);
  }

  private readonly jwks: JwksCache;

  // ---------------------------------------------------------------- clients

  /** RFC 7591 registration of a public client. Returns the stored client. */
  async register(tenantId: string, ip: string, body: unknown): Promise<ClientRow & { application_type: "web" | "native" }> {
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new OauthError("invalid_client_metadata", "JSON object expected");
    const b = body as Record<string, unknown>;
    if (!Array.isArray(b.redirect_uris) || b.redirect_uris.length < 1 || b.redirect_uris.length > 10) throw new OauthError("invalid_redirect_uri", "1–10 redirect_uris required");
    const redirectUris = b.redirect_uris.map((u) => {
      if (!parseRedirectUri(u)) throw new OauthError("invalid_redirect_uri", "redirect URIs must be https, or http on a loopback host, without fragment");
      return u as string;
    });
    if (b.grant_types !== undefined && (!Array.isArray(b.grant_types) || !b.grant_types.every((g) => g === "authorization_code" || g === "refresh_token") || !b.grant_types.includes("authorization_code"))) {
      throw new OauthError("invalid_client_metadata", "grant_types must be authorization_code and optionally refresh_token");
    }
    if (b.response_types !== undefined && (!Array.isArray(b.response_types) || b.response_types.some((r) => r !== "code"))) throw new OauthError("invalid_client_metadata", "response_types must be code");
    const loopback = redirectUris.some(isLoopbackUri);
    let applicationType: "web" | "native";
    if (b.application_type === undefined) applicationType = loopback ? "native" : "web";
    else if (b.application_type === "web" || b.application_type === "native") applicationType = b.application_type;
    else throw new OauthError("invalid_client_metadata", "application_type must be web or native");
    // OIDC rule the 2026-07-28 revision points at: a web client may not use loopback redirects.
    if (applicationType === "web" && loopback) throw new OauthError("invalid_redirect_uri", "a web client cannot use loopback redirect URIs");
    const hash = ipHash(ip);
    await this.cleanup();
    return this.db.transaction().execute(async (trx) => {
      await sql`select pg_advisory_xact_lock(hashtextextended(${`oauth-dcr:${tenantId}`}, 0))`.execute(trx);
      const perIp = await trx
        .selectFrom("oauth_clients")
        .select((eb) => eb.fn.countAll<string>().as("n"))
        .where("tenant_id", "=", tenantId)
        .where("registered_ip_hash", "=", hash)
        .where("created_at", ">", sql<Date>`now() - interval '1 hour'`)
        .executeTakeFirstOrThrow();
      const perTenant = await trx
        .selectFrom("oauth_clients")
        .select((eb) => eb.fn.countAll<string>().as("n"))
        .where("tenant_id", "=", tenantId)
        .where("kind", "=", "dcr")
        .where("created_at", ">", sql<Date>`now() - interval '1 day'`)
        .executeTakeFirstOrThrow();
      if (Number(perIp.n) >= DCR_PER_IP_HOUR || Number(perTenant.n) >= DCR_PER_TENANT_DAY) throw new OauthError("temporarily_unavailable", "too many registrations, try later", 429);
      return trx
        .insertInto("oauth_clients")
        .values({ tenant_id: tenantId, client_id: newOauthSecret(), kind: "dcr", client_name: cleanClientName(b.client_name), application_type: applicationType, redirect_uris: redirectUris, registered_ip_hash: hash })
        .returning([...CLIENT_COLUMNS, "application_type"])
        .executeTakeFirstOrThrow();
    });
  }

  /** The client behind a client_id: a DCR row, or a CIMD document (fetched when not cached). */
  async client(tenantId: string, clientId: unknown): Promise<ClientRow> {
    if (typeof clientId !== "string" || !clientId || clientId.length > 2000) throw new OauthError("invalid_client", "unknown client", 401);
    const row = await this.db
      .selectFrom("oauth_clients")
      .select([...CLIENT_COLUMNS, "metadata_expires_at"])
      .where("tenant_id", "=", tenantId)
      .where("client_id", "=", clientId)
      .executeTakeFirst();
    if (row && (row.kind === "dcr" || (row.metadata_expires_at && row.metadata_expires_at > now()))) return row;
    if (!isCimdClientId(clientId)) throw new OauthError("invalid_client", "unknown client", 401);
    let meta;
    try {
      meta = await this.fetchCimd(clientId);
    } catch (error) {
      if (error instanceof CimdError) {
        logRefusal("oauth_cimd_refused", tenantId, clientId, error.reason);
        throw new OauthError("invalid_client", `the client metadata document could not be used (${error.reason})`, 401);
      }
      throw error;
    }
    if (meta.applicationType === "web" && meta.redirectUris.some(isLoopbackUri)) {
      logRefusal("oauth_cimd_refused", tenantId, clientId, "web_loopback_redirect");
      throw new OauthError("invalid_client", "a web client cannot use loopback redirect URIs", 401);
    }
    const auth =
      meta.auth.method === "private_key_jwt"
        ? { token_endpoint_auth_method: "private_key_jwt" as const, jwks_uri: meta.auth.jwksUri, token_endpoint_auth_signing_alg: meta.auth.signingAlg }
        : { token_endpoint_auth_method: "none" as const, jwks_uri: null, token_endpoint_auth_signing_alg: null };
    const values = { client_name: meta.clientName, application_type: meta.applicationType, redirect_uris: meta.redirectUris, metadata_expires_at: plus(meta.maxAge * 1000), ...auth };
    return this.db
      .insertInto("oauth_clients")
      .values({ tenant_id: tenantId, client_id: clientId, kind: "cimd", ...values })
      .onConflict((oc) => oc.columns(["tenant_id", "client_id"]).doUpdateSet(values))
      .returning([...CLIENT_COLUMNS])
      .executeTakeFirstOrThrow();
  }

  /**
   * The client of a token request, authenticated by its registered method (ADR-071). `none`: public, no assertion allowed.
   * `private_key_jwt`: a jwt-bearer client assertion (RFC 7523 §2.2) signed with a key of its jwks_uri, its claims checked,
   * its jti used once. Any failure is `invalid_client` naming the failed check only. When the request has no client_id,
   * the assertion's subject names the client (RFC 7523 §3); a given client_id must match it.
   */
  async authenticatedClient(tenantId: string, origin: string, body: Record<string, unknown>): Promise<ClientRow> {
    const hasAssertion = body.client_assertion !== undefined || body.client_assertion_type !== undefined;
    const clientId = body.client_id === undefined && hasAssertion ? unverifiedSubject(body.client_assertion) : body.client_id;
    const client = await this.client(tenantId, clientId);
    if (client.token_endpoint_auth_method === "none") {
      if (hasAssertion) throw new OauthError("invalid_client", "client authentication failed (public client: no client_assertion expected)", 401);
      return client;
    }
    const logId = client.kind === "cimd" ? client.client_id : null;
    try {
      if (body.client_assertion_type !== ASSERTION_TYPE) throw new ClientAuthError(body.client_assertion === undefined ? "assertion_missing" : "assertion_type");
      const a = parseAssertion(body.client_assertion);
      if (client.token_endpoint_auth_signing_alg && a.alg !== client.token_endpoint_auth_signing_alg) throw new ClientAuthError("alg");
      const meta = authorizationServerMetadata(origin);
      const { jti, exp } = checkClaims(a.claims, client.client_id, [meta.token_endpoint, meta.issuer]);
      const key = await this.jwks.keyFor(client.jwks_uri!, a);
      if (!signatureValid(a, key)) throw new ClientAuthError("signature");
      // Single use: the jti is kept until the assertion could no longer pass the exp check.
      const ins = await this.db
        .insertInto("oauth_assertion_jtis")
        .values({ tenant_id: tenantId, client_id: client.id, jti_hash: createHash("sha256").update(`dt-mail/oauth-jti/v1|${jti}`, "utf8").digest(), expires_at: new Date((exp + CLOCK_SKEW_S) * 1000) })
        .onConflict((oc) => oc.columns(["client_id", "jti_hash"]).doNothing())
        .returning("client_id")
        .executeTakeFirst();
      if (!ins) throw new ClientAuthError("jti_replayed");
      return client;
    } catch (e) {
      if (!(e instanceof ClientAuthError)) throw e;
      const reason = e.detail ? `${e.failure}:${e.detail}` : e.failure;
      logRefusal("oauth_client_auth_failed", tenantId, logId, reason);
      throw new OauthError("invalid_client", `client authentication failed (${reason})`, 401);
    }
  }

  // ---------------------------------------------------------------- authorize and consent

  /**
   * Validates an authorization request. Errors before the redirect URI is trusted are thrown as OauthError with
   * `redirect = null` (shown as a page, never redirected); later ones carry the redirect to send the client back to.
   */
  async authorize(tenantId: string, origin: string, q: Record<string, unknown>): Promise<{ requestId: string } | { redirect: string }> {
    const client = await this.client(tenantId, q.client_id);
    const redirectUri = typeof q.redirect_uri === "string" ? q.redirect_uri : "";
    if (!redirectUri || !client.redirect_uris.some((r) => redirectUriMatches(r, redirectUri))) throw new OauthError("invalid_request", "redirect_uri is not registered for this client");
    const state = typeof q.state === "string" ? q.state : undefined;
    const back = (error: string, description: string) => ({ redirect: withParams(redirectUri, { error, error_description: description, ...(state !== undefined && state.length <= 500 ? { state } : {}), iss: origin }) });
    if (q.response_type !== "code") return back("unsupported_response_type", "only response_type=code");
    if (state !== undefined && state.length > 500) return back("invalid_request", "state too long");
    if (q.code_challenge_method !== "S256") return back("invalid_request", "PKCE with code_challenge_method=S256 is required");
    if (typeof q.code_challenge !== "string" || !PKCE_CHALLENGE.test(q.code_challenge)) return back("invalid_request", "code_challenge must be an S256 challenge");
    const resource = `${origin}${MCP_PATH}`;
    if (q.resource !== undefined && (typeof q.resource !== "string" || !sameResource(q.resource, resource))) return back("invalid_target", "resource must be the MCP endpoint");
    const id = newOauthSecret();
    await this.cleanup();
    await this.db
      .insertInto("oauth_requests")
      .values({ id_hash: oauthHash("request", id), tenant_id: tenantId, client_id: client.id, redirect_uri: redirectUri, scopes: normaliseScopes(q.scope), state: state ?? null, code_challenge: q.code_challenge, resource, expires_at: plus(REQUEST_TTL_MS) })
      .execute();
    return { requestId: id };
  }

  /** A pending request for the consent page; bound to the first user who opens it (anyone else: not found). */
  async pending(tenantId: string, userId: string, requestId: string): Promise<PendingRequest | null> {
    const row = await this.openRequest(this.db, tenantId, userId, requestId);
    if (!row) return null;
    const mailboxes = await this.db
      .selectFrom("mailboxes")
      .select((eb) => eb.fn.countAll<string>().as("n"))
      .where("tenant_id", "=", tenantId)
      .where("user_id", "=", userId)
      .where("status", "!=", "removing")
      .executeTakeFirstOrThrow();
    return {
      clientName: row.client_name,
      kind: row.kind,
      clientRegisteredAt: row.client_created_at,
      redirectHost: new URL(row.redirect_uri).host,
      loopbackOnly: row.redirect_uris.every(isLoopbackUri),
      scopes: row.scopes.filter(isOauthScope),
      mailboxCount: Number(mailboxes.n),
      expiresAt: row.expires_at,
    };
  }

  private async openRequest(db: Kysely<Database> | Transaction<Database>, tenantId: string, userId: string, requestId: string) {
    if (!OAUTH_SECRET.test(requestId)) return null;
    const idHash = oauthHash("request", requestId);
    // Bind on first open; a request someone else opened stays theirs.
    await db.updateTable("oauth_requests").set({ user_id: userId }).where("id_hash", "=", idHash).where("tenant_id", "=", tenantId).where("user_id", "is", null).execute();
    return (
      (await db
        .selectFrom("oauth_requests as r")
        .innerJoin("oauth_clients as c", "c.id", "r.client_id")
        .select(["r.id", "r.client_id", "r.redirect_uri", "r.scopes", "r.state", "r.code_challenge", "r.resource", "r.expires_at", "c.client_name", "c.kind", "c.redirect_uris", "c.created_at as client_created_at"])
        .where("r.id_hash", "=", idHash)
        .where("r.tenant_id", "=", tenantId)
        .where("r.user_id", "=", userId)
        .where("r.expires_at", ">", sql<Date>`now()`)
        .executeTakeFirst()) ?? null
    );
  }

  /**
   * The user's answer. The request is used up either way. Approve: a grant with the approved scopes (a subset of the
   * requested ones, always with `mail.read`) and a 60-second code. Returns where to send the browser.
   */
  async decide(tenantId: string, userId: string, origin: string, requestId: string, approve: boolean, scopes: string[] | undefined): Promise<string | null> {
    return this.db.transaction().execute(async (trx) => {
      const row = await this.openRequest(trx, tenantId, userId, requestId);
      if (!row) return null;
      const deleted = await trx.deleteFrom("oauth_requests").where("id", "=", row.id).executeTakeFirst();
      if (Number(deleted.numDeletedRows) !== 1) return null;
      const extra = { ...(row.state !== null ? { state: row.state } : {}), iss: origin };
      if (!approve) return withParams(row.redirect_uri, { error: "access_denied", error_description: "the user denied access", ...extra });
      const requested = new Set(row.scopes);
      // Opt-in scopes (`mail.send`) only when the user ticked them, i.e. the decision names them (ADR-076).
      const chosen = new Set<string>(scopes ?? row.scopes.filter((s) => !(OAUTH_OPT_IN_SCOPES as readonly string[]).includes(s)));
      if (![...chosen].every((s) => requested.has(s))) throw new OauthError("invalid_scope", "scopes must be a subset of the requested ones");
      chosen.add("mail.read");
      const granted = OAUTH_SCOPES.filter((s) => chosen.has(s));
      // One connection per app (Owner 2026-12-02): connecting the same app again (same name and redirect host, e.g.
      // Claude's Disconnect + Connect, which registers a new client each time) replaces the user's earlier grants of it.
      const redirectHost = new URL(row.redirect_uri).host;
      const earlier = await trx
        .selectFrom("oauth_grants")
        .select("id")
        .where("tenant_id", "=", tenantId)
        .where("user_id", "=", userId)
        .where("client_name", "=", row.client_name)
        .where("redirect_host", "=", redirectHost)
        .where("revoked_at", "is", null)
        .orderBy("id")
        .forUpdate()
        .execute();
      for (const g of earlier) await revokeGrant(trx, g.id, "user");
      const grant = await trx
        .insertInto("oauth_grants")
        .values({ tenant_id: tenantId, user_id: userId, client_id: row.client_id, client_name: row.client_name, redirect_host: redirectHost, scopes: granted })
        .returning("id")
        .executeTakeFirstOrThrow();
      const code = newOauthSecret();
      await trx
        .insertInto("oauth_codes")
        .values({ code_hash: oauthHash("code", code), tenant_id: tenantId, grant_id: grant.id, redirect_uri: row.redirect_uri, code_challenge: row.code_challenge, resource: row.resource, expires_at: plus(CODE_TTL_MS) })
        .execute();
      await trx.updateTable("oauth_clients").set({ last_used_at: sql`now()` }).where("id", "=", row.client_id).execute();
      return withParams(row.redirect_uri, { code, ...extra });
    });
  }

  // ---------------------------------------------------------------- token endpoint

  async token(tenantId: string, origin: string, body: Record<string, unknown>): Promise<IssuedTokens> {
    const resource = `${origin}${MCP_PATH}`;
    if (body.resource !== undefined && (typeof body.resource !== "string" || !sameResource(body.resource, resource))) throw new OauthError("invalid_target", "resource must be the MCP endpoint");
    // Only these two grants; urn:ietf:params:oauth:grant-type:jwt-bearer (in ChatGPT's document) is never served (ADR-071).
    if (body.grant_type === "authorization_code") return this.redeemCode(tenantId, origin, resource, body);
    if (body.grant_type === "refresh_token") return this.refresh(tenantId, origin, resource, body);
    throw new OauthError("unsupported_grant_type", "authorization_code or refresh_token");
  }

  private async redeemCode(tenantId: string, origin: string, resource: string, body: Record<string, unknown>): Promise<IssuedTokens> {
    const { code, code_verifier: verifier, redirect_uri: redirectUri } = body;
    if (typeof code !== "string" || !OAUTH_SECRET.test(code)) throw new OauthError("invalid_grant", "invalid code");
    if (typeof verifier !== "string" || !PKCE_VERIFIER.test(verifier)) throw new OauthError("invalid_request", "code_verifier required (43–128 characters)");
    const client = await this.authenticatedClient(tenantId, origin, body);
    // Errors are returned, not thrown, so the code's use and a reuse revocation commit (thrown errors roll back).
    const outcome = await this.db.transaction().execute(async (trx): Promise<IssuedTokens | OauthError> => {
      const row = await trx
        .selectFrom("oauth_codes as k")
        .innerJoin("oauth_grants as g", "g.id", "k.grant_id")
        .innerJoin("users as u", (j) => j.onRef("u.id", "=", "g.user_id").onRef("u.tenant_id", "=", "g.tenant_id"))
        .select(["k.code_hash", "k.grant_id", "k.redirect_uri", "k.code_challenge", "k.resource", "k.expires_at", "k.used_at", "g.client_id", "g.scopes", "g.revoked_at", "u.status"])
        .where("k.code_hash", "=", oauthHash("code", code))
        .where("k.tenant_id", "=", tenantId)
        .forUpdate("k")
        .executeTakeFirst();
      if (!row) return new OauthError("invalid_grant", "invalid code");
      if (row.used_at) {
        // A second use of a code: whoever holds it may have stolen it; everything issued from it goes (RFC 6749 §4.1.2).
        await revokeGrant(trx, row.grant_id, "code_reuse");
        return new OauthError("invalid_grant", "code already used");
      }
      await trx.updateTable("oauth_codes").set({ used_at: sql`now()` }).where("code_hash", "=", row.code_hash).execute();
      if (row.expires_at <= now() || row.revoked_at || row.status !== "active") return new OauthError("invalid_grant", "code expired or revoked");
      if (row.client_id !== client.id) return new OauthError("invalid_grant", "code was issued to another client");
      if (redirectUri !== row.redirect_uri) return new OauthError("invalid_grant", "redirect_uri differs from the authorization request");
      if (row.resource !== resource) return new OauthError("invalid_target", "resource differs from the authorization request");
      if (s256(verifier) !== row.code_challenge) return new OauthError("invalid_grant", "PKCE verification failed");
      return issue(trx, tenantId, row.grant_id, row.scopes, resource, null);
    });
    if (outcome instanceof OauthError) throw outcome;
    return outcome;
  }

  private async refresh(tenantId: string, origin: string, resource: string, body: Record<string, unknown>): Promise<IssuedTokens> {
    const token = body.refresh_token;
    if (typeof token !== "string" || !OAUTH_SECRET.test(token)) throw new OauthError("invalid_grant", "invalid refresh token");
    const client = await this.authenticatedClient(tenantId, origin, body);
    // The grant is revoked inside the transaction; the error is thrown after it commits, so the revocation stays.
    const outcome = await this.db.transaction().execute(async (trx): Promise<IssuedTokens | OauthError> => {
      const row = await trx
        .selectFrom("oauth_tokens as t")
        .innerJoin("oauth_grants as g", "g.id", "t.grant_id")
        .innerJoin("users as u", (j) => j.onRef("u.id", "=", "g.user_id").onRef("u.tenant_id", "=", "g.tenant_id"))
        .select(["t.token_hash", "t.grant_id", "t.scopes", "t.expires_at", "t.rotated_at", "t.revoked_at", "g.client_id", "g.created_at as grant_created_at", "g.revoked_at as grant_revoked_at", "u.status"])
        .where("t.token_hash", "=", oauthHash("refresh", token))
        .where("t.kind", "=", "refresh")
        .where("t.tenant_id", "=", tenantId)
        .forUpdate("t")
        .executeTakeFirst();
      if (!row || row.grant_revoked_at || row.revoked_at || row.status !== "active") return new OauthError("invalid_grant", "invalid refresh token");
      if (row.client_id !== client.id) return new OauthError("invalid_grant", "refresh token was issued to another client");
      if (row.rotated_at && Date.now() - row.rotated_at.getTime() > REFRESH_GRACE_MS) {
        await revokeGrant(trx, row.grant_id, "token_reuse");
        return new OauthError("invalid_grant", "refresh token already used");
      }
      if (row.expires_at <= now()) return new OauthError("invalid_grant", "refresh token expired");
      if (row.grant_created_at.getTime() + GRANT_MAX_MS <= Date.now()) {
        await revokeGrant(trx, row.grant_id, "expired");
        return new OauthError("invalid_grant", "the grant has expired");
      }
      let scopes = row.scopes;
      if (body.scope !== undefined) {
        const asked = typeof body.scope === "string" ? body.scope.split(" ").filter((s) => s && s !== "offline_access") : [];
        if (!asked.length || !asked.every((s) => row.scopes.includes(s))) return new OauthError("invalid_scope", "scope cannot be widened");
        scopes = OAUTH_SCOPES.filter((s) => asked.includes(s));
      }
      if (!row.rotated_at) await trx.updateTable("oauth_tokens").set({ rotated_at: sql`now()` }).where("token_hash", "=", row.token_hash).execute();
      else {
        // Replayed inside the grace (a lost response): the pair issued at the first use — and anything issued from it since —
        // is revoked before a new pair is issued, so the grant never forks into two live token chains.
        await trx.updateTable("oauth_tokens").set({ revoked_at: sql`now()` }).where("grant_id", "=", row.grant_id).where("created_at", ">=", row.rotated_at).where("revoked_at", "is", null).execute();
      }
      return issue(trx, tenantId, row.grant_id, scopes, resource, row.grant_created_at);
    });
    if (outcome instanceof OauthError) throw outcome;
    return outcome;
  }

  // ---------------------------------------------------------------- revocation and resource side

  /** RFC 7009: a refresh token revokes its whole grant, an access token only itself. Unknown tokens are no error. */
  async revoke(tenantId: string, token: unknown): Promise<void> {
    if (typeof token !== "string" || !OAUTH_SECRET.test(token)) return;
    const refresh = await this.db.selectFrom("oauth_tokens").select("grant_id").where("token_hash", "=", oauthHash("refresh", token)).where("kind", "=", "refresh").where("tenant_id", "=", tenantId).executeTakeFirst();
    if (refresh) {
      await this.db.transaction().execute((trx) => revokeGrant(trx, refresh.grant_id, "user"));
      return;
    }
    await this.db.updateTable("oauth_tokens").set({ revoked_at: sql`now()` }).where("token_hash", "=", oauthHash("access", token)).where("kind", "=", "access").where("tenant_id", "=", tenantId).where("revoked_at", "is", null).execute();
  }

  /**
   * The caller behind an MCP access token on this tenant's resource, or null (unknown, expired, revoked, other tenant,
   * other resource, inactive user). Every MCP request calls this, so a revocation counts from the next request.
   */
  async verifyAccessToken(tenantId: string, origin: string, token: string): Promise<McpPrincipal | null> {
    if (!OAUTH_SECRET.test(token)) return null;
    const row = await this.db
      .selectFrom("oauth_tokens as t")
      .innerJoin("oauth_grants as g", "g.id", "t.grant_id")
      .innerJoin("users as u", (j) => j.onRef("u.id", "=", "g.user_id").onRef("u.tenant_id", "=", "g.tenant_id"))
      .select(["g.id as grant_id", "g.user_id", "g.last_used_at", "t.scopes", "t.resource"])
      .where("t.token_hash", "=", oauthHash("access", token))
      .where("t.kind", "=", "access")
      .where("t.tenant_id", "=", tenantId)
      .where("t.revoked_at", "is", null)
      .where("t.expires_at", ">", sql<Date>`now()`)
      .where("g.revoked_at", "is", null)
      .where("u.status", "=", "active")
      .executeTakeFirst();
    if (!row || !sameResource(row.resource, `${origin}${MCP_PATH}`)) return null;
    if (!row.last_used_at || Date.now() - row.last_used_at.getTime() > 60_000) {
      await this.db.updateTable("oauth_grants").set({ last_used_at: sql`now()` }).where("id", "=", row.grant_id).execute();
    }
    return { tenantId, userId: row.user_id, grantId: row.grant_id, scopes: row.scopes.filter(isOauthScope) };
  }

  // ---------------------------------------------------------------- connected apps

  async connectedApps(tenantId: string, userId: string): Promise<ConnectedApp[]> {
    const rows = await this.db
      .selectFrom("oauth_grants")
      .select(["id", "client_name", "redirect_host", "scopes", "created_at", "last_used_at"])
      .where("tenant_id", "=", tenantId)
      .where("user_id", "=", userId)
      .where("revoked_at", "is", null)
      .where("created_at", ">", sql<Date>`now() - make_interval(secs => ${GRANT_MAX_MS / 1000})`)
      .orderBy("created_at", "desc")
      .orderBy("id")
      .execute();
    return rows.map((r) => ({ id: r.id, clientName: r.client_name, redirectHost: r.redirect_host, scopes: r.scopes, createdAt: r.created_at, lastUsedAt: r.last_used_at }));
  }

  /**
   * Takes one scope away from a live grant of the caller, and from its live tokens at once (ADR-076: "mail.send" per app
   * in Povezane aplikacije). Removing `mail.send` cancels the app's sends still waiting. `mail.read` cannot be removed
   * (revoke the app instead). False when the grant is not theirs, revoked, or does not hold the scope.
   */
  async removeScope(tenantId: string, userId: string, grantId: string, scope: OauthScope): Promise<boolean> {
    if (scope === "mail.read") return false;
    return this.db.transaction().execute(async (trx) => {
      const g = await trx.selectFrom("oauth_grants").select(["id", "scopes"]).where("id", "=", grantId).where("tenant_id", "=", tenantId).where("user_id", "=", userId).where("revoked_at", "is", null).forUpdate().executeTakeFirst();
      if (!g || !g.scopes.includes(scope)) return false;
      await trx.updateTable("oauth_grants").set({ scopes: g.scopes.filter((s) => s !== scope) }).where("id", "=", g.id).execute();
      await trx
        .updateTable("oauth_tokens")
        .set({ scopes: sql<string[]>`array_remove(scopes, ${scope})` })
        .where("grant_id", "=", g.id)
        .where("revoked_at", "is", null)
        .execute();
      if (scope === "mail.send") await cancelAppSends(trx, { grantId: g.id }, "app_scope_removed");
      await trx.insertInto("audit_log").values({ tenant_id: tenantId, user_id: userId, action: "oauth.scope_removed", target: `grant:${g.id}` }).execute();
      return true;
    });
  }

  /** The account switch "Dovoli povezanim aplikacijam pošiljanje" (ADR-076). */
  async sendEnabled(tenantId: string, userId: string): Promise<boolean> {
    const u = await this.db.selectFrom("users").select("mcp_send_enabled").where("tenant_id", "=", tenantId).where("id", "=", userId).executeTakeFirstOrThrow();
    return u.mcp_send_enabled;
  }

  /** Turns the account switch on or off; off cancels every app send still waiting. */
  async setSendEnabled(tenantId: string, userId: string, enabled: boolean): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const r = await trx.updateTable("users").set({ mcp_send_enabled: enabled, updated_at: new Date() }).where("tenant_id", "=", tenantId).where("id", "=", userId).where("mcp_send_enabled", "<>", enabled).executeTakeFirst();
      if (Number(r.numUpdatedRows) === 0) return;
      if (!enabled) await cancelAppSends(trx, { tenantId, userId }, "app_send_off");
      await trx.insertInto("audit_log").values({ tenant_id: tenantId, user_id: userId, action: enabled ? "mcp.send_enabled" : "mcp.send_disabled", target: `user:${userId}` }).execute();
    });
  }

  /** Revokes one of the caller's grants and every token of it; false when it is not theirs or already revoked. */
  async revokeApp(tenantId: string, userId: string, grantId: string): Promise<boolean> {
    return this.db.transaction().execute(async (trx) => {
      const g = await trx.selectFrom("oauth_grants").select("id").where("id", "=", grantId).where("tenant_id", "=", tenantId).where("user_id", "=", userId).where("revoked_at", "is", null).forUpdate().executeTakeFirst();
      if (!g) return false;
      await revokeGrant(trx, g.id, "user");
      return true;
    });
  }

  // ---------------------------------------------------------------- housekeeping

  /** Deletes expired requests, codes and tokens and unused DCR clients; at most once per 10 minutes per process. */
  async cleanup(force = false): Promise<void> {
    if (!force && Date.now() - this.lastCleanup < 10 * 60_000) return;
    this.lastCleanup = Date.now();
    await this.db.deleteFrom("oauth_requests").where("expires_at", "<", sql<Date>`now()`).execute();
    await this.db.deleteFrom("oauth_codes").where("expires_at", "<", sql<Date>`now() - interval '1 hour'`).execute();
    await this.db.deleteFrom("oauth_tokens").where("expires_at", "<", sql<Date>`now() - interval '1 day'`).execute();
    await this.db.deleteFrom("oauth_assertion_jtis").where("expires_at", "<", sql<Date>`now()`).execute();
    await this.db
      .deleteFrom("oauth_clients as c")
      .where("c.kind", "=", "dcr")
      .where("c.created_at", "<", sql<Date>`now() - make_interval(secs => ${UNUSED_CLIENT_MS / 1000})`)
      .where((eb) => eb.not(eb.exists(eb.selectFrom("oauth_grants as g").select("g.id").whereRef("g.client_id", "=", "c.id"))))
      .execute();
  }
}

async function revokeGrant(trx: Transaction<Database>, grantId: string, reason: "user" | "token_reuse" | "code_reuse" | "user_disabled" | "expired"): Promise<void> {
  await trx.updateTable("oauth_grants").set({ revoked_at: sql`now()`, revoked_reason: reason }).where("id", "=", grantId).where("revoked_at", "is", null).execute();
  await trx.updateTable("oauth_tokens").set({ revoked_at: sql`now()` }).where("grant_id", "=", grantId).where("revoked_at", "is", null).execute();
  // Its sends still in the undo window are cancelled with it (ADR-076).
  await cancelAppSends(trx, { grantId }, "app_revoked");
}

/** A new access + refresh token pair. The refresh token lives 60 days from now, never past the grant's 180 days. */
async function issue(trx: Transaction<Database>, tenantId: string, grantId: string, scopes: string[], resource: string, grantCreatedAt: Date | null): Promise<IssuedTokens> {
  const access = newOauthSecret();
  const refresh = newOauthSecret();
  const refreshEnd = Math.min(Date.now() + REFRESH_IDLE_MS, (grantCreatedAt?.getTime() ?? Date.now()) + GRANT_MAX_MS);
  await trx
    .insertInto("oauth_tokens")
    .values([
      { token_hash: oauthHash("access", access), tenant_id: tenantId, grant_id: grantId, kind: "access", scopes, resource, expires_at: plus(ACCESS_TTL_S * 1000) },
      { token_hash: oauthHash("refresh", refresh), tenant_id: tenantId, grant_id: grantId, kind: "refresh", scopes, resource, expires_at: new Date(refreshEnd) },
    ])
    .execute();
  await trx.updateTable("oauth_grants").set({ last_used_at: sql`now()` }).where("id", "=", grantId).execute();
  return { access_token: access, token_type: "Bearer", expires_in: ACCESS_TTL_S, refresh_token: refresh, scope: scopes.join(" ") };
}

/** Adds query parameters to a redirect URI, keeping its own query. */
export function withParams(uri: string, params: Record<string, string>): string {
  const url = new URL(uri);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return url.toString();
}
