import { randomUUID } from "node:crypto";
import { DEFAULT_TENANT_ID } from "@dt-mail/db";
import { createTestMailbox } from "@dt-mail/db/test-util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Principal } from "../auth/principal.js";
import { createIntApp, type IntApp } from "../int.test-util.js";
import { asPrincipal } from "../test-app.test-util.js";

// POST /messages/:id/forward (TASK-018d): the draft, the pending attachment copies and the jobs, as the api leaves
// them. The IMAP fetch is the worker's (apps/worker/src/jobs/forward.int.test.ts); all mail here is synthetic.

let t: IntApp;
beforeAll(async () => {
  t = await createIntApp();
});
afterAll(async () => {
  await t.close();
});

type Json = Record<string, unknown>;
async function call(p: Principal | null, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`${t.url}/api/v1/${path}`, {
    method,
    headers: { ...(p ? asPrincipal(p) : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as Json, replayed: res.headers.get("idempotent-replayed") };
}

async function user(): Promise<{ p: Principal; mailbox: string }> {
  const mailbox = await createTestMailbox(t.t.db, { address: `${randomUUID().slice(0, 8)}@forward.example` });
  const { user_id } = await t.t.db.selectFrom("mailboxes").select("user_id").where("id", "=", mailbox).executeTakeFirstOrThrow();
  return { p: { tenantId: DEFAULT_TENANT_ID, userId: user_id }, mailbox };
}

const HTML = '<p>Pozdravljeni,</p><p>v prilogi je načrt.</p><img src="cid:logo@fixture" alt="logo" /><img data-dt-src="https://img.example/t.png" />';

/** A synthetic message with a body and attachments as the worker stores them. */
async function message(mailboxId: string, over: { subject?: string; html?: string | null; text?: string | null; bodyState?: "fetched" | "pending" | "failed"; cc?: Json[] } = {}) {
  const m = await t.t.db
    .insertInto("messages")
    .values({
      tenant_id: DEFAULT_TENANT_ID,
      mailbox_id: mailboxId,
      identity_key: `m:${randomUUID()}`,
      message_id_hdr: `${randomUUID()}@fixture.example`,
      subject: over.subject ?? "Načrt za december",
      from_addrs: JSON.stringify([{ name: "Ana Novak", address: "ana@fixture.example" }]),
      to_addrs: JSON.stringify([{ name: null, address: "me@fixture.example" }]),
      cc_addrs: JSON.stringify(over.cc ?? []),
      reply_to_addrs: JSON.stringify([]),
      received_at: new Date("2026-11-28T09:15:00Z"),
      sent_at: new Date("2026-11-28T09:14:00Z"),
      size: 100,
      body_state: over.bodyState ?? "fetched",
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  if ((over.bodyState ?? "fetched") === "fetched") {
    await t.t.db.insertInto("message_bodies").values({ message_id: m.id, tenant_id: DEFAULT_TENANT_ID, text_body: over.text === undefined ? "Pozdravljeni" : over.text, html_body: over.html === undefined ? HTML : over.html }).execute();
  }
  const att = await t.t.db
    .insertInto("attachments")
    .values([
      { tenant_id: DEFAULT_TENANT_ID, message_id: m.id, part_id: "2", filename: "nacrt.pdf", mime: "application/pdf", size: 4000, inline: false },
      { tenant_id: DEFAULT_TENANT_ID, message_id: m.id, part_id: "3", filename: "logo.png", mime: "image/png", size: 300, inline: true, content_id: "logo@fixture" },
      // Inline but never referenced by the HTML: not carried (the reader does not show it either).
      { tenant_id: DEFAULT_TENANT_ID, message_id: m.id, part_id: "4", filename: "unused.png", mime: "image/png", size: 200, inline: true, content_id: "unused@fixture" },
      { tenant_id: DEFAULT_TENANT_ID, message_id: m.id, part_id: "5", filename: "tabela.xlsx", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", size: 2000, inline: false },
    ])
    .returning(["id", "part_id"])
    .execute();
  return { id: m.id, att: Object.fromEntries(att.map((a) => [a.part_id, a.id])) as Record<string, string> };
}

const jobs = (mailbox: string) => t.t.db.selectFrom("mail_jobs").select(["kind", "payload", "dedupe_key"]).where("mailbox_id", "=", mailbox).where("state", "=", "queued").orderBy("kind").execute();

describe("POST /messages/:id/forward", () => {
  it("makes a forward draft: Fwd: subject, empty To, header block + original, pending copies of files and referenced inline images, jobs queued", async () => {
    const a = await user();
    const m = await message(a.mailbox, { cc: [{ name: "Bor", address: "bor@fixture.example" }] });
    const res = await call(a.p, "POST", `messages/${m.id}/forward`, { timeZone: "Europe/Ljubljana" });
    expect(res.status).toBe(201);
    const d = res.body;
    expect(d).toMatchObject({ mailboxId: a.mailbox, version: 1, forwardOfMessageId: m.id, replyToMessageId: null, to: [], cc: [], bcc: [], subject: "Fwd: Načrt za december", html: "<p></p>", text: "" });
    // The header block in the user's language (sl by default), with Kp because the original had Cc.
    const fh = d.forwardedHtml as string;
    expect(fh).toContain("---------- Posredovano sporočilo ----------");
    expect(fh).toContain("Od: Ana Novak &lt;ana@fixture.example&gt;");
    expect(fh).toContain("Zadeva: Načrt za december");
    expect(fh).toContain("Za: me@fixture.example");
    expect(fh).toContain("Kp: Bor &lt;bor@fixture.example&gt;");
    expect(fh).toMatch(/Datum: sobota, 28\. november 2026,? (ob )?10:14/);
    // The original as stored: remote image still blocked; the inline image points at the original's part (signed) or
    // is left without a src when no vault key is loaded, never at an outside URL.
    expect(fh).toContain('<p>v prilogi je načrt.</p>');
    expect(fh).toContain('data-dt-src="https://img.example/t.png"');
    expect(fh).not.toContain("cid:logo@fixture");
    expect(d.forwardedText).toMatch(/^---------- Posredovano sporočilo ----------\nOd: Ana Novak <ana@fixture\.example>\nDatum: .+\nZadeva: Načrt za december\nZa: me@fixture\.example\nKp: Bor <bor@fixture\.example>\n\nPozdravljeni$/);

    const atts = d.attachments as Json[];
    expect(atts.map((x) => [x.filename, x.mime, x.size, x.state, x.inline, x.errorCode])).toEqual([
      ["nacrt.pdf", "application/pdf", 4000, "pending", false, null],
      ["logo.png", "image/png", 300, "pending", true, null],
      ["tabela.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", 2000, "pending", false, null],
    ]);
    // New ids (copies), not the original attachment ids.
    expect(d.attachmentIds).toEqual(atts.map((x) => x.id));
    for (const id of Object.values(m.att)) expect(d.attachmentIds).not.toContain(id);
    const rows = await t.t.db.selectFrom("uploads").select(["id", "user_id", "state", "content", "source_attachment_id", "content_id"]).where("id", "in", d.attachmentIds as string[]).execute();
    expect(rows.every((r) => r.user_id === a.p.userId && r.state === "pending" && r.content === null)).toBe(true);
    expect(rows.map((r) => r.source_attachment_id).sort()).toEqual([m.att["2"], m.att["3"], m.att["5"]].sort());
    expect(rows.find((r) => r.source_attachment_id === m.att["3"])!.content_id).toBe("logo@fixture");

    expect(await jobs(a.mailbox)).toEqual([
      { kind: "draft.append", payload: { draftId: d.id, version: 1 }, dedupe_key: `draft:${d.id}` },
      { kind: "forward.fetch", payload: { draftId: d.id }, dedupe_key: `forward:${d.id}` },
    ]);
    expect((await call(a.p, "GET", `drafts/${d.id as string}`)).body).toEqual(d);
    // Other devices refresh Osnutki (ADR-053): one change record with ids only.
    expect(await t.t.db.selectFrom("changes").select(["entity", "op"]).where("user_id", "=", a.p.userId).where("entity_id", "=", d.id as string).execute()).toEqual([{ entity: "draft", op: "upsert" }]);
  });

  it("another user's message (or an unknown id) is 404 and makes nothing", async () => {
    const a = await user();
    const b = await user();
    const m = await message(a.mailbox);
    const before = await t.t.db.selectFrom("drafts").select("id").where("user_id", "=", b.p.userId).execute();
    const foreign = await call(b.p, "POST", `messages/${m.id}/forward`, {});
    expect([foreign.status, (foreign.body.error as Json | undefined)?.code]).toEqual([404, "not_found"]);
    expect((await call(b.p, "POST", `messages/${randomUUID()}/forward`, {})).status).toBe(404);
    expect(await t.t.db.selectFrom("drafts").select("id").where("user_id", "=", b.p.userId).execute()).toEqual(before);
    expect(await t.t.db.selectFrom("uploads").select("id").where("user_id", "=", b.p.userId).execute()).toEqual([]);
    expect(await jobs(b.mailbox)).toEqual([]);
    expect((await call(null, "POST", `messages/${m.id}/forward`, {})).status).toBe(401);
  });

  it("Idempotency-Key: a repeat replays the same draft; the same key on another message is 422", async () => {
    const a = await user();
    const m = await message(a.mailbox);
    const other = await message(a.mailbox);
    const key = randomUUID();
    const first = await call(a.p, "POST", `messages/${m.id}/forward`, {}, { "idempotency-key": key });
    const again = await call(a.p, "POST", `messages/${m.id}/forward`, {}, { "idempotency-key": key });
    expect(first.status).toBe(201);
    expect([again.status, again.replayed, again.body.id]).toEqual([201, "true", first.body.id]);
    const drafts = await t.t.db.selectFrom("drafts").select("id").where("forward_of_message_id", "=", m.id).execute();
    expect(drafts).toHaveLength(1);
    expect(await t.t.db.selectFrom("uploads").select("id").where("user_id", "=", a.p.userId).execute()).toHaveLength(3);
    expect((await call(a.p, "POST", `messages/${other.id}/forward`, {}, { "idempotency-key": key })).status).toBe(422);
  });

  it("subject prefixes are not doubled; English labels for an English user; a text original stays text", async () => {
    const a = await user();
    await t.t.db.updateTable("users").set({ locale: "en" }).where("id", "=", a.p.userId).execute();
    const cases: [string, string][] = [
      ["Fwd: Plan", "Fwd: Plan"],
      ["FW: Plan", "FW: Plan"],
      ["Posl.: Plan", "Posl.: Plan"],
      ["Re: Plan", "Fwd: Plan"],
      ["", "Fwd:"],
    ];
    for (const [subject, want] of cases) {
      const m = await message(a.mailbox, { subject, html: null, text: "line one\n<b>two</b>" });
      const res = await call(a.p, "POST", `messages/${m.id}/forward`, { timeZone: "UTC" });
      expect(res.body.subject).toBe(want);
      expect(res.body.forwardedHtml).toContain("---------- Forwarded message ----------");
      expect(res.body.forwardedHtml).toContain('style="white-space: pre-wrap">line one\n&lt;b&gt;two&lt;/b&gt;</div>');
      expect(res.body.forwardedHtml).toMatch(/Date: Saturday,? 28 November 2026( at)?,? 09:14/);
      expect(res.body.forwardedHtml).not.toContain("Cc:");
      // No HTML: no inline images to carry, only the two files.
      expect((res.body.attachments as Json[]).map((x) => x.filename)).toEqual(["nacrt.pdf", "tabela.xlsx"]);
    }
  });

  it("a body not downloaded yet is 409 body_pending and asks for it; a body that failed forwards with the header only", async () => {
    const a = await user();
    const pending = await message(a.mailbox, { bodyState: "pending" });
    const res = await call(a.p, "POST", `messages/${pending.id}/forward`, {});
    expect([res.status, (res.body.error as Json | undefined)?.details]).toEqual([409, [{ field: "id", issue: "body_pending" }]]);
    expect((await t.t.db.selectFrom("messages").select("body_requested_at").where("id", "=", pending.id).executeTakeFirstOrThrow()).body_requested_at).not.toBeNull();
    const failed = await message(a.mailbox, { bodyState: "failed" });
    const ok = await call(a.p, "POST", `messages/${failed.id}/forward`, {});
    expect(ok.status).toBe(201);
    expect(ok.body.forwardedHtml).toContain("Posredovano sporočilo");
  });

  it("bad time zone value → 400; unknown zone name → the default zone", async () => {
    const a = await user();
    const m = await message(a.mailbox);
    expect((await call(a.p, "POST", `messages/${m.id}/forward`, { timeZone: "Europe/Ljubljana\r\nX" })).status).toBe(400);
    expect((await call(a.p, "POST", `messages/${m.id}/forward`, { extra: 1 })).status).toBe(400);
    const res = await call(a.p, "POST", `messages/${m.id}/forward`, { timeZone: "Mars/Olympus" });
    expect(res.body.forwardedHtml).toMatch(/Datum: sobota, 28\. november 2026,? (ob )?10:14/);
  });

  it("send waits for the copies (409 pending), refuses failed ones and a total over 25 MB; the draft may keep (not grow) an oversized set", async () => {
    const a = await user();
    const m = await message(a.mailbox);
    const d = (await call(a.p, "POST", `messages/${m.id}/forward`, {})).body;
    const id = d.id as string;
    const ids = d.attachmentIds as string[];
    const put = (over: Json, version: number) =>
      call(a.p, "PUT", `drafts/${id}`, { mailboxId: a.mailbox, to: [{ address: "rcpt@fixture.example" }], cc: [], bcc: [], subject: "Fwd: x", html: "<p>Glej spodaj</p>", text: "Glej spodaj", attachmentIds: ids, version, ...over });
    expect((await put({}, 1)).status).toBe(200);
    // PUT keeps the forwarded part (not a field of the input).
    expect((await call(a.p, "GET", `drafts/${id}`)).body.forwardedHtml).toBe(d.forwardedHtml);
    const send = () => call(a.p, "POST", `drafts/${id}/send`, { undoSeconds: 0 });
    let res = await send();
    expect([res.status, (res.body.error as Json | undefined)?.details]).toEqual([409, [{ field: "attachmentIds", issue: "pending" }]]);

    await t.t.db.updateTable("uploads").set({ state: "ready", content: Buffer.from("x"), size: 1 }).where("id", "in", ids).execute();
    await t.t.db.updateTable("uploads").set({ state: "failed", content: null, error_code: "unavailable" }).where("id", "=", ids[0]!).execute();
    res = await send();
    expect([res.status, (res.body.error as Json | undefined)?.details]).toEqual([400, [{ field: "attachmentIds", issue: "failed" }]]);

    // A forward copy may carry the original's size until fetched; a ready one over the total cap cannot be sent.
    await t.t.db.updateTable("uploads").set({ state: "pending", content: null, error_code: null, size: 20 * 1024 * 1024 }).where("id", "=", ids[0]!).execute();
    await t.t.db.updateTable("uploads").set({ state: "ready", content: Buffer.from("y"), size: 20 * 1024 * 1024 }).where("id", "=", ids[0]!).execute();
    await t.t.db.updateTable("uploads").set({ size: 10 * 1024 * 1024 }).where("id", "=", ids[2]!).execute();
    res = await send();
    expect([res.status, (res.body.error as Json | undefined)?.details]).toEqual([400, [{ field: "attachmentIds", issue: "too_large" }]]);
    // Keeping the oversized set is allowed (2), adding an upload to it is not, removing one makes it sendable (3).
    expect((await put({}, 2)).status).toBe(200);
    const up = await t.t.db.insertInto("uploads").values({ tenant_id: DEFAULT_TENANT_ID, user_id: a.p.userId, filename: "more.txt", mime: "text/plain", size: 10, content: Buffer.from("0123456789") }).returning("id").executeTakeFirstOrThrow();
    const grow = await put({ attachmentIds: [...ids, up.id] }, 3);
    expect([grow.status, (grow.body.error as Json | undefined)?.details]).toEqual([400, [{ field: "attachmentIds", issue: "too_large" }]]);
    expect((await put({ attachmentIds: ids.slice(1) }, 3)).status).toBe(200);
    res = await send();
    expect(res.status).toBe(201);
  });

  it("dropForwarded removes the forwarded part and its inline images for good; the files stay; a plain draft is unaffected (TASK-078)", async () => {
    const a = await user();
    const m = await message(a.mailbox);
    const d = (await call(a.p, "POST", `messages/${m.id}/forward`, {})).body;
    const id = d.id as string;
    const ids = d.attachmentIds as string[];
    const inline = (d.attachments as Json[]).filter((x) => x.inline).map((x) => x.id);
    expect(inline).toHaveLength(1);
    const put = (over: Json, version: number) =>
      call(a.p, "PUT", `drafts/${id}`, { mailboxId: a.mailbox, forwardOfMessageId: m.id, to: [], cc: [], bcc: [], subject: "Fwd: x", html: "<p>Samo priponke</p>", text: "Samo priponke", attachmentIds: ids, version, ...over });
    expect((await put({ dropForwarded: "yes" }, 1)).status).toBe(400);
    const res = await put({ dropForwarded: true }, 1);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ version: 2, forwardedHtml: "", forwardedText: "", forwardOfMessageId: m.id, html: "<p>Samo priponke</p>" });
    expect(res.body.attachmentIds).toEqual(ids.filter((x) => !inline.includes(x)));
    expect((res.body.attachments as Json[]).map((x) => x.filename)).toEqual(["nacrt.pdf", "tabela.xlsx"]);
    const row = await t.t.db.selectFrom("drafts").select(["forwarded_html", "forwarded_text"]).where("id", "=", id).executeTakeFirstOrThrow();
    expect(row).toEqual({ forwarded_html: "", forwarded_text: "" });
    // A later save without the flag cannot bring it back; repeating it is harmless.
    expect((await put({ attachmentIds: res.body.attachmentIds }, 2)).body.forwardedHtml).toBe("");
    expect((await put({ attachmentIds: res.body.attachmentIds, dropForwarded: true }, 3)).status).toBe(200);
    // Another user's draft is still 404 with the flag.
    const b = await user();
    expect((await call(b.p, "PUT", `drafts/${id}`, { mailboxId: b.mailbox, to: [], cc: [], bcc: [], subject: "x", html: "", text: "", attachmentIds: [], version: 4, dropForwarded: true })).status).toBe(404);
  });
});
