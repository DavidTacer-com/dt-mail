import { randomBytes } from "node:crypto";
import { DEFAULT_TENANT_ID } from "@dt-mail/db";
import { storeCredential } from "@dt-mail/vault";
import { FIXTURE_DOMAIN, connectImap, mailEnv } from "@dt-mail/test-mail";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Principal } from "../auth/principal.js";
import { createIntApp, type IntApp } from "../int.test-util.js";
import { userWithMessage, vault } from "../media/media.int.test-util.js";
import { asPrincipal } from "../test-app.test-util.js";

// Meeting invitations (TASK-063, ADR-081) end to end against the local Dovecot: synthetic invitations appended to a
// test mailbox, rows pointing at their parts like the sync writes them, the calendar part read over IMAP and parsed,
// answers scheduled through the outbox. No real invitation: every event, name and address is made up here.

const crlf = (lines: string[]) => lines.join("\r\n") + "\r\n";
const ORGANIZER = `org-${randomBytes(3).toString("hex")}@example.test`;

function ics(me: string, opts: { method?: string; rsvp?: boolean; attendee?: string; extra?: string[] } = {}): string {
  return crlf([
    "BEGIN:VCALENDAR",
    "PRODID:-//Synthetic//Test//EN",
    "VERSION:2.0",
    `METHOD:${opts.method ?? "REQUEST"}`,
    "BEGIN:VEVENT",
    "UID:int-test-event@example.test",
    "SEQUENCE:3",
    "DTSTAMP:20261201T080000Z",
    "DTSTART;TZID=Europe/Ljubljana:20261215T100000",
    "DTEND;TZID=Europe/Ljubljana:20261215T110000",
    "SUMMARY:Synthetic planning",
    "LOCATION:Room 7",
    "RRULE:FREQ=WEEKLY;COUNT=4",
    `ORGANIZER;CN=Org Person:mailto:${ORGANIZER}`,
    `ATTENDEE;PARTSTAT=NEEDS-ACTION;RSVP=${opts.rsvp === false ? "FALSE" : "TRUE"};CN=Me Myself:mailto:${opts.attendee ?? me}`,
    "ATTENDEE;PARTSTAT=ACCEPTED;CN=Someone:mailto:someone@example.test",
    ...(opts.extra ?? []),
    "END:VEVENT",
    "END:VCALENDAR",
  ]);
}

function raw(calendar: string | null, method = "REQUEST"): string {
  const B = "dt-mail-invite-boundary";
  const b64 = (s: string) => Buffer.from(s).toString("base64").replace(/.{76}/g, "$&\r\n");
  return [
    `From: ${ORGANIZER}`,
    `To: someone@${FIXTURE_DOMAIN}`,
    "Subject: Invitation: Synthetic planning",
    "MIME-Version: 1.0",
    `Content-Type: multipart/mixed; boundary="${B}"`,
    "",
    `--${B}`,
    "Content-Type: text/plain; charset=utf-8",
    "",
    "synthetic invitation body",
    ...(calendar === null
      ? []
      : [`--${B}`, `Content-Type: text/calendar; charset=utf-8; method=${method}`, "Content-Transfer-Encoding: base64", "", b64(calendar), `--${B}`, 'Content-Type: application/ics; name="invite.ics"', "Content-Transfer-Encoding: base64", 'Content-Disposition: attachment; filename="invite.ics"', "", b64(calendar)]),
    `--${B}--`,
    "",
  ].join("\r\n");
}

interface Box extends Principal {
  mailboxId: string;
  address: string;
  imapUser: string;
  folderId: string;
}

let t: IntApp;
let localServer: string;
let box: Box;

beforeAll(async () => {
  t = await createIntApp();
  const s = await t.t.db
    .insertInto("mail_servers")
    .values({ tenant_id: DEFAULT_TENANT_ID, name: `local-${randomBytes(3).toString("hex")}`, imap_host: mailEnv.host, imap_port: mailEnv.imapPort, imap_tls: "none", smtp_host: mailEnv.host, smtp_port: mailEnv.submissionPort, smtp_tls: "none" })
    .returning("id")
    .executeTakeFirstOrThrow();
  localServer = s.id;
  box = await mailbox();
});
afterAll(async () => {
  await t.close();
});

/** A user whose mailbox is a real Dovecot user, its address the IMAP login. */
async function mailbox(): Promise<Box> {
  const o = await userWithMessage(t.t);
  const imapUser = `inv-${randomBytes(4).toString("hex")}@${FIXTURE_DOMAIN}`;
  const credentialId = await storeCredential(t.t.db, vault, { tenantId: o.tenantId, userId: o.userId, purpose: "mailbox_password", secret: mailEnv.password });
  await t.t.db.updateTable("mailboxes").set({ mail_server_id: localServer, username: imapUser, address: imapUser, credential_id: credentialId }).where("id", "=", o.mailboxId).execute();
  const client = await connectImap(imapUser);
  let uidvalidity: string;
  try {
    uidvalidity = String((await client.mailboxOpen("INBOX")).uidValidity);
  } finally {
    await client.logout();
  }
  const f = await t.t.db
    .insertInto("folders")
    .values({ tenant_id: o.tenantId, mailbox_id: o.mailboxId, path: "INBOX", name: "INBOX", parent_path: null, delimiter: "/", special_use: "inbox", special_use_source: "name", uidvalidity })
    .returning("id")
    .executeTakeFirstOrThrow();
  return { tenantId: o.tenantId, userId: o.userId, mailboxId: o.mailboxId, address: imapUser, imapUser, folderId: f.id };
}

/** Appends a message and writes its rows (message, location, the calendar part and the .ics file); returns the message id. */
async function message(b: Box, calendar: string | null, method = "REQUEST"): Promise<string> {
  const client = await connectImap(b.imapUser);
  let uid: number;
  try {
    uid = ((await client.append("INBOX", raw(calendar, method))) as { uid: number }).uid;
  } finally {
    await client.logout();
  }
  const m = await t.t.db
    .insertInto("messages")
    .values({ tenant_id: b.tenantId, mailbox_id: b.mailboxId, identity_key: `m:${randomBytes(8).toString("hex")}`, received_at: new Date(), size: 1 })
    .returning("id")
    .executeTakeFirstOrThrow();
  await t.t.db.insertInto("message_locations").values({ tenant_id: b.tenantId, folder_id: b.folderId, message_id: m.id, uid }).execute();
  if (calendar !== null) {
    const size = Buffer.from(calendar).toString("base64").length;
    await t.t.db
      .insertInto("attachments")
      .values([
        { tenant_id: b.tenantId, message_id: m.id, part_id: "3", filename: "invite.ics", mime: "application/ics", size, inline: false },
        { tenant_id: b.tenantId, message_id: m.id, part_id: "2", filename: null, mime: "text/calendar", size, inline: false },
      ])
      .execute();
  }
  return m.id;
}

type Json = Record<string, unknown>;
async function call(p: Principal, method: string, path: string, body?: unknown) {
  const res = await fetch(`${t.url}/api/v1/${path}`, {
    method,
    headers: { ...asPrincipal(p), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as Json };
}
const issue = (r: { body: Json }) => (r.body.error as { details: { issue: string }[] }).details[0]!.issue;

describe("GET /messages/:id/invitation", () => {
  it("reads the calendar part over IMAP: times, zone, people, recurrence, and offers an answer from the invited mailbox", async () => {
    const id = await message(box, ics(box.address));
    const r = await call(box, "GET", `messages/${id}/invitation`);
    expect(r.status).toBe(200);
    const parts = await t.t.db.selectFrom("attachments").select(["id", "mime"]).where("message_id", "=", id).execute();
    expect(r.body).toEqual({
      method: "REQUEST",
      attachmentId: parts.find((a) => a.mime === "text/calendar")!.id,
      summary: "Synthetic planning",
      location: "Room 7",
      start: { allDay: false, at: "2026-12-15T09:00:00.000Z", local: "2026-12-15T10:00:00", timeZone: "Europe/Ljubljana", iana: "Europe/Ljubljana" },
      end: { allDay: false, at: "2026-12-15T10:00:00.000Z", local: "2026-12-15T11:00:00", timeZone: "Europe/Ljubljana", iana: "Europe/Ljubljana" },
      cancelled: false,
      organizer: { name: "Org Person", address: ORGANIZER },
      attendeeCount: 2,
      recurrence: { kind: "simple", freq: "weekly", interval: 1, byDay: [], count: 4, until: null },
      occurrence: false,
      answers: [],
      canRespond: true,
      respondAs: { mailboxId: box.mailboxId, address: box.address },
      response: null,
    });
  });

  it("is 404 for another user's message, a message without a calendar part, and a calendar it cannot read", async () => {
    const id = await message(box, ics(box.address));
    const other = await mailbox();
    expect((await call(other, "GET", `messages/${id}/invitation`)).status).toBe(404);
    const plain = await call(box, "GET", `messages/${await message(box, null)}/invitation`);
    expect([plain.status, issue(plain)]).toEqual([404, "none"]);
    const broken = await call(box, "GET", `messages/${await message(box, "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nEND:VCALENDAR\r\n")}/invitation`);
    expect([broken.status, issue(broken)]).toEqual([404, "invalid"]);
  });

  it("does not offer an answer without RSVP, to someone not invited, for a cancellation; shows a REPLY's answers", async () => {
    const noRsvp = await call(box, "GET", `messages/${await message(box, ics(box.address, { rsvp: false }))}/invitation`);
    expect(noRsvp.body).toMatchObject({ canRespond: false, respondAs: null });
    const notMe = await call(box, "GET", `messages/${await message(box, ics(box.address, { attendee: "stranger@example.test" }))}/invitation`);
    expect(notMe.body).toMatchObject({ canRespond: false, respondAs: null, response: null });
    const cancel = await call(box, "GET", `messages/${await message(box, ics(box.address, { method: "CANCEL" }), "CANCEL")}/invitation`);
    expect(cancel.body).toMatchObject({ method: "CANCEL", cancelled: true, canRespond: false });
    const reply = await call(box, "GET", `messages/${await message(box, ics(box.address, { method: "REPLY" }), "REPLY")}/invitation`);
    expect(reply.body.answers).toEqual([
      { name: "Me Myself", address: box.address, partstat: "NEEDS-ACTION" },
      { name: "Someone", address: "someone@example.test", partstat: "ACCEPTED" },
    ]);
    for (const [id, want] of [
      [await message(box, ics(box.address, { rsvp: false })), "no_rsvp"],
      [await message(box, ics(box.address, { attendee: "stranger@example.test" })), "not_invited"],
      [await message(box, ics(box.address, { method: "CANCEL" }), "CANCEL"), "not_request"],
    ] as const) {
      const r = await call(box, "POST", `messages/${id}/invitation/respond`, { partstat: "ACCEPTED", undoSeconds: 5 });
      expect([r.status, issue(r)]).toEqual([409, want]);
    }
  });
});

describe("POST /messages/:id/invitation/respond", () => {
  it("schedules a hidden draft with the iMIP REPLY to the organizer, remembers the answer, replaces it within the undo window, and forgets it on undo", async () => {
    const b = await mailbox();
    const id = await message(b, ics(b.address));
    const r = await call(b, "POST", `messages/${id}/invitation/respond`, { partstat: "ACCEPTED", undoSeconds: 20 });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ partstat: "ACCEPTED" });
    const first = r.body.outboxId as string;
    const row = await t.t.db
      .selectFrom("outbox as o")
      .innerJoin("drafts as d", "d.id", "o.draft_id")
      .select(["o.state", "d.id as draft_id", "d.mailbox_id", "d.to_addrs", "d.subject", "d.text", "d.calendar_reply", "d.reply_to_message_id"])
      .where("o.id", "=", first)
      .executeTakeFirstOrThrow();
    expect(row).toMatchObject({ state: "scheduled", mailbox_id: b.mailboxId, to_addrs: [{ name: "Org Person", address: ORGANIZER }], subject: "Sprejeto: Synthetic planning", text: `${b.address}: povabilo sprejeto.`, reply_to_message_id: id });
    const reply = row.calendar_reply!;
    expect(reply).toContain("METHOD:REPLY\r\n");
    expect(reply).toContain("UID:int-test-event@example.test\r\n");
    expect(reply).toContain("SEQUENCE:3\r\n");
    expect(reply).toContain(`ATTENDEE;PARTSTAT=ACCEPTED;CN=Me Myself:mailto:${b.address}\r\n`);
    expect(reply).toContain(`ORGANIZER;CN=Org Person:mailto:${ORGANIZER}\r\n`);
    expect(reply).not.toContain("someone@example.test");
    // Never saved to the Drafts folder, not a draft the user can open.
    const jobs = await t.t.db.selectFrom("mail_jobs").select("kind").where("mailbox_id", "=", b.mailboxId).execute();
    expect(jobs.map((j) => j.kind)).toEqual(["outbox.send"]);
    expect((await call(b, "GET", `drafts/${row.draft_id}`)).status).toBe(404);
    expect((await call(b, "GET", `messages/${id}/invitation`)).body.response).toEqual({ partstat: "ACCEPTED", state: "scheduled", outboxId: first });

    // A changed answer within the window replaces the first one.
    const second = await call(b, "POST", `messages/${id}/invitation/respond`, { partstat: "DECLINED", undoSeconds: 20 });
    expect(second.status).toBe(201);
    const firstNow = await t.t.db.selectFrom("outbox as o").innerJoin("drafts as d", "d.id", "o.draft_id").select(["o.state", "d.deleted_at"]).where("o.id", "=", first).executeTakeFirstOrThrow();
    expect(firstNow.state).toBe("cancelled");
    expect(firstNow.deleted_at).not.toBeNull();
    expect((await call(b, "GET", `messages/${id}/invitation`)).body.response).toEqual({ partstat: "DECLINED", state: "scheduled", outboxId: second.body.outboxId });

    // Undo: the answer is forgotten and its hidden draft goes.
    expect((await call(b, "DELETE", `outbox/${second.body.outboxId as string}`)).status).toBe(204);
    expect((await call(b, "GET", `messages/${id}/invitation`)).body.response).toBeNull();
    const live = await t.t.db.selectFrom("drafts").select("id").where("mailbox_id", "=", b.mailboxId).where("deleted_at", "is", null).execute();
    expect(live).toEqual([]);
  });

  it("keeps an answer already on its way and shows the answer the organizer's invitation records", async () => {
    const b = await mailbox();
    const id = await message(b, ics(b.address));
    const now = await call(b, "POST", `messages/${id}/invitation/respond`, { partstat: "TENTATIVE", undoSeconds: 0 });
    await t.t.db.updateTable("outbox").set({ state: "sent" }).where("id", "=", now.body.outboxId as string).execute();
    const later = await call(b, "POST", `messages/${id}/invitation/respond`, { partstat: "ACCEPTED", undoSeconds: 10 });
    expect((await t.t.db.selectFrom("outbox").select("state").where("id", "=", now.body.outboxId as string).executeTakeFirstOrThrow()).state).toBe("sent");
    expect((await call(b, "GET", `messages/${id}/invitation`)).body.response).toMatchObject({ partstat: "ACCEPTED", state: "scheduled" });
    await call(b, "DELETE", `outbox/${later.body.outboxId as string}`);
    expect((await call(b, "GET", `messages/${id}/invitation`)).body.response).toMatchObject({ partstat: "TENTATIVE", state: "sent" });

    const c = await mailbox();
    const updated = ics(c.address).replace("PARTSTAT=NEEDS-ACTION;RSVP=TRUE;CN=Me", "PARTSTAT=DECLINED;RSVP=TRUE;CN=Me");
    expect((await call(c, "GET", `messages/${await message(c, updated)}/invitation`)).body.response).toEqual({ partstat: "DECLINED", state: "invitation", outboxId: null });
  });

  it("refuses another user's message and bad input", async () => {
    const id = await message(box, ics(box.address));
    const other = await mailbox();
    expect((await call(other, "POST", `messages/${id}/invitation/respond`, { partstat: "ACCEPTED", undoSeconds: 5 })).status).toBe(404);
    expect((await call(box, "POST", `messages/${id}/invitation/respond`, { partstat: "NEEDS-ACTION", undoSeconds: 5 })).status).toBe(400);
    expect((await call(box, "POST", `messages/${id}/invitation/respond`, { partstat: "ACCEPTED", undoSeconds: 31 })).status).toBe(400);
  });
});
