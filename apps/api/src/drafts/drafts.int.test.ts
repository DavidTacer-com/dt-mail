import { randomUUID } from "node:crypto";
import { DEFAULT_TENANT_ID } from "@dt-mail/db";
import { createTestMailbox } from "@dt-mail/db/test-util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Principal } from "../auth/principal.js";
import { createIntApp, type IntApp } from "../int.test-util.js";
import { asPrincipal } from "../test-app.test-util.js";
import { MAX_UPLOAD_BYTES } from "./uploads.controller.js";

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
  return { status: res.status, body: (text ? JSON.parse(text) : null) as Json };
}

async function user(): Promise<{ p: Principal; mailbox: string }> {
  const mailbox = await createTestMailbox(t.t.db, { address: `${randomUUID().slice(0, 8)}@drafts.example` });
  const { user_id } = await t.t.db.selectFrom("mailboxes").select("user_id").where("id", "=", mailbox).executeTakeFirstOrThrow();
  return { p: { tenantId: DEFAULT_TENANT_ID, userId: user_id }, mailbox };
}

async function upload(p: Principal | null, name = "note.txt", bytes: Buffer = Buffer.from("hello"), type = "text/plain") {
  const form = new FormData();
  form.append("file", new Blob([bytes], { type }), name);
  const res = await fetch(`${t.url}/api/v1/uploads`, { method: "POST", headers: p ? asPrincipal(p) : {}, body: form });
  return { status: res.status, body: (await res.json()) as Json };
}

const input = (mailboxId: string, over: Json = {}) => ({
  mailboxId,
  to: [{ name: "Ana", address: "ana@rcpt.example" }],
  cc: [],
  bcc: [{ address: "hidden@rcpt.example" }],
  subject: "Hello",
  html: '<p onclick="x()">Hi <img src="https://img.example/a.png"><script>alert(1)</script></p>',
  text: "Hi",
  attachmentIds: [],
  ...over,
});

const jobs = (mailbox: string) =>
  t.t.db.selectFrom("mail_jobs").select(["kind", "payload", "state", "dedupe_key"]).where("mailbox_id", "=", mailbox).orderBy("created_at").execute();

describe("drafts", () => {
  it("create → get → update → delete; HTML sanitised; one queued job per draft carrying the latest version", async () => {
    const a = await user();
    const up = await upload(a.p);
    expect(up.status).toBe(201);
    const created = await call(a.p, "POST", "drafts", input(a.mailbox, { attachmentIds: [up.body.id] }));
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      mailboxId: a.mailbox,
      version: 1,
      to: [{ name: "Ana", address: "ana@rcpt.example" }],
      bcc: [{ name: null, address: "hidden@rcpt.example" }],
      html: '<p>Hi <img src="https://img.example/a.png" /></p>',
      attachmentIds: [up.body.id],
      attachments: [{ id: up.body.id, filename: "note.txt", mime: "text/plain", size: 5 }],
      replyToMessageId: null,
    });
    const id = created.body.id as string;
    expect((await call(a.p, "GET", `drafts/${id}`)).body).toEqual(created.body);

    const updated = await call(a.p, "PUT", `drafts/${id}`, { ...input(a.mailbox, { subject: "Second" }), version: 1 });
    expect(updated.status).toBe(200);
    expect(updated.body).toMatchObject({ version: 2, subject: "Second", attachmentIds: [] });
    // The first job was still queued: merged into one with the newer version.
    expect(await jobs(a.mailbox)).toEqual([{ kind: "draft.append", payload: { draftId: id, version: 2 }, state: "queued", dedupe_key: `draft:${id}` }]);

    const stale = await call(a.p, "PUT", `drafts/${id}`, { ...input(a.mailbox), version: 1 });
    expect([stale.status, (stale.body.error as Json).code]).toEqual([409, "conflict"]);

    // A running job does not swallow the next write.
    await t.t.db.updateTable("mail_jobs").set({ state: "running" }).where("mailbox_id", "=", a.mailbox).execute();
    await call(a.p, "PUT", `drafts/${id}`, { ...input(a.mailbox), version: 2 });
    expect((await jobs(a.mailbox)).map((j) => [j.kind, j.state, (j.payload as Json).version])).toEqual([
      ["draft.append", "running", 2],
      ["draft.append", "queued", 3],
    ]);

    const del = await call(a.p, "DELETE", `drafts/${id}`);
    expect(del.status).toBe(204);
    expect((await jobs(a.mailbox)).map((j) => [j.kind, j.state])).toEqual([
      ["draft.append", "running"],
      ["draft.remove", "queued"], // replaced the queued append
    ]);
    expect((await call(a.p, "GET", `drafts/${id}`)).status).toBe(404);
    expect((await call(a.p, "DELETE", `drafts/${id}`)).status).toBe(404);
    expect((await call(a.p, "PUT", `drafts/${id}`, { ...input(a.mailbox), version: 4 })).status).toBe(404);
  });

  it("moving a draft to another of the user's mailboxes removes the old copy", async () => {
    const a = await user();
    const other = await createTestMailbox(t.t.db, { address: `${randomUUID().slice(0, 8)}@drafts2.example` });
    await t.t.db.updateTable("mailboxes").set({ user_id: a.p.userId }).where("id", "=", other).execute();
    const d = await call(a.p, "POST", "drafts", input(a.mailbox));
    await t.t.db.updateTable("mail_jobs").set({ state: "done" }).where("mailbox_id", "=", a.mailbox).execute();
    await call(a.p, "PUT", `drafts/${d.body.id}`, { ...input(other), version: 1 });
    expect((await jobs(a.mailbox)).map((j) => [j.kind, j.state, j.payload])).toEqual([
      ["draft.append", "done", { draftId: d.body.id, version: 1 }],
      ["draft.remove", "queued", { draftId: d.body.id, mailboxId: a.mailbox }], // names its mailbox: the draft now lives elsewhere
    ]);
    expect((await jobs(other)).map((j) => j.kind)).toEqual(["draft.append"]);
  });

  it("only the caller's drafts, mailboxes, messages and uploads", async () => {
    const a = await user();
    const b = await user();
    const d = await call(a.p, "POST", "drafts", input(a.mailbox));
    const id = d.body.id as string;
    expect((await call(b.p, "GET", `drafts/${id}`)).status).toBe(404);
    expect((await call(b.p, "PUT", `drafts/${id}`, { ...input(b.mailbox), version: 1 })).status).toBe(404);
    expect((await call(b.p, "DELETE", `drafts/${id}`)).status).toBe(404);
    expect((await call(a.p, "GET", `drafts/${id}`)).body.version).toBe(1); // untouched
    const field = async (body: Json) => ((await call(b.p, "POST", "drafts", body)).body.error as { details: Json[] }).details;
    expect(await field(input(a.mailbox))).toEqual([{ field: "mailboxId", issue: "unknown" }]);
    const msg = await t.t.db.insertInto("messages").values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: a.mailbox, identity_key: `m:${randomUUID()}`, received_at: new Date(), size: 1 }).returning("id").executeTakeFirstOrThrow();
    expect(await field(input(b.mailbox, { replyToMessageId: msg.id }))).toEqual([{ field: "replyToMessageId", issue: "unknown" }]);
    expect(await field(input(b.mailbox, { forwardOfMessageId: msg.id }))).toEqual([{ field: "forwardOfMessageId", issue: "unknown" }]);
    const up = await upload(a.p);
    expect(await field(input(b.mailbox, { attachmentIds: [up.body.id] }))).toEqual([{ field: "attachmentIds", issue: "unknown" }]);
    // All attachments of one draft together ≤ 25 MB (rows that only claim their size).
    const big = await t.t.db.insertInto("uploads").values([1, 2].map(() => ({ tenant_id: DEFAULT_TENANT_ID, user_id: b.p.userId, filename: "big", mime: "application/octet-stream", size: 13 * 1024 * 1024, content: Buffer.alloc(1) }))).returning("id").execute();
    expect(await field(input(b.mailbox, { attachmentIds: big.map((x) => x.id) }))).toEqual([{ field: "attachmentIds", issue: "too_large" }]);
    expect((await call(a.p, "POST", "drafts", input(a.mailbox, { replyToMessageId: msg.id }))).status).toBe(201);
    expect((await call(null, "POST", "drafts", input(a.mailbox))).status).toBe(401);
    expect(await jobs(b.mailbox)).toEqual([]);
  });

  it("validation: addresses, sizes, unknown fields, header injection in the subject", async () => {
    const a = await user();
    for (const bad of [
      input(a.mailbox, { to: [{ address: "not an address" }] }),
      input(a.mailbox, { to: [{ address: '"a\r\nBcc: x"@b.example' }] }), // review round 1: IsEmail alone accepts it
      input(a.mailbox, { cc: [{ address: '"a,b<c>"@x.example' }] }),
      input(a.mailbox, { bcc: [{ address: "a@localhost" }] }),
      input(a.mailbox, { to: [{ name: "x\r\nBcc: evil@x.example", address: "a@b.example" }] }),
      input(a.mailbox, { to: Array.from({ length: 101 }, (_, i) => ({ address: `r${i}@x.example` })) }),
      input(a.mailbox, { subject: "x".repeat(999) }),
      input(a.mailbox, { attachmentIds: ["nope"] }),
      { ...input(a.mailbox), extra: 1 },
      { ...input(a.mailbox), mailboxId: undefined },
    ]) {
      const r = await call(a.p, "POST", "drafts", bad);
      expect(r.status, JSON.stringify(bad).slice(0, 80)).toBe(400);
    }
    const crlf = await call(a.p, "POST", "drafts", input(a.mailbox, { subject: "a\r\nBcc: evil@x.example\u0000\u2028x", to: [{ name: "N\u0000\u2028\u0085M", address: "ä@ö.example" }] }));
    expect([crlf.status, crlf.body.subject, crlf.body.to]).toEqual([201, "a Bcc: evil@x.example x", [{ name: "N M", address: "ä@ö.example" }]]);
    // Tag count and stored length (escaping grows the output) are checked; both are 400, never a 500.
    const deep = await call(a.p, "POST", "drafts", input(a.mailbox, { html: "<b>".repeat(30_001) }));
    expect([deep.status, (deep.body.error as { details: Json[] }).details]).toEqual([400, [{ field: "html", issue: "too_complex" }]]);
    const amp = await call(a.p, "POST", "drafts", input(a.mailbox, { html: "&".repeat(400_001) }));
    expect([amp.status, (amp.body.error as { details: Json[] }).details]).toEqual([400, [{ field: "html", issue: "max_length" }]]);
    // 2 million characters of HTML fit (5 MB JSON limit); more is refused.
    const big = await call(a.p, "POST", "drafts", input(a.mailbox, { html: `<p>${"x".repeat(1_999_000)}</p>` }));
    expect(big.status).toBe(201);
    expect((await call(a.p, "POST", "drafts", input(a.mailbox, { html: "x".repeat(2_000_001) }))).status).toBe(400);
    // Other routes keep the 100 KB limit, also the public sign-in.
    // The parser runs before routing: an unknown path answers 404 with a small body, 400 (413 mapped) with a large one.
    expect((await call(null, "POST", "no-such-route", { x: "x".repeat(50_000) })).status).toBe(404);
    const large = await call(null, "POST", "no-such-route", { x: "x".repeat(200_000) });
    expect([large.status, large.body.error]).toEqual([400, expect.objectContaining({ code: "validation_failed", message: "Malformed request" })]);
    const signIn = await call(null, "POST", "auth/sign-in", { email: "a@b.example", password: "x".repeat(200_000) });
    expect([signIn.status, (signIn.body.error as Json).details]).toEqual([400, undefined]); // refused by size, not by the DTO
    expect((await call(null, "POST", "drafts", input(a.mailbox, { html: "x".repeat(500_000) }))).status).toBe(401);
  });

  it("at most 500 live drafts per user", async () => {
    const a = await user();
    const row = { tenant_id: DEFAULT_TENANT_ID, user_id: a.p.userId, mailbox_id: a.mailbox };
    await t.t.db.insertInto("drafts").values(Array.from({ length: 499 }, () => row)).execute();
    expect((await call(a.p, "POST", "drafts", input(a.mailbox))).status).toBe(201);
    const over = await call(a.p, "POST", "drafts", input(a.mailbox));
    expect([over.status, (over.body.error as { details: Json[] }).details]).toEqual([400, [{ field: "drafts", issue: "quota" }]]);
  });
});

describe("draft changes (TASK-038)", () => {
  const changesOf = (userId: string) =>
    t.t.db.selectFrom("changes").selectAll().where("user_id", "=", userId).where("entity", "=", "draft").orderBy("seq").execute();

  it("create, update and delete each record one change for the owner, with ids only; another user gets none", async () => {
    const a = await user();
    const b = await user();
    const created = await call(a.p, "POST", "drafts", input(a.mailbox, { subject: "Secret subject", text: "Secret body" }));
    const id = created.body.id as string;
    const updated = await call(a.p, "PUT", `drafts/${id}`, { ...input(a.mailbox, { subject: "Secret two" }), version: 1 });
    expect(updated.status).toBe(200);
    expect((await call(a.p, "DELETE", `drafts/${id}`)).status).toBe(204);

    const rows = await changesOf(a.p.userId);
    expect(rows.map((r) => [r.entity_id, r.op])).toEqual([[id, "upsert"], [id, "upsert"], [id, "delete"]]);
    // The record has ids and an op: no subject, text or address anywhere in it.
    expect(JSON.stringify(rows)).not.toMatch(/Secret|ana@rcpt/);
    expect(await changesOf(b.p.userId)).toEqual([]);

    // GET /sync serves them to the owner only.
    const feed = await call(a.p, "GET", "sync");
    expect((feed.body.changes as Json[]).filter((c) => c.entity === "draft")).toHaveLength(3);
    const other = await call(b.p, "GET", "sync");
    expect((other.body.changes as Json[]).filter((c) => c.entity === "draft")).toEqual([]);
  });

  it("a failed save records nothing", async () => {
    const a = await user();
    const created = await call(a.p, "POST", "drafts", input(a.mailbox));
    const stale = await call(a.p, "PUT", `drafts/${created.body.id as string}`, { ...input(a.mailbox), version: 7 });
    expect(stale.status).toBe(409);
    expect(await changesOf(a.p.userId)).toHaveLength(1);
  });
});

describe("POST /api/v1/uploads", () => {
  it("stores one file; cleans the name; too large → validation_failed (too_large); missing → 400; the quota holds", async () => {
    const a = await user();
    const ok = await upload(a.p, "../../etc/poročilo.pdf", Buffer.from("%PDF-1.4"), "application/pdf");
    expect(ok).toEqual({ status: 201, body: { id: expect.any(String), filename: "poročilo.pdf", mime: "application/pdf", size: 8 } });
    const stored = await t.t.db.selectFrom("uploads").select(["content", "user_id"]).where("id", "=", ok.body.id as string).executeTakeFirstOrThrow();
    expect([stored.content?.toString(), stored.user_id]).toEqual(["%PDF-1.4", a.p.userId]);

    const tooBig = await upload(a.p, "big.bin", Buffer.alloc(MAX_UPLOAD_BYTES + 1));
    expect([tooBig.status, tooBig.body.error]).toEqual([400, expect.objectContaining({ code: "validation_failed", details: [{ field: "file", issue: "too_large" }] })]);
    const declared = await upload(a.p, "huge.bin", Buffer.alloc(MAX_UPLOAD_BYTES + 128 * 1024));
    expect([declared.status, declared.body.error]).toEqual([400, expect.objectContaining({ details: [{ field: "file", issue: "too_large" }] })]);
    const none = await fetch(`${t.url}/api/v1/uploads`, { method: "POST", headers: asPrincipal(a.p), body: new FormData() });
    expect(none.status).toBe(400);
    const two = new FormData();
    two.append("file", new Blob(["a"]), "a.txt");
    two.append("file", new Blob(["b"]), "b.txt");
    expect((await fetch(`${t.url}/api/v1/uploads`, { method: "POST", headers: asPrincipal(a.p), body: two })).status).toBe(400);
    expect((await upload(null)).status).toBe(401);

    // Quota filled with rows that only claim their size (250 MB = 10 × 25 MB); the next 5 bytes do not fit.
    const fill = { tenant_id: DEFAULT_TENANT_ID, user_id: a.p.userId, filename: "fill", mime: "application/octet-stream", size: MAX_UPLOAD_BYTES, content: Buffer.alloc(1) };
    await t.t.db.insertInto("uploads").values(Array.from({ length: 10 }, () => fill)).execute();
    const over = await upload(a.p);
    expect([over.status, (over.body.error as { details: Json[] }).details]).toEqual([400, [{ field: "file", issue: "quota" }]]);
  });
});
