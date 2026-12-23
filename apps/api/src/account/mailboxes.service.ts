import { randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { recordChange, sql, type Database, type Kysely, type TlsMode, type Transaction } from "@dt-mail/db";
import {
  getServerProfile,
  isPublicAddress,
  normalizeAddress,
  normalizeHost,
  pinProfile,
  resolveServerProfile,
  ServerNotAllowedError,
  systemHostLookup,
  type Endpoint,
  type HostLookup,
  type MxLookup,
  type ServerProfile,
} from "@dt-mail/mail-servers";
import { replaceCredential, storeCredential } from "@dt-mail/vault";
import { IMAP_LOGIN, type ImapLogin } from "../auth/imap-login.js";
import type { Principal } from "../auth/principal.js";
import { ipKey, SignInRateLimit, type RateKeys, type Reservation } from "../auth/rate-limit.js";
import { MX_LOOKUP } from "../auth/sign-in.service.js";
import { SMTP_LOGIN, type SmtpLogin } from "../auth/smtp-login.js";
import { VAULT, type VaultRef } from "../auth/vault.provider.js";
import { ApiException, type ErrorDetail } from "../common/errors.js";
import { DB } from "../db/db.module.js";
import type { AddMailboxDto, MailboxDto, ManualServerDto, ManualTls, UpdateMailboxDto } from "./account.dto.js";
import { outboxJobKey } from "../drafts/outbox.service.js";

// TASK-007b: further mailboxes of an account (ADR-004, ADR-005, ADR-012, ADR-035). Adding one tests a mailbox password,
// exactly like sign-in, so it shares sign-in's limiter rows (per address and IP) and adds a per-user key; every
// credential failure answers with one generic error; an address another account also holds is no special case
// (ADR-037), so there is nothing to probe. Addresses and
// passwords are never logged.

/** DNS and address rules for manual servers; tests replace them (fake DNS, the local test server). */
export const SERVER_GUARD = Symbol("SERVER_GUARD");
export interface ServerGuard {
  lookup: HostLookup;
  allowed: (ip: string) => boolean;
}
export const defaultServerGuard = (): ServerGuard => ({ lookup: systemHostLookup, allowed: isPublicAddress });

/** More would outgrow what one worker process owns (100 mailboxes) for a handful of users. 30 since 2026-12-20 (Owner: he has more than 20). */
export const MAX_MAILBOXES_PER_USER = 30;

const invalid = (field: string, issue: string, message = "Request validation failed") => new ApiException("validation_failed", message, [{ field, issue }]);
/** Wrong password or refused SMTP AUTH: one answer, nothing to tell them apart. */
const CREDENTIALS = () => invalid("password", "invalid_credentials", "Could not sign in to the mailbox");
const conflict = (issue: string, message: string) => new ApiException("conflict", message, [{ field: "id", issue }]);
const unavailable = (details: ErrorDetail[]) => new ApiException("unavailable", "Mail server unavailable", details);
const tlsMode = (t: ManualTls): TlsMode => (t === "tls" ? "implicit" : "starttls");
/** Limiter key of a manual attempt: login name at the IMAP host (as typed, lower case). */
const manualIdentity = (m: ManualServerDto, address: string) => `manual|${(m.username ?? address).toLowerCase()}|${m.imap.host.trim().toLowerCase()}`;
const isUniqueViolation = (e: unknown, constraint?: string) => (e as { code?: unknown }).code === "23505" && (!constraint || (e as { constraint?: unknown }).constraint === constraint);

/** The user's mailboxes as GET /mailboxes shows them (`id`: only that one). */
export async function mailboxDtos(db: Kysely<Database>, p: Principal, id?: string): Promise<MailboxDto[]> {
  let q = db
    .selectFrom("mailboxes as m")
    .innerJoin("users as u", "u.id", "m.user_id")
    .leftJoin("folders as f", (j) => j.onRef("f.mailbox_id", "=", "m.id").on("f.missing_since", "is", null).on("f.selectable", "=", true))
    .select([
      "m.id",
      "m.address",
      "m.display_name",
      "m.status",
      "m.created_at",
      "m.cache_purged_at",
      "m.sign_in",
      "m.manual",
      sql<boolean>`m.id = u.primary_mailbox_id`.as("is_primary"),
      sql<Date | null>`max(f.last_synced_at)`.as("last_synced_at"),
      sql<boolean>`bool_or(f.special_use = 'inbox' and f.initial_synced_at is not null)`.as("inbox_ready"),
    ])
    .where("m.tenant_id", "=", p.tenantId)
    .where("m.user_id", "=", p.userId)
    .where("m.status", "<>", "removing")
    .groupBy(["m.id", "m.address", "m.display_name", "m.status", "m.created_at", "m.cache_purged_at", "m.sign_in", "m.manual", "u.primary_mailbox_id"])
    .orderBy("m.created_at")
    .orderBy("m.id");
  if (id) q = q.where("m.id", "=", id);
  const rows = await q.execute();
  return rows.map((r) => ({
    id: r.id,
    address: r.address,
    displayName: r.display_name,
    // By the inbox only: one folder that keeps failing, or a new one, must not keep the whole mailbox "syncing".
    syncState: r.status === "auth_failed" ? "error" : r.inbox_ready ? "ok" : "syncing",
    lastSyncedAt: r.last_synced_at ? new Date(r.last_synced_at).toISOString() : null,
    isPrimary: r.is_primary === true,
    signIn: r.sign_in,
    manual: r.manual,
    cachePurged: r.cache_purged_at !== null,
  }));
}

interface Target {
  profile: ServerProfile;
  /** Endpoints as they are connected (manual: the checked address with the host as servername). */
  pinned: ServerProfile;
  manual: boolean;
  address: string;
  username: string;
}

@Injectable()
export class MailboxesService {
  private readonly limits: SignInRateLimit;

  constructor(
    @Inject(DB) private readonly db: Kysely<Database>,
    @Inject(VAULT) private readonly vault: VaultRef,
    @Inject(IMAP_LOGIN) private readonly imapLogin: ImapLogin,
    @Inject(SMTP_LOGIN) private readonly smtpLogin: SmtpLogin,
    @Inject(MX_LOOKUP) private readonly mx: MxLookup,
    @Inject(SERVER_GUARD) private readonly guard: ServerGuard,
  ) {
    this.limits = new SignInRateLimit(db);
  }

  async add(p: Principal, input: AddMailboxDto, ip: string): Promise<MailboxDto> {
    const normalized = normalizeAddress(input.email);
    if (!normalized) throw invalid("email", "invalid");
    const lower = normalized.address.toLowerCase();
    // The caller's own data, no password tested: answered before the limiter.
    const own = await this.db.selectFrom("mailboxes").select(["id"]).where("tenant_id", "=", p.tenantId).where("user_id", "=", p.userId).where("status", "<>", "removing").execute();
    await this.assertNotOwned(this.db, p, lower);
    if (own.length >= MAX_MAILBOXES_PER_USER) throw invalid("email", "too_many_mailboxes");

    // The address key is the identity the password is tested for: on a manual server the login name at that host, so
    // guesses at one login cannot be spread over many typed addresses (TASK-007b review).
    const keys: RateKeys = { address: input.manual ? manualIdentity(input.manual, normalized.address) : lower, ip: ipKey(ip), user: p.userId };
    const reservation = await this.reserve(p.tenantId, keys);
    // Exits that tested no password give the attempt back; a refused password keeps it.
    const giveBack = async (error: ApiException): Promise<never> => {
      await this.limits.release(reservation.ids);
      throw error;
    };

    const target = await this.target(p, input).catch((e: unknown) => (e instanceof ApiException ? giveBack(e) : Promise.reject(e)));
    const check = await this.checkPassword(target.pinned, target.username, input.password);
    if (check !== "ok") {
      if (check === "invalid") throw CREDENTIALS();
      // IMAP already took the password: the attempt keeps counting, so an unreachable SMTP server cannot turn this
      // into an uncounted password test.
      if (check.field === "smtp") throw unavailable([check]);
      return giveBack(unavailable([check]));
    }
    const vault = this.vaultOr503();
    if (!vault) return giveBack(unavailable([{ field: "server", issue: "credential_store" }]));

    let mailboxId: string;
    try {
      mailboxId = await this.db.transaction().execute(async (trx) => {
        // Same lock as sign-in's first sign-in of this address: the two cannot both create a mailbox for it.
        await sql`select pg_advisory_xact_lock(hashtextextended(${`signin:${p.tenantId}:${lower}`}, 0))`.execute(trx);
        await this.assertNotOwned(trx, p, lower);
        // Another account may hold the same address (as its primary or a further mailbox): allowed (ADR-037, Owner
        // 2026-11-28). Whoever knows the password may attach it; each row syncs on its own and sees only its own data.
        let serverId = target.profile.id;
        if (target.manual) {
          serverId = (
            await trx
              .insertInto("mail_servers")
              .values({
                tenant_id: p.tenantId,
                name: `manual-${randomUUID()}`,
                kind: "manual",
                imap_host: target.profile.imap.host,
                imap_port: target.profile.imap.port,
                imap_tls: target.profile.imap.tls,
                smtp_host: target.profile.smtp.host,
                smtp_port: target.profile.smtp.port,
                smtp_tls: target.profile.smtp.tls,
              })
              .returning("id")
              .executeTakeFirstOrThrow()
          ).id;
        }
        const credentialId = await storeCredential(trx, vault, { tenantId: p.tenantId, userId: p.userId, purpose: "mailbox_password", secret: input.password });
        const id = (
          await trx
            .insertInto("mailboxes")
            .values({
              tenant_id: p.tenantId,
              user_id: p.userId,
              address: target.address,
              mail_server_id: serverId,
              username: target.username,
              credential_id: credentialId,
              display_name: input.displayName?.trim() || null,
              // A name given here is never replaced by the worker's one-time seed from Sent (ADR-050); without one it seeds.
              ...(input.displayName?.trim() ? { display_name_seeded_at: sql<Date>`now()` } : {}),
              manual: target.manual,
            })
            .returning("id")
            .executeTakeFirstOrThrow()
        ).id;
        await trx.insertInto("audit_log").values({ tenant_id: p.tenantId, user_id: p.userId, action: "mailbox.created", target: `mailbox:${id}` }).execute();
        await recordChange(trx, { tenantId: p.tenantId, userId: p.userId, entity: "mailbox", entityId: id, op: "upsert" });
        return id;
      });
    } catch (error) {
      // The unique indexes are the last word under concurrency. Their messages name the address: never passed on.
      if (isUniqueViolation(error, "mailboxes_user_address")) throw new ApiException("conflict", "Mailbox already added", [{ field: "email", issue: "already_added" }]);
      throw error;
    }
    // A manual success proves nothing about the typed address (any server can accept): its failures stay.
    await this.limits.succeeded(p.tenantId, target.manual ? {} : keys, reservation.ids);
    return (await mailboxDtos(this.db, p, mailboxId))[0]!;
  }

  async update(p: Principal, id: string, input: UpdateMailboxDto, ip: string): Promise<MailboxDto> {
    if (input.displayName === undefined && input.password === undefined) throw invalid("body", "empty");
    const row = await this.db
      .selectFrom("mailboxes")
      .select(["id", "address", "username", "mail_server_id", "credential_id"])
      .where("id", "=", id)
      .where("tenant_id", "=", p.tenantId)
      .where("user_id", "=", p.userId)
      .where("status", "<>", "removing")
      .executeTakeFirst();
    if (!row || !row.credential_id) throw new ApiException("not_found", "Mailbox not found");
    const credentialId = row.credential_id;

    let password: { keys: RateKeys; reservation: Reservation; vault: NonNullable<ReturnType<MailboxesService["vaultOr503"]>> } | undefined;
    if (input.password !== undefined) {
      const keys: RateKeys = { address: row.address.toLowerCase(), ip: ipKey(ip), user: p.userId };
      const reservation = await this.reserve(p.tenantId, keys);
      const giveBack = async (error: ApiException): Promise<never> => {
        await this.limits.release(reservation.ids);
        throw error;
      };
      const stored = await getServerProfile(this.db, { id: row.mail_server_id, tenantId: p.tenantId });
      if (!stored) return giveBack(unavailable([{ field: "server", issue: "unreachable" }]));
      let pinned: ServerProfile;
      try {
        pinned = await pinProfile(stored, this.guard);
      } catch (error) {
        if (error instanceof ServerNotAllowedError) return giveBack(invalid(`server.${error.endpoint}`, error.issue));
        throw error;
      }
      const check = await this.checkPassword(pinned, row.username, input.password);
      if (check === "invalid") throw CREDENTIALS();
      if (check !== "ok" && check.field === "smtp") throw unavailable([check]);
      if (check !== "ok") return giveBack(unavailable([check]));
      const vault = this.vaultOr503();
      if (!vault) return giveBack(unavailable([{ field: "server", issue: "credential_store" }]));
      password = { keys, reservation, vault };
    }

    await this.db.transaction().execute(async (trx) => {
      const locked = await trx.selectFrom("mailboxes").select("id").where("id", "=", id).where("user_id", "=", p.userId).where("status", "<>", "removing").forUpdate().executeTakeFirst();
      if (!locked) throw new ApiException("not_found", "Mailbox not found");
      if (password) await replaceCredential(trx, password.vault, { id: credentialId, tenantId: p.tenantId, userId: p.userId }, input.password!);
      await trx
        .updateTable("mailboxes")
        .set({
          updated_at: sql`now()`,
          // Set or cleared by the user: the worker's one-time seed from Sent never touches it again (ADR-050).
          ...(input.displayName !== undefined ? { display_name: input.displayName?.trim() || null, display_name_seeded_at: sql<Date>`now()` } : {}),
          // The server took this password: a mailbox paused for a refused one syncs again (the worker takes it, ADR-029).
          // A cache purged while paused (TASK-023-3) is synced again from scratch.
          ...(password ? { status: "active" as const, paused_at: null, cache_purged_at: null } : {}),
        })
        .where("id", "=", id)
        .execute();
      await trx.insertInto("audit_log").values({ tenant_id: p.tenantId, user_id: p.userId, action: password ? "mailbox.password_replaced" : "mailbox.updated", target: `mailbox:${id}` }).execute();
      await recordChange(trx, { tenantId: p.tenantId, userId: p.userId, entity: "mailbox", entityId: id, op: "upsert" });
    });
    if (password) await this.limits.succeeded(p.tenantId, password.keys, password.reservation.ids);
    return (await mailboxDtos(this.db, p, id))[0]!;
  }

  /**
   * Removes a further mailbox from the account (TASK-023-2, ADR-046): at once the row becomes `removing` (hidden from
   * every endpoint, never synced again), its credential is deleted from the vault and its sync lease goes (the owning
   * worker drops it on its next lease tick, ≤ 5 s, closing IDLE); the worker then purges the cached data in batches and
   * deletes the row. The IMAP server is not touched. The primary mailbox → 409. An earlier primary that still signs in
   * (ADR-052) can be removed: it stops signing in in the same transaction.
   */
  async remove(p: Principal, id: string): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const row = await trx
        .selectFrom("mailboxes as m")
        .innerJoin("users as u", "u.id", "m.user_id")
        .select(["m.id", "m.credential_id", "m.is_primary", "u.primary_mailbox_id"])
        .where("m.id", "=", id)
        .where("m.tenant_id", "=", p.tenantId)
        .where("m.user_id", "=", p.userId)
        .where("m.status", "<>", "removing")
        .forUpdate("m")
        .executeTakeFirst();
      if (!row) throw new ApiException("not_found", "Mailbox not found");
      if (row.is_primary || row.primary_mailbox_id === row.id) throw new ApiException("conflict", "The primary mailbox cannot be removed", [{ field: "id", issue: "primary_mailbox" }]);
      // `sign_in` goes too: the address no longer enters this account; its next sign-in creates one (ADR-037, ADR-052).
      await trx.updateTable("mailboxes").set({ status: "removing", credential_id: null, sign_in: false, updated_at: sql`now()` }).where("id", "=", id).execute();
      if (row.credential_id) await trx.deleteFrom("credentials").where("id", "=", row.credential_id).where("tenant_id", "=", p.tenantId).execute();
      await trx.deleteFrom("mailbox_leases").where("mailbox_id", "=", id).execute();
      // Its sends still waiting (scheduled ones above all, TASK-065) never go: cancelled now, the purge deletes them later.
      const waiting = await trx.updateTable("outbox").set({ state: "cancelled", last_error_code: "mailbox_removed", updated_at: sql`now()` }).where("mailbox_id", "=", id).where("state", "=", "scheduled").returning("id").execute();
      if (waiting.length) await trx.updateTable("mail_jobs").set({ state: "done", last_error_code: "cancelled", updated_at: sql`now()` }).where("mailbox_id", "=", id).where("dedupe_key", "in", waiting.map((w) => outboxJobKey(w.id))).where("state", "=", "queued").execute();
      // Stored answers of the mailbox endpoints name the address (24 h replay window): they go too.
      await trx.deleteFrom("idempotency_keys").where("tenant_id", "=", p.tenantId).where("principal", "=", `user:${p.userId.toLowerCase()}`).where("route", "like", "/api/v1/mailboxes%").execute();
      await trx.insertInto("audit_log").values({ tenant_id: p.tenantId, user_id: p.userId, action: "mailbox.removed", target: `mailbox:${id}` }).execute();
      await recordChange(trx, { tenantId: p.tenantId, userId: p.userId, entity: "mailbox", entityId: id, op: "delete" });
    });
  }

  /**
   * Makes a further mailbox the account's primary address (TASK-036, ADR-052). Refusals that test no password come
   * first; then the password is checked by IMAP login like sign-in, sharing its limiter; only then is another account's
   * sign-in use of the address told (409 `sign_in_taken`). The old primary keeps signing in to this account (Owner
   * 2026-11-29, option B). Sessions are not touched.
   */
  async makePrimary(p: Principal, id: string, password: string, ip: string): Promise<MailboxDto> {
    const row = await this.db
      .selectFrom("mailboxes")
      .select(["id", "address", "username", "mail_server_id", "credential_id", "manual", "is_primary"])
      .where("id", "=", id)
      .where("tenant_id", "=", p.tenantId)
      .where("user_id", "=", p.userId)
      .where("status", "<>", "removing")
      .executeTakeFirst();
    if (!row || !row.credential_id) throw new ApiException("not_found", "Mailbox not found");
    if (row.is_primary) throw conflict("already_primary", "Mailbox is already the primary");
    // Sign-in reaches only preconfigured servers (ADR-035): a manual mailbox could never sign in.
    if (row.manual) throw conflict("not_sign_in_server", "This mailbox cannot be used to sign in");
    const lower = row.address.toLowerCase();
    const credentialId = row.credential_id;

    const keys: RateKeys = { address: lower, ip: ipKey(ip), user: p.userId };
    const reservation = await this.reserve(p.tenantId, keys);
    const giveBack = async (error: ApiException): Promise<never> => {
      await this.limits.release(reservation.ids);
      throw error;
    };
    // Sign-in finds the mailbox through the address's profile: it must still be this mailbox's server (an MX change
    // would send the new primary's sign-in elsewhere).
    const resolution = await resolveServerProfile(this.db, { tenantId: p.tenantId, address: row.address }, this.mx);
    if (resolution.kind === "dns_error") return giveBack(unavailable([{ field: "server", issue: "dns" }]));
    if (resolution.kind !== "found" || resolution.profile.id !== row.mail_server_id) return giveBack(conflict("not_sign_in_server", "This mailbox cannot be used to sign in"));
    const login = await this.imapLogin(resolution.profile.imap, row.username, password);
    if (login === "invalid_credentials") throw CREDENTIALS();
    if (login === "unavailable") return giveBack(unavailable([{ field: "imap", issue: "unreachable" }]));
    const vault = this.vaultOr503();
    if (!vault) return giveBack(unavailable([{ field: "server", issue: "credential_store" }]));
    await this.limits.succeeded(p.tenantId, keys, reservation.ids);

    try {
      await this.db.transaction().execute(async (trx) => {
        // Sign-in's lock on the address: no first sign-in of it (creating an account) runs alongside.
        await sql`select pg_advisory_xact_lock(hashtextextended(${`signin:${p.tenantId}:${lower}`}, 0))`.execute(trx);
        // The account row: two switches of one account run one after the other.
        const user = await trx.selectFrom("users").select("primary_mailbox_id").where("id", "=", p.userId).where("tenant_id", "=", p.tenantId).forUpdate().executeTakeFirstOrThrow();
        const target = await trx.selectFrom("mailboxes").select(["is_primary"]).where("id", "=", id).where("user_id", "=", p.userId).where("status", "<>", "removing").forUpdate().executeTakeFirst();
        if (!target) throw new ApiException("not_found", "Mailbox not found");
        // The same switch, just made by a concurrent request: done.
        if (target.is_primary) return;
        const taken = await trx
          .selectFrom("mailboxes")
          .select("id")
          .where("tenant_id", "=", p.tenantId)
          .where(sql`lower(address)`, "=", lower)
          .where("sign_in", "=", true)
          .where("user_id", "<>", p.userId)
          .executeTakeFirst();
        if (taken) throw conflict("sign_in_taken", "Another account signs in with this address");
        // The password was just accepted by the server: stored, and a paused mailbox resumes (as sign-in does).
        await replaceCredential(trx, vault, { id: credentialId, tenantId: p.tenantId, userId: p.userId }, password);
        // The old primary first (one primary per user, `mailboxes_user_primary`); it keeps `sign_in` (option B).
        await trx.updateTable("mailboxes").set({ is_primary: false, updated_at: sql`now()` }).where("user_id", "=", p.userId).where("is_primary", "=", true).execute();
        await trx
          .updateTable("mailboxes")
          .set({ is_primary: true, sign_in: true, status: "active", paused_at: null, cache_purged_at: null, updated_at: sql`now()` })
          .where("id", "=", id)
          .execute();
        await trx.updateTable("users").set({ primary_mailbox_id: id, updated_at: sql`now()` }).where("id", "=", p.userId).execute();
        await trx.insertInto("audit_log").values({ tenant_id: p.tenantId, user_id: p.userId, action: "user.primary_mailbox_changed", target: `mailbox:${id}` }).execute();
        const changed = [id, ...(user.primary_mailbox_id && user.primary_mailbox_id !== id ? [user.primary_mailbox_id] : [])];
        for (const entityId of changed) await recordChange(trx, { tenantId: p.tenantId, userId: p.userId, entity: "mailbox", entityId, op: "upsert" });
      });
    } catch (error) {
      // The unique index is the last word (a sign-in row created around the check): the same answer, never its message.
      if (isUniqueViolation(error, "mailboxes_tenant_sign_in_address")) throw conflict("sign_in_taken", "Another account signs in with this address");
      throw error;
    }
    return (await mailboxDtos(this.db, p, id))[0]!;
  }

  /** 409 when the caller already has this address; `removing` while the worker is still purging a removed one. */
  private async assertNotOwned(db: Kysely<Database> | Transaction<Database>, p: Principal, lower: string): Promise<void> {
    const row = await db
      .selectFrom("mailboxes")
      .select("status")
      .where("tenant_id", "=", p.tenantId)
      .where("user_id", "=", p.userId)
      .where(sql`lower(address)`, "=", lower)
      .executeTakeFirst();
    if (!row) return;
    if (row.status === "removing") throw new ApiException("conflict", "Mailbox is being removed", [{ field: "email", issue: "removing" }]);
    throw new ApiException("conflict", "Mailbox already added", [{ field: "email", issue: "already_added" }]);
  }

  private async reserve(tenantId: string, keys: RateKeys): Promise<Reservation> {
    const r = await this.limits.reserve(tenantId, keys);
    if (r.retryAfter > 0) throw Object.assign(new ApiException("rate_limited", "Too many attempts"), { retryAfter: r.retryAfter });
    return r;
  }

  /** The server for the address: its preconfigured profile, or the manual settings when there is none. */
  private async target(p: Principal, input: AddMailboxDto): Promise<Target> {
    const resolution = await resolveServerProfile(this.db, { tenantId: p.tenantId, address: input.email }, this.mx);
    if (resolution.kind === "dns_error") throw unavailable([{ field: "server", issue: "dns" }]);
    if (resolution.kind === "found") {
      // A hosted address only through its own server: settings of one's own would let anyone claim it. Named on
      // `email` (not `manual`): the address is the cause, so the client can say "pick the default provider" (TASK-077).
      if (input.manual) throw invalid("email", "known_server");
      return { profile: resolution.profile, pinned: resolution.profile, manual: false, address: resolution.address, username: resolution.address };
    }
    if (resolution.reason === "invalid_address") throw invalid("email", "invalid");
    if (!input.manual) throw invalid("server", "unknown_server", "No preconfigured server for this address");
    const address = normalizeAddress(input.email)!.address;
    const username = input.manual.username ?? address;
    // Manual settings never reach a hosted mailbox: not with a login name of a hosted domain, not through a
    // preconfigured server's host. Otherwise a hosted mailbox could be attached (and its password guessed) around
    // the profile rules.
    if (username.includes("@")) {
      const own = await resolveServerProfile(this.db, { tenantId: p.tenantId, address: username }, this.mx);
      if (own.kind === "found") throw invalid("manual.username", "known_server");
      if (own.kind === "dns_error") throw unavailable([{ field: "server", issue: "dns" }]);
    }
    const profile = await this.manualProfile(p, input.manual);
    const hosts = [profile.imap.host, profile.smtp.host];
    const hosted = await this.db
      .selectFrom("mail_servers")
      .select("id")
      .where("tenant_id", "=", p.tenantId)
      .where("kind", "=", "preconfigured")
      .where((eb) => eb.or([eb("imap_host", "in", hosts), eb("smtp_host", "in", hosts)]))
      .executeTakeFirst();
    if (hosted) throw invalid("manual", "known_server");
    let pinned: ServerProfile;
    try {
      pinned = await pinProfile(profile, this.guard);
    } catch (error) {
      if (error instanceof ServerNotAllowedError) throw invalid(`manual.${error.endpoint}.host`, error.issue);
      throw error;
    }
    return { profile, pinned, manual: true, address, username };
  }

  private async manualProfile(p: Principal, m: ManualServerDto): Promise<ServerProfile> {
    const endpoint = (which: "imap" | "smtp"): Endpoint => {
      const host = normalizeHost(m[which].host);
      if (!host) throw invalid(`manual.${which}.host`, "invalid");
      return { host, port: m[which].port, tls: tlsMode(m[which].tls) };
    };
    return { id: "", tenantId: p.tenantId, name: "manual", kind: "manual", imap: endpoint("imap"), smtp: endpoint("smtp") };
  }

  /** IMAP login, then SMTP AUTH (the mailbox must be able to send). */
  private async checkPassword(server: ServerProfile, username: string, password: string): Promise<"ok" | "invalid" | ErrorDetail> {
    const imap = await this.imapLogin(server.imap, username, password);
    if (imap === "invalid_credentials") return "invalid";
    if (imap === "unavailable") return { field: "imap", issue: "unreachable" };
    const smtp = await this.smtpLogin(server.smtp, username, password);
    if (smtp === "invalid_credentials") return "invalid";
    if (smtp === "unavailable") return { field: "smtp", issue: "unreachable" };
    return "ok";
  }

  private vaultOr503() {
    try {
      return this.vault.get();
    } catch {
      process.stderr.write(`${JSON.stringify({ msg: "vault not available", where: "mailboxes" })}\n`);
      return undefined;
    }
  }
}
