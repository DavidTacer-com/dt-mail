import { randomUUID } from "node:crypto";
import { DEFAULT_TENANT_ID } from "@dt-mail/db";
import { createTestMailbox } from "@dt-mail/db/test-util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Principal } from "../auth/principal.js";
import { createIntApp, type IntApp } from "../int.test-util.js";
import { asPrincipal } from "../test-app.test-util.js";
import { SignaturesService } from "./signatures.service.js";

// TASK-041: GET/PUT /mailboxes/:id/signature, the identities that carry it and the forward draft that starts with it.
// All content is synthetic.

let t: IntApp;
beforeAll(async () => {
  t = await createIntApp();
});
afterAll(async () => {
  await t.close();
});

type Json = Record<string, unknown> & { error?: { code: string; details?: { field: string; issue: string }[] }; items?: Json[] };
async function call(p: Principal | null, method: string, path: string, body?: unknown) {
  const res = await fetch(`${t.url}/api/v1/${path}`, {
    method,
    headers: { ...(p ? asPrincipal(p) : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as Json, cache: res.headers.get("cache-control") };
}

async function user(): Promise<{ p: Principal; mailbox: string }> {
  const mailbox = await createTestMailbox(t.t.db, { address: `${randomUUID().slice(0, 8)}@sig.example` });
  const { user_id } = await t.t.db.selectFrom("mailboxes").select("user_id").where("id", "=", mailbox).executeTakeFirstOrThrow();
  await t.t.db.updateTable("users").set({ primary_mailbox_id: mailbox }).where("id", "=", user_id).execute();
  return { p: { tenantId: DEFAULT_TENANT_ID, userId: user_id }, mailbox };
}
const stored = (mailbox: string) => t.t.db.selectFrom("mailboxes").select(["signature_html", "signature_on_new", "signature_on_reply"]).where("id", "=", mailbox).executeTakeFirstOrThrow();
const changes = (p: Principal, mailbox: string) => t.t.db.selectFrom("changes").select(["entity", "op"]).where("user_id", "=", p.userId).where("entity_id", "=", mailbox).execute();

const SIG = '<p><strong>Ana Zgled</strong><br />Primer d.o.o.</p><p><a href="https://primer.example">primer.example</a></p>';

describe("GET/PUT /api/v1/mailboxes/:id/signature", () => {
  it("starts empty with both options on; PUT stores the cleaned HTML, returns it, writes an audit row and a change record", async () => {
    const a = await user();
    const first = await call(a.p, "GET", `mailboxes/${a.mailbox}/signature`);
    expect([first.status, first.body, first.cache]).toEqual([200, { html: null, mode: "simple", onNew: true, onReply: true }, "no-store"]);

    const put = await call(a.p, "PUT", `mailboxes/${a.mailbox}/signature`, { html: `${SIG}<script>alert(1)</script><img src="data:image/png;base64,AAAA"><img src="http://x.example/a.png"><p style="position:fixed">x</p>`, onNew: false });
    expect(put.status).toBe(200);
    expect(put.body).toEqual({ html: `${SIG}<p>x</p>`, mode: "simple", onNew: false, onReply: true });
    expect(await stored(a.mailbox)).toEqual({ signature_html: `${SIG}<p>x</p>`, signature_on_new: false, signature_on_reply: true });
    expect((await call(a.p, "GET", `mailboxes/${a.mailbox}/signature`)).body).toEqual(put.body);
    const audit = await t.t.db.selectFrom("audit_log").select(["action", "target"]).where("user_id", "=", a.p.userId).execute();
    expect(audit).toEqual([{ action: "mailbox.signature_updated", target: `mailbox:${a.mailbox}` }]);
    expect(await changes(a.p, a.mailbox)).toEqual([{ entity: "mailbox", op: "upsert" }]);
  });

  it("options left out stay; null or blank HTML clears the signature", async () => {
    const a = await user();
    await call(a.p, "PUT", `mailboxes/${a.mailbox}/signature`, { html: SIG, onReply: false });
    expect((await call(a.p, "PUT", `mailboxes/${a.mailbox}/signature`, { html: SIG })).body).toEqual({ html: SIG, mode: "simple", onNew: true, onReply: false });
    expect((await call(a.p, "PUT", `mailboxes/${a.mailbox}/signature`, { html: "<p> &nbsp; </p><p><br></p>" })).body).toEqual({ html: null, mode: "simple", onNew: true, onReply: false });
    await call(a.p, "PUT", `mailboxes/${a.mailbox}/signature`, { html: SIG });
    expect((await call(a.p, "PUT", `mailboxes/${a.mailbox}/signature`, { html: null, onNew: false, onReply: true })).body).toEqual({ html: null, mode: "simple", onNew: false, onReply: true });
    expect((await stored(a.mailbox)).signature_html).toBeNull();
  });

  it("size: exactly 10 240 bytes after cleaning is stored, one byte more is 400 too_large and nothing changes", async () => {
    const a = await user();
    await call(a.p, "PUT", `mailboxes/${a.mailbox}/signature`, { html: SIG });
    const fill = (n: number) => `<p>${"a".repeat(n - 7)}</p>`; // <p></p> is 7 bytes
    const ok = await call(a.p, "PUT", `mailboxes/${a.mailbox}/signature`, { html: fill(10_240) });
    expect([ok.status, (ok.body.html as string).length]).toEqual([200, 10_240]);
    const over = await call(a.p, "PUT", `mailboxes/${a.mailbox}/signature`, { html: fill(10_241), onNew: false });
    expect([over.status, over.body.error?.code, over.body.error?.details]).toEqual([400, "validation_failed", [{ field: "html", issue: "too_large" }]]);
    expect(await stored(a.mailbox)).toEqual({ signature_html: fill(10_240), signature_on_new: true, signature_on_reply: true });
    // Multi-byte text counts in bytes: 5 120 × "š" (2 bytes) + <p></p> is over the limit.
    expect((await call(a.p, "PUT", `mailboxes/${a.mailbox}/signature`, { html: `<p>${"š".repeat(5_120)}</p>` })).status).toBe(400);
    // Input larger than the DTO allows is refused before any cleaning.
    const huge = await call(a.p, "PUT", `mailboxes/${a.mailbox}/signature`, { html: "a".repeat(200_001) });
    expect([huge.status, huge.body.error?.details?.[0]]).toEqual([400, { field: "html", issue: "max_length" }]);
  });

  it("validation: html is required (string or null), options must be booleans", async () => {
    const a = await user();
    for (const body of [{}, { html: 5 }, { html: SIG, onNew: "yes" }, { html: SIG, onReply: 1 }]) expect((await call(a.p, "PUT", `mailboxes/${a.mailbox}/signature`, body)).status, JSON.stringify(body)).toBe(400);
    expect((await stored(a.mailbox)).signature_html).toBeNull();
  });

  it("only the caller's own mailboxes: another user's, a removed or an unknown one is 404 and unchanged; 401 without a principal", async () => {
    const a = await user();
    const b = await user();
    await call(a.p, "PUT", `mailboxes/${a.mailbox}/signature`, { html: SIG });
    const read = await call(b.p, "GET", `mailboxes/${a.mailbox}/signature`);
    expect([read.status, read.body.error?.code]).toEqual([404, "not_found"]);
    const write = await call(b.p, "PUT", `mailboxes/${a.mailbox}/signature`, { html: "<p>B</p>", onNew: false });
    expect([write.status, write.body.error?.code]).toEqual([404, "not_found"]);
    expect(await stored(a.mailbox)).toEqual({ signature_html: SIG, signature_on_new: true, signature_on_reply: true });
    expect(await changes(b.p, a.mailbox)).toEqual([]);
    expect((await call(a.p, "GET", `mailboxes/${randomUUID()}/signature`)).status).toBe(404);
    expect((await call(a.p, "GET", "mailboxes/not-a-uuid/signature")).status).toBe(400);
    await t.t.db.updateTable("mailboxes").set({ status: "removing" }).where("id", "=", a.mailbox).execute();
    expect((await call(a.p, "GET", `mailboxes/${a.mailbox}/signature`)).status).toBe(404);
    expect((await call(a.p, "PUT", `mailboxes/${a.mailbox}/signature`, { html: null })).status).toBe(404);
    expect((await stored(a.mailbox)).signature_html).toBe(SIG);
    expect((await call(null, "GET", `mailboxes/${a.mailbox}/signature`)).status).toBe(401);
    expect((await call(null, "PUT", `mailboxes/${a.mailbox}/signature`, { html: null })).status).toBe(401);
  });

  it("the service is reusable without HTTP (TASK-042 MCP): same rules", async () => {
    const a = await user();
    const b = await user();
    const service = t.app.get(SignaturesService);
    expect(await service.set(a.p, a.mailbox, { html: `${SIG}<script>x</script>` })).toEqual({ html: SIG, mode: "simple", onNew: true, onReply: true });
    await expect(service.set(b.p, a.mailbox, { html: null })).rejects.toMatchObject({ code: "not_found" });
    expect(await service.get(a.p, a.mailbox)).toEqual({ html: SIG, mode: "simple", onNew: true, onReply: true });
  });
});

describe("signatures in identities and forwards", () => {
  it("GET /identities carries each mailbox's own signature and options", async () => {
    const a = await user();
    await call(a.p, "PUT", `mailboxes/${a.mailbox}/signature`, { html: SIG, onReply: false });
    const ids = await call(a.p, "GET", "identities");
    expect(ids.body.items).toEqual([{ mailboxId: a.mailbox, address: expect.any(String), displayName: null, signatureHtml: SIG, signatureMode: "simple", signatureOnNew: true, signatureOnReply: false, isDefault: true }]);
  });

  async function message(mailboxId: string): Promise<string> {
    const m = await t.t.db
      .insertInto("messages")
      .values({
        tenant_id: DEFAULT_TENANT_ID,
        mailbox_id: mailboxId,
        identity_key: `m:${randomUUID()}`,
        subject: "Zgled",
        from_addrs: JSON.stringify([{ name: "Bor", address: "bor@fixture.example" }]),
        to_addrs: JSON.stringify([]),
        cc_addrs: JSON.stringify([]),
        reply_to_addrs: JSON.stringify([]),
        received_at: new Date(),
        size: 10,
        body_state: "fetched",
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await t.t.db.insertInto("message_bodies").values({ message_id: m.id, tenant_id: DEFAULT_TENANT_ID, text_body: "Besedilo", html_body: null }).execute();
    return m.id;
  }

  it("a forward draft starts with an empty line and the signature (HTML and text) while it goes on replies and forwards", async () => {
    const a = await user();
    await call(a.p, "PUT", `mailboxes/${a.mailbox}/signature`, { html: SIG });
    const on = await call(a.p, "POST", `messages/${await message(a.mailbox)}/forward`, {});
    expect(on.status).toBe(201);
    expect([on.body.html, on.body.text]).toEqual([`<p></p>${SIG}`, "Ana Zgled\nPrimer d.o.o.\n\nprimer.example <https://primer.example>"]);
    await call(a.p, "PUT", `mailboxes/${a.mailbox}/signature`, { html: SIG, onReply: false });
    const off = await call(a.p, "POST", `messages/${await message(a.mailbox)}/forward`, {});
    expect([off.body.html, off.body.text]).toEqual(["<p></p>", ""]);
  });
});

// TASK-041b (ADR-070): HTML signatures — the mode, its own cleaning and limit, the preview, identities and forwards.
// As the api stores it (cleaning is stable on its own output; an image's `src` comes last).
const TABLE =
  '<table cellpadding="0" cellspacing="0" style="font-family:Arial, sans-serif"><tr><td style="padding-right:12px"><img width="64" alt="Logo" src="https://cdn.sig.example/logo.png" /></td><td><b style="color:#1d6f5f">Ana Zgled</b><br /><a href="tel:+38610000000" target="_blank" rel="noopener noreferrer">01 000 00 00</a></td></tr></table>';

describe("HTML signatures", () => {
  it("PUT with mode html keeps tables and safe styles, drops the rest; GET and identities say html; the mode left out stays", async () => {
    const a = await user();
    const put = await call(a.p, "PUT", `mailboxes/${a.mailbox}/signature`, {
      html: `${TABLE.replace("<table ", '<table class="x" onclick="steal()" ').replace("padding-right:12px", "padding-right:12px;position:fixed;background-image:url(https://x.example/t.png)")}<script>alert(1)</script><iframe src="https://x.example"></iframe>`,
      mode: "html",
    });
    expect(put.status).toBe(200);
    expect(put.body).toEqual({ html: TABLE, mode: "html", onNew: true, onReply: true });
    expect((await t.t.db.selectFrom("mailboxes").select(["signature_html", "signature_mode"]).where("id", "=", a.mailbox).executeTakeFirstOrThrow())).toEqual({ signature_html: TABLE, signature_mode: "html" });
    expect((await call(a.p, "GET", `mailboxes/${a.mailbox}/signature`)).body).toEqual(put.body);
    expect((await call(a.p, "GET", "identities")).body.items![0]).toMatchObject({ signatureHtml: TABLE, signatureMode: "html" });
    // A client that sends no mode (TASK-041's web client) keeps the HTML rules.
    expect((await call(a.p, "PUT", `mailboxes/${a.mailbox}/signature`, { html: TABLE, onNew: false })).body).toEqual({ html: TABLE, mode: "html", onNew: false, onReply: true });
    // The same table as a simple signature: only its text and the composer's markup stay.
    const simple = await call(a.p, "PUT", `mailboxes/${a.mailbox}/signature`, { html: TABLE, mode: "simple" });
    expect(simple.body).toMatchObject({ mode: "simple", html: '<img src="https://cdn.sig.example/logo.png" alt="Logo" width="64" /><strong>Ana Zgled</strong><br />01 000 00 00' });
    expect((await call(a.p, "PUT", `mailboxes/${a.mailbox}/signature`, { html: TABLE, mode: "fancy" })).status).toBe(400);
  });

  it("size: an HTML signature may have exactly 32 768 bytes after cleaning, one more is 400 too_large; a simple one keeps 10 240", async () => {
    const a = await user();
    await call(a.p, "PUT", `mailboxes/${a.mailbox}/signature`, { html: TABLE, mode: "html" });
    const fill = (n: number) => `<div>${"a".repeat(n - 11)}</div>`; // <div></div> is 11 bytes
    const ok = await call(a.p, "PUT", `mailboxes/${a.mailbox}/signature`, { html: fill(32_768), mode: "html" });
    expect([ok.status, ok.body.mode, (ok.body.html as string).length]).toEqual([200, "html", 32_768]);
    const over = await call(a.p, "PUT", `mailboxes/${a.mailbox}/signature`, { html: fill(32_769), mode: "html" });
    expect([over.status, over.body.error?.details]).toEqual([400, [{ field: "html", issue: "too_large" }]]);
    expect((await stored(a.mailbox)).signature_html).toBe(fill(32_768));
    // Pasted code larger than the limit is fine when cleaning brings it under: 150 000 characters of comments and styles.
    const padded = `<!--${"x".repeat(120_000)}--><style>${"p{color:red}".repeat(2_000)}</style>${TABLE}`;
    const big = await call(a.p, "PUT", `mailboxes/${a.mailbox}/signature`, { html: padded, mode: "html" });
    expect([big.status, big.body.html]).toEqual([200, TABLE]);
    // The simple limit is unchanged.
    const simple = await call(a.p, "PUT", `mailboxes/${a.mailbox}/signature`, { html: `<p>${"a".repeat(10_234)}</p>`, mode: "simple" });
    expect([simple.status, simple.body.error?.details]).toEqual([400, [{ field: "html", issue: "too_large" }]]);
    // The database's own check follows the larger limit (and refuses beyond it).
    await t.t.db.updateTable("mailboxes").set({ signature_html: "a".repeat(32_768) }).where("id", "=", a.mailbox).execute();
    await expect(t.t.db.updateTable("mailboxes").set({ signature_html: "a".repeat(32_769) }).where("id", "=", a.mailbox).execute()).rejects.toThrow(/mailboxes_signature_html_check/);
    await expect(t.t.db.updateTable("mailboxes").set({ signature_mode: "other" as never }).where("id", "=", a.mailbox).execute()).rejects.toThrow(/check/);
  });

  it("POST …/signature/preview cleans without storing and names what was removed; another user's mailbox is 404", async () => {
    const a = await user();
    const b = await user();
    await call(a.p, "PUT", `mailboxes/${a.mailbox}/signature`, { html: SIG });
    const pv = await call(a.p, "POST", `mailboxes/${a.mailbox}/signature/preview`, {
      html: `<div class="x" onclick="x()" style="color:red;position:absolute">A<script>s()</script><img src="http://x.example/a.png"><a href="javascript:x()">b</a></div>`,
      mode: "html",
    });
    expect([pv.status, pv.cache]).toEqual([200, "no-store"]);
    expect(pv.body).toEqual({
      html: '<div style="color:red">A<span>b</span></div>',
      bytes: 44,
      maxBytes: 32_768,
      removed: { tags: ["script"], attributes: ["class", "onclick"], styles: ["position"], images: 1, links: 1 },
    });
    const simple = await call(a.p, "POST", `mailboxes/${a.mailbox}/signature/preview`, { html: "<div><b>A</b></div>", mode: "simple" });
    expect(simple.body).toEqual({ html: "<p><strong>A</strong></p>", bytes: 25, maxBytes: 10_240, removed: null });
    // Nothing stored, no audit or change record from a preview.
    expect(await stored(a.mailbox)).toEqual({ signature_html: SIG, signature_on_new: true, signature_on_reply: true });
    expect(await changes(a.p, a.mailbox)).toHaveLength(1);
    expect((await call(b.p, "POST", `mailboxes/${a.mailbox}/signature/preview`, { html: "x", mode: "html" })).status).toBe(404);
    expect((await call(a.p, "POST", `mailboxes/${a.mailbox}/signature/preview`, { html: "x", mode: "other" })).status).toBe(400);
    expect((await call(a.p, "POST", `mailboxes/${a.mailbox}/signature/preview`, { html: "a".repeat(200_001), mode: "html" })).status).toBe(400);
    expect((await call(null, "POST", `mailboxes/${a.mailbox}/signature/preview`, { html: "x", mode: "html" })).status).toBe(401);
  });

  it("a forward draft starts with the HTML signature in its marked block; the text part is readable", async () => {
    const a = await user();
    await call(a.p, "PUT", `mailboxes/${a.mailbox}/signature`, { html: TABLE, mode: "html" });
    const m = await t.t.db
      .insertInto("messages")
      .values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: a.mailbox, identity_key: `m:${randomUUID()}`, subject: "Zgled", from_addrs: JSON.stringify([{ name: "Bor", address: "bor@fixture.example" }]), to_addrs: JSON.stringify([]), cc_addrs: JSON.stringify([]), reply_to_addrs: JSON.stringify([]), received_at: new Date(), size: 10, body_state: "fetched" })
      .returning("id")
      .executeTakeFirstOrThrow();
    await t.t.db.insertInto("message_bodies").values({ message_id: m.id, tenant_id: DEFAULT_TENANT_ID, text_body: "Besedilo", html_body: null }).execute();
    const fwd = await call(a.p, "POST", `messages/${m.id}/forward`, {});
    expect(fwd.status).toBe(201);
    expect([fwd.body.html, fwd.body.text]).toEqual([`<p></p><div data-dt-signature="html">${TABLE}</div>`, "[Logo] Ana Zgled\n01 000 00 00 <+38610000000>"]);
  });
});
