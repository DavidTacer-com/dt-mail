import { Inject, Injectable } from "@nestjs/common";
import { sql, type Database, type DevicePlatform, type Kysely, type Transaction } from "@dt-mail/db";
import { normalizeAddress, resolveServerProfile, systemMxLookup, type MxLookup } from "@dt-mail/mail-servers";
import { replaceCredential, storeCredential } from "@dt-mail/vault";
import { ApiException } from "../common/errors.js";
import { DB } from "../db/db.module.js";
import { IMAP_LOGIN, type ImapLogin } from "./imap-login.js";
import { ipKey, SignInRateLimit } from "./rate-limit.js";
import { ACCESS_TTL_MS, nativeTokenHash, newToken, REFRESH_GRACE_MS, REFRESH_IDLE_MS, SESSION_IDLE_MS, SESSION_MAX_MS, tokenHash } from "./tokens.js";
import { VAULT, type VaultRef } from "./vault.provider.js";

/** Injection token of the MX lookup; tests replace it (no real DNS). */
export const MX_LOOKUP = Symbol("MX_LOOKUP");
export const defaultMxLookup = (): MxLookup => systemMxLookup();

export type ClientKind = { kind: "web" } | { kind: "native"; platform: Exclude<DevicePlatform, "web"> };

export interface SignInInput {
  client: ClientKind;
  tenantId: string;
  email: string;
  password: string;
  deviceName: string;
  userAgent: string | undefined;
  ip: string;
}

export interface IssuedTokens {
  /** Web: the cookie token. */
  cookie?: string;
  /** Native: access and refresh tokens with their ends. */
  access?: { token: string; expiresAt: Date };
  refresh?: { token: string; expiresAt: Date };
  /** Row id of the refresh token (rotation links to it). */
  refreshSessionId?: string;
}

export interface SignInResult {
  tokens: IssuedTokens;
  deviceId: string;
  userId: string;
  mailboxId: string;
  created: boolean;
}

/** One message for every credential failure (wrong password, unknown server, invalid address): nothing to probe. */
const INVALID = () => new ApiException("unauthenticated", "Invalid email or password");

@Injectable()
export class SignInService {
  private readonly limits: SignInRateLimit;

  constructor(
    @Inject(DB) private readonly db: Kysely<Database>,
    @Inject(VAULT) private readonly vault: VaultRef,
    @Inject(IMAP_LOGIN) private readonly login: ImapLogin,
    @Inject(MX_LOOKUP) private readonly mx: MxLookup,
  ) {
    this.limits = new SignInRateLimit(db);
  }

  /**
   * ADR-012: address → server profile → IMAP login → find or create user and primary mailbox, store or replace the
   * credential → new device and session. No DT Mail password exists.
   */
  async signIn(input: SignInInput): Promise<SignInResult> {
    const { tenantId } = input;
    // Limit first, before any DNS or IMAP work. Keys: the canonical address (any case) and the client IP (/64).
    const address = (normalizeAddress(input.email)?.address ?? input.email.trim()).toLowerCase();
    const keys = { address, ip: ipKey(input.ip) };
    const reservation = await this.limits.reserve(tenantId, keys);
    if (reservation.retryAfter > 0) {
      throw Object.assign(new ApiException("rate_limited", "Too many sign-in attempts"), { retryAfter: reservation.retryAfter });
    }
    // From here every exit either keeps the reserved attempt (a failed password counts) or gives it back.
    const unavailable = async (message: string): Promise<never> => {
      await this.limits.release(reservation.ids);
      throw new ApiException("unavailable", message);
    };

    const resolution = await resolveServerProfile(this.db, { tenantId, address: input.email }, this.mx);
    if (resolution.kind === "dns_error") return unavailable("Mail server lookup failed");
    if (resolution.kind === "none") throw INVALID();
    const { profile } = resolution;
    const existing = await this.findMailbox(this.db, tenantId, address);
    // An existing account signs in only through its own server, with its stored login name, through one of its
    // sign-in mailboxes (ADR-052), and only while the user is active: otherwise another server (forged MX) or a further
    // mailbox of the account could replace its password.
    if (existing && !this.mayUse(existing, profile.id)) throw INVALID();
    const result = await this.login(profile.imap, existing?.username ?? resolution.address, input.password);
    if (result === "unavailable") return unavailable("Mail server unavailable");
    if (result === "invalid_credentials") throw INVALID();
    let vault;
    try {
      vault = this.vault.get();
    } catch {
      process.stderr.write(`${JSON.stringify({ msg: "vault not available", where: "sign-in" })}\n`);
      return unavailable("Credential store unavailable");
    }
    await this.limits.succeeded(tenantId, keys, reservation.ids);

    try {
      return await this.createOrEnter(input, tenantId, address, profile, resolution, vault);
    } catch (error) {
      // A sign-in or primary index: markers out of step (only a manual fix could cause it). Never a 500 whose message
      // names the address.
      const constraint = (error as { constraint?: unknown }).constraint;
      if ((error as { code?: unknown }).code === "23505" && (constraint === "mailboxes_tenant_primary_address" || constraint === "mailboxes_tenant_sign_in_address")) throw INVALID();
      throw error;
    }
  }

  /**
   * Enters the account the address signs in to (replacing that mailbox's credential; the primary or an earlier primary,
   * ADR-052) or creates the account with it as primary.
   */
  private async createOrEnter(
    input: SignInInput,
    tenantId: string,
    address: string,
    profile: { id: string },
    resolution: { address: string },
    vault: ReturnType<VaultRef["get"]>,
  ): Promise<SignInResult> {
    const out = await this.db.transaction().execute(async (trx) => {
      // Lock the address's mailbox row (or its absence, via the unique index) against a concurrent first sign-in.
      await sql`select pg_advisory_xact_lock(hashtextextended(${`signin:${tenantId}:${address}`}, 0))`.execute(trx);
      const existing = await this.findMailbox(trx, tenantId, address);
      // Created or changed by a concurrent request since the check above: apply the same rules again.
      if (existing && !this.mayUse(existing, profile.id)) throw INVALID();
      let userId: string;
      let mailboxId: string;
      const created = !existing;
      if (existing) {
        userId = existing.user_id;
        mailboxId = existing.id;
        // Password changed on the server, or simply the same one: the stored credential follows the last sign-in.
        await replaceCredential(trx, vault, { id: existing.credential_id!, tenantId, userId }, input.password);
        await trx.updateTable("mailboxes").set({ status: "active", paused_at: null, cache_purged_at: null, updated_at: sql`now()` }).where("id", "=", mailboxId).execute();
      } else {
        userId = (await trx.insertInto("users").values({ tenant_id: tenantId }).returning("id").executeTakeFirstOrThrow()).id;
        const credentialId = await storeCredential(trx, vault, { tenantId, userId, purpose: "mailbox_password", secret: input.password });
        mailboxId = (
          await trx
            .insertInto("mailboxes")
            .values({ tenant_id: tenantId, user_id: userId, address: resolution.address, mail_server_id: profile.id, username: resolution.address, credential_id: credentialId, is_primary: true, sign_in: true })
            .returning("id")
            .executeTakeFirstOrThrow()
        ).id;
        await trx.updateTable("users").set({ primary_mailbox_id: mailboxId }).where("id", "=", userId).execute();
        await trx.insertInto("audit_log").values([
          { tenant_id: tenantId, user_id: userId, action: "user.created", target: `user:${userId}` },
          { tenant_id: tenantId, user_id: userId, action: "mailbox.created", target: `mailbox:${mailboxId}` },
        ]).execute();
      }
      const platform = input.client.kind === "web" ? "web" : input.client.platform;
      const device = await trx
        .insertInto("devices")
        .values({ tenant_id: tenantId, user_id: userId, name: input.deviceName, platform })
        .returning("id")
        .executeTakeFirstOrThrow();
      const tokens = await this.issue(trx, { tenantId, userId, deviceId: device.id, userAgent: input.userAgent }, input.client.kind);
      return { userId, mailboxId, created, tokens, deviceId: device.id };
    });
    return out;
  }

  private findMailbox(db: Kysely<Database>, tenantId: string, address: string) {
    return db
      .selectFrom("mailboxes as m")
      .innerJoin("users as u", "u.id", "m.user_id")
      .select(["m.id", "m.user_id", "m.credential_id", "m.username", "m.mail_server_id", "u.status as user_status"])
      .where("m.tenant_id", "=", tenantId)
      .where(sql`lower(m.address)`, "=", address)
      // Only an account's sign-in mailboxes (its primary and earlier primaries, ADR-052; unique per address) are sign-in
      // identities. The same address attached by other accounts as a further mailbox (or on a manual server) does not
      // stop a sign-in: without a sign-in row for it, sign-in creates the account (ADR-037, Owner 2026-11-28: "sign-in
      // always works"). A removed mailbox has lost the marker in the removal's transaction.
      .where("m.sign_in", "=", true)
      .where("m.status", "<>", "removing")
      .executeTakeFirst();
  }

  private mayUse(m: { mail_server_id: string; user_status: string }, profileId: string): boolean {
    return m.mail_server_id === profileId && m.user_status === "active";
  }

  /** New tokens for a device: one cookie session (web) or an access + refresh pair (native). */
  private async issue(
    trx: Transaction<Database>,
    who: { tenantId: string; userId: string; deviceId: string; userAgent: string | undefined },
    kind: "web" | "native",
  ): Promise<IssuedTokens> {
    const now = Date.now();
    const base = { tenant_id: who.tenantId, user_id: who.userId, device_id: who.deviceId, user_agent: who.userAgent?.slice(0, 512) ?? null };
    const insert = async (k: "cookie" | "access" | "refresh", token: string, expires: Date, max: Date) => {
      const hash = k === "cookie" ? tokenHash(token) : nativeTokenHash(k, token);
      const row = await trx
        .insertInto("sessions")
        .values({ ...base, kind: k, token_hash: hash, expires_at: expires, max_expires_at: max })
        .returning("id")
        .executeTakeFirstOrThrow();
      return row.id;
    };
    let tokens: IssuedTokens;
    let auditId: string;
    if (kind === "web") {
      const cookie = newToken();
      auditId = await insert("cookie", cookie, new Date(now + SESSION_IDLE_MS), new Date(now + SESSION_MAX_MS));
      tokens = { cookie };
    } else {
      const access = { token: newToken(), expiresAt: new Date(now + ACCESS_TTL_MS) };
      const refresh = { token: newToken(), expiresAt: new Date(now + REFRESH_IDLE_MS) };
      await insert("access", access.token, access.expiresAt, access.expiresAt);
      // Each rotation is a new row with a fresh 60-day end; the row itself never slides.
      auditId = await insert("refresh", refresh.token, refresh.expiresAt, refresh.expiresAt);
      tokens = { access, refresh, refreshSessionId: auditId };
    }
    await trx.insertInto("audit_log").values({ tenant_id: who.tenantId, user_id: who.userId, action: "session.created", target: `session:${auditId}` }).execute();
    return tokens;
  }

  /**
   * Refresh rotation (native): a valid refresh token is replaced by a new pair and kept, revoked, with `replaced_by`.
   * A refresh token that was already rotated means two parties hold it: the whole device is revoked (all its
   * tokens), and the call fails like an unknown token.
   */
  async refresh(tenantId: string, token: string, userAgent: string | undefined): Promise<IssuedTokens> {
    const hash = nativeTokenHash("refresh", token);
    return this.db.transaction().execute(async (trx) => {
      // Lock order everywhere: device, then its sessions (revokeDeviceIn does the same), so a refresh and a sign-out
      // of the same device cannot deadlock.
      const found = await trx
        .selectFrom("sessions")
        .select(["device_id"])
        .where("token_hash", "=", hash)
        .where("tenant_id", "=", tenantId)
        .where("kind", "=", "refresh")
        .executeTakeFirst();
      if (!found?.device_id) throw new ApiException("unauthenticated", "Invalid refresh token");
      await trx.selectFrom("devices").select("id").where("id", "=", found.device_id).forUpdate().execute();
      const row = await trx
        .selectFrom("sessions as s")
        .innerJoin("devices as d", "d.id", "s.device_id")
        .innerJoin("users as u", "u.id", "s.user_id")
        .select([
          "s.id",
          "s.user_id",
          "s.device_id",
          "s.revoked_at",
          "s.replaced_by",
          "d.revoked_at as device_revoked_at",
          "u.status",
          sql<boolean>`s.expires_at > now()`.as("live"),
          sql<boolean>`s.revoked_at > now() - make_interval(secs => ${REFRESH_GRACE_MS / 1000})`.as("recently_rotated"),
        ])
        .where("s.token_hash", "=", hash)
        .where("s.tenant_id", "=", tenantId)
        .where("s.kind", "=", "refresh")
        .forUpdate("s")
        .executeTakeFirst();
      if (!row || !row.device_id) throw new ApiException("unauthenticated", "Invalid refresh token");
      if (row.revoked_at) {
        if (row.replaced_by && !row.device_revoked_at) {
          // Just rotated and its replacement not used yet: a parallel or retried refresh of the same client (lost
          // response), not theft. Refused, but the device lives.
          if (row.recently_rotated && (await this.unusedReplacement(trx, row.replaced_by))) throw new ApiException("unauthenticated", "Invalid refresh token");
          await this.revokeDeviceIn(trx, tenantId, row.user_id, row.device_id, "device.revoked_reuse");
          // Committed even though the call fails: the transaction returns normally and the error is thrown after it.
          return null;
        }
        throw new ApiException("unauthenticated", "Invalid refresh token");
      }
      if (!row.live || row.device_revoked_at || row.status !== "active") throw new ApiException("unauthenticated", "Invalid refresh token");
      await trx.updateTable("devices").set({ last_seen_at: sql`now()` }).where("id", "=", row.device_id).execute();
      const tokens = await this.issue(trx, { tenantId, userId: row.user_id, deviceId: row.device_id, userAgent }, "native");
      await trx.updateTable("sessions").set({ revoked_at: sql`now()`, replaced_by: tokens.refreshSessionId! }).where("id", "=", row.id).execute();
      return tokens;
    }).then((tokens) => {
      if (!tokens) throw new ApiException("unauthenticated", "Invalid refresh token");
      return tokens;
    });
  }

  /** The replacement refresh token is still unrotated (nobody has used it yet). */
  private async unusedReplacement(trx: Transaction<Database>, id: string): Promise<boolean> {
    const r = await trx.selectFrom("sessions").select("revoked_at").where("id", "=", id).executeTakeFirst();
    return !!r && r.revoked_at === null;
  }

  /** Revokes a device of the user and every token of it. False when the device is not the user's (or unknown). */
  async revokeDevice(tenantId: string, userId: string, deviceId: string): Promise<boolean> {
    return this.db.transaction().execute((trx) => this.revokeDeviceIn(trx, tenantId, userId, deviceId, "device.revoked"));
  }

  private async revokeDeviceIn(trx: Transaction<Database>, tenantId: string, userId: string, deviceId: string, action: string): Promise<boolean> {
    const r = await trx
      .updateTable("devices")
      .set({ revoked_at: sql`now()` })
      .where("id", "=", deviceId)
      .where("tenant_id", "=", tenantId)
      .where("user_id", "=", userId)
      .where("revoked_at", "is", null)
      .executeTakeFirst();
    if (r.numUpdatedRows === 0n) return false;
    await trx.updateTable("sessions").set({ revoked_at: sql`now()` }).where("device_id", "=", deviceId).where("revoked_at", "is", null).execute();
    await trx.insertInto("audit_log").values({ tenant_id: tenantId, user_id: userId, action, target: `device:${deviceId}` }).execute();
    return true;
  }

  async signOut(tenantId: string, userId: string, sessionId: string): Promise<void> {
    const r = await this.db
      .updateTable("sessions")
      .set({ revoked_at: sql`now()` })
      .where("id", "=", sessionId)
      .where("tenant_id", "=", tenantId)
      .where("user_id", "=", userId)
      .where("revoked_at", "is", null)
      .executeTakeFirst();
    if (r.numUpdatedRows === 0n) return;
    await this.db.insertInto("audit_log").values({ tenant_id: tenantId, user_id: userId, action: "session.revoked", target: `session:${sessionId}` }).execute();
  }
}
