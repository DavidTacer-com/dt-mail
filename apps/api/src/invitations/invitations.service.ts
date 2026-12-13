import { Inject, Injectable } from "@nestjs/common";
import { buildReply, IcsError, isoLocal, readInvitation, type Attendee, type IcsTime, type Invitation, type ReplyPartstat } from "@dt-mail/core";
import { sql, type Database, type Kysely, type Transaction } from "@dt-mail/db";
import { t as translate, type Locale } from "@dt-mail/i18n";
import type { Principal } from "../auth/principal.js";
import { VAULT, type VaultRef } from "../auth/vault.provider.js";
import { ApiException } from "../common/errors.js";
import { DB } from "../db/db.module.js";
import { cancelScheduled, scheduleSend } from "../drafts/outbox.service.js";
import { locateAttachment, openAttachment, PART_LIMITER } from "../media/attachment-source.js";
import { OPEN_PART, type OpenPart } from "../media/imap-part.js";
import type { KeyedLimiter } from "../media/limiter.js";
import { decodeText } from "../media/preview-type.js";
import type { InvitationDto, InvitationResponseDto, InvitationTimeDto, RespondResultDto } from "./invitations.dto.js";

// Meeting invitations (TASK-063, ADR-081). The calendar part is read on demand from IMAP like an attachment preview
// (ADR-011: attachments are not stored), parsed by the strict reader in @dt-mail/core, and kept parsed in a small memory
// cache. An answer is a hidden draft (never in the Drafts folder) carrying the iMIP REPLY, sent through the outbox with
// the usual undo window; `invitation_responses` remembers it.

/** Bytes of a calendar part the api reads; a larger one is not an invitation it shows. */
export const MAX_ICS_BYTES = 256 * 1024;
/** Answers listed for a METHOD:REPLY. */
const MAX_ANSWERS = 50;
const CACHE_ENTRIES = 200;
const CACHE_MS = 10 * 60_000;

/** The mime types (or, for generic types, a `.ics` file name) that hold a calendar object. */
const CALENDAR_TYPES = ["text/calendar", "application/ics", "text/x-vcalendar", "application/x-ics"];
const GENERIC_TYPES = ["application/octet-stream", "text/plain"];

const NOT_FOUND = (issue: string) => new ApiException("not_found", "No invitation", [{ field: "invitation", issue }]);
const refused = (issue: string) => new ApiException("conflict", "Cannot answer this invitation", [{ field: "invitation", issue }]);

type Parsed = { ok: true; invitation: Invitation } | { ok: false; issue: "too_large" | "invalid" };

interface Located {
  messageId: string;
  mailboxId: string;
  attachmentId: string;
  size: number;
}

/** The key of one occurrence (RECURRENCE-ID): the instant, the date, or the wall time; '' for the whole event. */
export function occurrenceKey(t: IcsTime | null): string {
  if (!t) return "";
  if (t.allDay) return isoLocal(t.local).slice(0, 10);
  return t.utcMs !== null ? new Date(t.utcMs).toISOString() : isoLocal(t.local);
}

function timeDto(t: IcsTime): InvitationTimeDto {
  return { allDay: t.allDay, at: t.utcMs === null ? null : new Date(t.utcMs).toISOString(), local: isoLocal(t.local), timeZone: t.tzid, iana: t.iana === "UTC" ? null : t.iana };
}

@Injectable()
export class InvitationsService {
  private readonly cache = new Map<string, { at: number; parsed: Parsed }>();

  constructor(
    @Inject(DB) private readonly db: Kysely<Database>,
    @Inject(VAULT) private readonly vault: VaultRef,
    @Inject(OPEN_PART) private readonly openPart: OpenPart,
    @Inject(PART_LIMITER) private readonly limiter: KeyedLimiter,
  ) {}

  /** The message's calendar part, scoped to the caller (404 when the message is not theirs or has none). */
  private async locate(p: Principal, messageId: string): Promise<Located> {
    const row = await this.db
      .selectFrom("attachments as a")
      .innerJoin("messages as m", (j) => j.onRef("m.id", "=", "a.message_id").onRef("m.tenant_id", "=", "a.tenant_id"))
      .innerJoin("mailboxes as mb", (j) => j.onRef("mb.id", "=", "m.mailbox_id").on("mb.status", "<>", "removing"))
      .select(["a.id", "a.size", "m.mailbox_id"])
      .where("m.id", "=", messageId)
      .where("a.tenant_id", "=", p.tenantId)
      .where("mb.tenant_id", "=", p.tenantId)
      .where("mb.user_id", "=", p.userId)
      .where((eb) =>
        eb.or([
          eb(sql<string>`lower(a.mime)`, "in", CALENDAR_TYPES),
          eb.and([eb(sql<string>`lower(a.mime)`, "in", GENERIC_TYPES), eb(sql<string>`lower(a.filename)`, "like", "%.ics")]),
        ]),
      )
      // The text/calendar part (the iMIP one) before an attached file; then document order.
      .orderBy(sql`(lower(a.mime) = 'text/calendar')`, "desc")
      .orderBy("a.part_id")
      .executeTakeFirst();
    if (!row) throw NOT_FOUND("none");
    return { messageId, mailboxId: row.mailbox_id, attachmentId: row.id, size: Number(row.size) };
  }

  private async parsed(p: Principal, at: Located): Promise<Parsed> {
    const hit = this.cache.get(at.attachmentId);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.parsed;
    let parsed: Parsed;
    // Encoded size: base64 is a third larger than the bytes.
    if (at.size > MAX_ICS_BYTES * 1.4 + 4096) parsed = { ok: false, issue: "too_large" };
    else {
      const a = await locateAttachment(this.db, p, at.attachmentId);
      parsed = await this.limiter.run(a.mailboxId, async () => {
        const part = await openAttachment(this.db, this.vault, this.openPart, a, { maxBytes: MAX_ICS_BYTES + 1 });
        try {
          const chunks: Buffer[] = [];
          let length = 0;
          for await (const chunk of part.content as AsyncIterable<Buffer>) {
            const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
            chunks.push(b);
            length += b.length;
            if (length > MAX_ICS_BYTES) return { ok: false, issue: "too_large" } as const;
          }
          const text = decodeText(Buffer.concat(chunks), part.charset ?? null, false);
          try {
            return { ok: true, invitation: readInvitation(text) } as const;
          } catch (error) {
            if (error instanceof IcsError) return { ok: false, issue: "invalid" } as const;
            throw error;
          }
        } finally {
          await part.close();
        }
      });
    }
    if (this.cache.size >= CACHE_ENTRIES) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(at.attachmentId, { at: Date.now(), parsed });
    return parsed;
  }

  private async load(p: Principal, messageId: string): Promise<{ at: Located; invitation: Invitation }> {
    const at = await this.locate(p, messageId);
    const parsed = await this.parsed(p, at);
    if (!parsed.ok) throw NOT_FOUND(parsed.issue);
    return { at, invitation: parsed.invitation };
  }

  /**
   * The invited attendee among the user's mailboxes: the message's own mailbox first, then the user's others (an
   * invitation forwarded between them). Only active mailboxes can send.
   */
  private async invitee(p: Principal, mailboxId: string, invitation: Invitation): Promise<{ attendee: Attendee; mailboxId: string; address: string; name: string | null } | null> {
    const own = await this.db
      .selectFrom("mailboxes")
      .select(["id", "address", "display_name"])
      .where("tenant_id", "=", p.tenantId)
      .where("user_id", "=", p.userId)
      .where("status", "=", "active")
      .execute();
    const ordered = [...own.filter((m) => m.id === mailboxId), ...own.filter((m) => m.id !== mailboxId)];
    for (const m of ordered) {
      const attendee = invitation.attendees.find((a) => a.address.toLowerCase() === m.address.toLowerCase());
      if (attendee) return { attendee, mailboxId: m.id, address: m.address, name: m.display_name };
    }
    return null;
  }

  /** Why Accept / Tentative / Decline are not offered, or null when they are. */
  private refusal(invitation: Invitation, me: { attendee: Attendee; address: string } | null): string | null {
    if (invitation.method !== "REQUEST") return "not_request";
    if (invitation.status === "CANCELLED") return "cancelled";
    if (!invitation.organizer) return "no_organizer";
    if (!me) return "not_invited";
    if (invitation.organizer.address.toLowerCase() === me.address.toLowerCase()) return "organizer";
    if (!me.attendee.rsvp) return "no_rsvp";
    return null;
  }

  /** The latest answer of this user for this event and occurrence whose send was not undone and did not fail. */
  private async lastResponse(db: Kysely<Database> | Transaction<Database>, p: Principal, mailboxId: string, invitation: Invitation) {
    return db
      .selectFrom("invitation_responses as r")
      .innerJoin("outbox as o", "o.id", "r.outbox_id")
      .select(["r.partstat", "o.state", "o.id as outbox_id"])
      .where("r.tenant_id", "=", p.tenantId)
      .where("r.user_id", "=", p.userId)
      .where("r.mailbox_id", "=", mailboxId)
      .where("r.event_uid", "=", invitation.uid)
      .where("r.recurrence_id", "=", occurrenceKey(invitation.recurrenceId))
      .where("o.state", "in", ["scheduled", "sending", "sent"])
      .orderBy("r.created_at", "desc")
      .executeTakeFirst();
  }

  async get(p: Principal, messageId: string): Promise<InvitationDto> {
    const { at, invitation } = await this.load(p, messageId);
    const me = await this.invitee(p, at.mailboxId, invitation);
    const canRespond = this.refusal(invitation, me) === null;
    let response: InvitationResponseDto | null = null;
    if (me) {
      const last = await this.lastResponse(this.db, p, me.mailboxId, invitation);
      if (last) response = { partstat: last.partstat, state: last.state as InvitationResponseDto["state"], outboxId: last.outbox_id };
      else if (invitation.method === "REQUEST" && (["ACCEPTED", "TENTATIVE", "DECLINED"] as const).includes(me.attendee.partstat as ReplyPartstat)) {
        // Answered elsewhere: the organizer's latest invitation records it.
        response = { partstat: me.attendee.partstat as ReplyPartstat, state: "invitation", outboxId: null };
      }
    }
    const r = invitation.recurrence;
    return {
      method: invitation.method,
      attachmentId: at.attachmentId,
      summary: invitation.summary,
      location: invitation.location,
      start: timeDto(invitation.start),
      end: timeDto(invitation.end),
      cancelled: invitation.status === "CANCELLED",
      organizer: invitation.organizer,
      attendeeCount: invitation.attendeeCount,
      recurrence: !r ? null : r.kind === "complex" ? { kind: "complex", freq: null, interval: 1, byDay: [], count: null, until: null } : { kind: "simple", freq: r.freq, interval: r.interval, byDay: r.byDay, count: r.count, until: r.until },
      occurrence: invitation.recurrenceId !== null,
      answers: invitation.method === "REPLY" ? invitation.attendees.slice(0, MAX_ANSWERS).map((a) => ({ name: a.name, address: a.address, partstat: a.partstat })) : [],
      canRespond,
      respondAs: me && canRespond ? { mailboxId: me.mailboxId, address: me.address } : null,
      response,
    };
  }

  /**
   * Answers the invitation: a hidden draft to the organizer from the invited mailbox with the iMIP REPLY, scheduled
   * through the outbox (undo window, send limits). An earlier answer still in its undo window is cancelled; one already
   * on its way stays and the new one follows it (the organizer keeps the latest).
   */
  async respond(p: Principal, messageId: string, partstat: ReplyPartstat, undoSeconds: number): Promise<RespondResultDto> {
    const { at, invitation } = await this.load(p, messageId);
    const me = await this.invitee(p, at.mailboxId, invitation);
    const issue = this.refusal(invitation, me);
    if (issue || !me || !invitation.organizer) throw refused(issue ?? "not_invited");
    const organizer = invitation.organizer;
    const rid = occurrenceKey(invitation.recurrenceId);
    return this.db.transaction().execute(async (trx) => {
      // One answer at a time per user and event.
      await sql`select pg_advisory_xact_lock(hashtextextended(${`invite:${p.userId}:${invitation.uid}:${rid}`}, 0))`.execute(trx);
      const user = await trx.selectFrom("users").select("locale").where("tenant_id", "=", p.tenantId).where("id", "=", p.userId).executeTakeFirstOrThrow();
      const locale = user.locale as Locale;
      const waiting = await trx
        .selectFrom("invitation_responses as r")
        .innerJoin("outbox as o", "o.id", "r.outbox_id")
        .select(["o.id", "o.mailbox_id", "o.draft_id"])
        .where("r.tenant_id", "=", p.tenantId)
        .where("r.user_id", "=", p.userId)
        .where("r.mailbox_id", "=", me.mailboxId)
        .where("r.event_uid", "=", invitation.uid)
        .where("r.recurrence_id", "=", rid)
        .where("o.state", "=", "scheduled")
        .where(sql<boolean>`o.send_at > now()`)
        .forUpdate("o")
        .execute();
      for (const row of waiting) await cancelScheduled(trx, row);

      const title = invitation.summary ?? translate(locale, "invite.mail.noTitle");
      // The mailbox's own name, never the CN the invitation gave (text the organizer wrote).
      const name = me.name ?? me.address;
      const ics = buildReply(invitation, { name: me.name ?? me.attendee.name, address: me.attendee.address }, partstat, new Date());
      const key = partstat === "ACCEPTED" ? "accepted" : partstat === "TENTATIVE" ? "tentative" : "declined";
      const draft = await trx
        .insertInto("drafts")
        .values({
          tenant_id: p.tenantId,
          user_id: p.userId,
          mailbox_id: me.mailboxId,
          // Threads the answer with the invitation (In-Reply-To) when it is in the same mailbox.
          reply_to_message_id: me.mailboxId === at.mailboxId ? messageId : null,
          to_addrs: JSON.stringify([{ name: organizer.name, address: organizer.address }]),
          subject: translate(locale, `invite.mail.subject.${key}`, { title }).replace(/[\r\n\u2028\u2029]+/g, " ").slice(0, 998),
          text: translate(locale, `invite.mail.body.${key}`, { name }),
          html: "",
          calendar_reply: ics,
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      const sent = await scheduleSend(trx, p, draft.id, { undoSeconds });
      await trx
        .insertInto("invitation_responses")
        .values({ tenant_id: p.tenantId, user_id: p.userId, mailbox_id: me.mailboxId, event_uid: invitation.uid, recurrence_id: rid, partstat, sequence: invitation.sequence, outbox_id: sent.outboxId })
        .execute();
      return { ...sent, partstat };
    });
  }
}
