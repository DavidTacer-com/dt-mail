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
    expect([first.status, first.body, first.cache]).toEqual([200, { html: null, onNew: true, onReply: true }, "no-store"]);

    const put = await call(a.p, "PUT", `mailboxes/${a.mailbox}/signature`, { html: `${SIG}<script>alert(1)</script><img src="data:image/png;base64,AAAA"><img src="http://x.example/a.png"><p style="position:fixed">x</p>`, onNew: false });
    expect(put.status).toBe(200);
    expect(put.body).toEqual({ html: `${SIG}<p>x</p>`, onNew: false, onReply: true });
    expect(await stored(a.mailbox)).toEqual({ signature_html: `${SIG}<p>x</p>`, signature_on_new: false, signature_on_reply: true });
    expect((await call(a.p, "GET", `mailboxes/${a.mailbox}/signature`)).body).toEqual(put.body);
    const audit = await t.t.db.selectFrom("audit_log").select(["action", "target"]).where("user_id", "=", a.p.userId).execute();
    expect(audit).toEqual([{ action: "mailbox.signature_updated", target: `mailbox:${a.mailbox}` }]);
    expect(await changes(a.p, a.mailbox)).toEqual([{ entity: "mailbox", op: "upsert" }]);
  });

  it("options left out stay; null or blank HTML clears the signature", async () => {
    const a = await user();
    await call(a.p, "PUT", `mailboxes/${a.mailbox}/signature`, { html: SIG, onReply: false });
    expect((await call(a.p, "PUT", `mailboxes/${a.mailbox}/signature`, { html: SIG })).body).toEqual({ html: SIG, onNew: true, onReply: false });
    expect((await call(a.p, "PUT", `mailboxes/${a.mailbox}/signature`, { html: "<p> &nbsp; </p><p><br></p>" })).body).toEqual({ html: null, onNew: true, onReply: false });
    await call(a.p, "PUT", `mailboxes/${a.mailbox}/signature`, { html: SIG });
    expect((await call(a.p, "PUT", `mailboxes/${a.mailbox}/signature`, { html: null, onNew: false, onReply: true })).body).toEqual({ html: null, onNew: false, onReply: true });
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
    const huge = await call(a.p, "PUT", `mailboxes/${a.mailbox}/signature`, { html: "a".repeat(50_001) });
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
    expect(await service.set(a.p, a.mailbox, { html: `${SIG}<script>x</script>` })).toEqual({ html: SIG, onNew: true, onReply: true });
    await expect(service.set(b.p, a.mailbox, { html: null })).rejects.toMatchObject({ code: "not_found" });
    expect(await service.get(a.p, a.mailbox)).toEqual({ html: SIG, onNew: true, onReply: true });
  });
});

describe("signatures in identities and forwards", () => {
  it("GET /identities carries each mailbox's own signature and options", async () => {
    const a = await user();
    await call(a.p, "PUT", `mailboxes/${a.mailbox}/signature`, { html: SIG, onReply: false });
    const ids = await call(a.p, "GET", "identities");
    expect(ids.body.items).toEqual([{ mailboxId: a.mailbox, address: expect.any(String), displayName: null, signatureHtml: SIG, signatureOnNew: true, signatureOnReply: false, isDefault: true }]);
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
