import { Inject, Injectable } from "@nestjs/common";
import { sql, type Database, type Kysely } from "@dt-mail/db";
import { resolveServerProfile, systemMxLookup, type MxLookup } from "@dt-mail/mail-servers";
import { replaceCredential, storeCredential } from "@dt-mail/vault";
import { ApiException } from "../common/errors.js";
import { DB } from "../db/db.module.js";
import { IMAP_LOGIN, type ImapLogin } from "./imap-login.js";
import { SignInRateLimit } from "./rate-limit.js";
import { newToken, SESSION_IDLE_MS, SESSION_MAX_MS, tokenHash } from "./tokens.js";
import { VAULT, type VaultRef } from "./vault.provider.js";

/** Injection token of the MX lookup; tests replace it (no real DNS). */
export const MX_LOOKUP = Symbol("MX_LOOKUP");
export const defaultMxLookup = (): MxLookup => systemMxLookup();

export interface SignInInput {
  tenantId: string;
  email: string;
  password: string;
  deviceName: string;
  userAgent: string | undefined;
  ip: string;
}

export interface SignInResult {
  token: string;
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
    const resolution = await resolveServerProfile(this.db, { tenantId, address: input.email }, this.mx);
    // Rate-limit keys: the canonical address when there is one, so "Ana@X.com" and "ana@x.com" count together.
    const address = resolution.kind === "found" ? resolution.address.toLowerCase() : input.email.trim().toLowerCase();
    const keys = { address, ip: input.ip };
    const wait = await this.limits.retryAfter(tenantId, keys);
    if (wait > 0) throw Object.assign(new ApiException("rate_limited", "Too many sign-in attempts"), { retryAfter: wait });

    if (resolution.kind === "dns_error") throw new ApiException("unavailable", "Mail server lookup failed");
    if (resolution.kind === "none") {
      await this.limits.recordFailure(tenantId, keys);
      throw INVALID();
    }
    const { profile } = resolution;
    const result = await this.login(profile.imap, resolution.address, input.password);
    if (result === "unavailable") throw new ApiException("unavailable", "Mail server unavailable");
    if (result === "invalid_credentials") {
      await this.limits.recordFailure(tenantId, keys);
      throw INVALID();
    }
    let vault;
    try {
      vault = this.vault.get();
    } catch {
      process.stderr.write(`${JSON.stringify({ msg: "vault not available", where: "sign-in" })}\n`);
      throw new ApiException("unavailable", "Credential store unavailable");
    }
    await this.limits.clearAddress(tenantId, address);

    const token = newToken();
    const out = await this.db.transaction().execute(async (trx) => {
      // Lock the address's mailbox row (or its absence, via the unique index) against a concurrent first sign-in.
      await sql`select pg_advisory_xact_lock(hashtextextended(${`signin:${tenantId}:${address}`}, 0))`.execute(trx);
      const existing = await trx
        .selectFrom("mailboxes")
        .select(["id", "user_id", "credential_id"])
        .where("tenant_id", "=", tenantId)
        .where(sql`lower(address)`, "=", address)
        .executeTakeFirst();
      let userId: string;
      let mailboxId: string;
      const created = !existing;
      if (existing) {
        userId = existing.user_id;
        mailboxId = existing.id;
        // Password changed on the server, or simply the same one: the stored credential follows the last sign-in.
        await replaceCredential(trx, vault, { id: existing.credential_id, tenantId, userId }, input.password);
        await trx.updateTable("mailboxes").set({ status: "active", updated_at: sql`now()` }).where("id", "=", mailboxId).execute();
      } else {
        userId = (await trx.insertInto("users").values({ tenant_id: tenantId }).returning("id").executeTakeFirstOrThrow()).id;
        const credentialId = await storeCredential(trx, vault, { tenantId, userId, purpose: "mailbox_password", secret: input.password });
        mailboxId = (
          await trx
            .insertInto("mailboxes")
            .values({ tenant_id: tenantId, user_id: userId, address: resolution.address, mail_server_id: profile.id, username: resolution.address, credential_id: credentialId })
            .returning("id")
            .executeTakeFirstOrThrow()
        ).id;
        await trx.updateTable("users").set({ primary_mailbox_id: mailboxId }).where("id", "=", userId).execute();
        await trx.insertInto("audit_log").values([
          { tenant_id: tenantId, user_id: userId, action: "user.created", target: `user:${userId}` },
          { tenant_id: tenantId, user_id: userId, action: "mailbox.created", target: `mailbox:${mailboxId}` },
        ]).execute();
      }
      const device = await trx
        .insertInto("devices")
        .values({ tenant_id: tenantId, user_id: userId, name: input.deviceName, platform: "web" })
        .returning("id")
        .executeTakeFirstOrThrow();
      const now = Date.now();
      const session = await trx
        .insertInto("sessions")
        .values({
          tenant_id: tenantId,
          user_id: userId,
          device_id: device.id,
          token_hash: tokenHash(token),
          user_agent: input.userAgent?.slice(0, 512) ?? null,
          expires_at: new Date(now + SESSION_IDLE_MS),
          max_expires_at: new Date(now + SESSION_MAX_MS),
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      await trx.insertInto("audit_log").values({ tenant_id: tenantId, user_id: userId, action: "session.created", target: `session:${session.id}` }).execute();
      return { userId, mailboxId, created };
    });
    return { token, ...out };
  }

  async signOut(tenantId: string, userId: string, sessionId: string): Promise<void> {
    await this.db
      .updateTable("sessions")
      .set({ revoked_at: sql`now()` })
      .where("id", "=", sessionId)
      .where("tenant_id", "=", tenantId)
      .where("user_id", "=", userId)
      .where("revoked_at", "is", null)
      .execute();
    await this.db.insertInto("audit_log").values({ tenant_id: tenantId, user_id: userId, action: "session.revoked", target: `session:${sessionId}` }).execute();
  }
}
