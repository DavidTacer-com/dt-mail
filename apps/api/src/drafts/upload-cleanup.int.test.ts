import { randomUUID } from "node:crypto";
import { DEFAULT_TENANT_ID, purgeOrphanUploads, sql } from "@dt-mail/db";
import { createTestMailbox } from "@dt-mail/db/test-util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Principal } from "../auth/principal.js";
import { createIntApp, type IntApp } from "../int.test-util.js";
import { asPrincipal } from "../test-app.test-util.js";
import { MAX_UPLOADS_TOTAL_BYTES } from "./uploads.controller.js";

// TASK-044 (ADR-066), the api side of the orphan upload cleanup: a real PUT /drafts racing the cleanup never leaves a
// draft listing a deleted upload, and the cleanup gives quota back to POST /uploads. Synthetic content only.

let t: IntApp;
beforeAll(async () => {
  t = await createIntApp();
});
afterAll(async () => {
  await t.close();
});

type Json = Record<string, unknown>;
async function call(p: Principal, method: string, path: string, body?: unknown) {
  const res = await fetch(`${t.url}/api/v1/${path}`, { method, headers: { ...asPrincipal(p), "content-type": "application/json" }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as Json };
}
async function upload(p: Principal, bytes = Buffer.from("hello")) {
  const form = new FormData();
  form.append("file", new Blob([bytes], { type: "text/plain" }), "note.txt");
  const res = await fetch(`${t.url}/api/v1/uploads`, { method: "POST", headers: asPrincipal(p), body: form });
  return { status: res.status, body: (await res.json()) as Json };
}
async function user(): Promise<{ p: Principal; mailbox: string }> {
  const mailbox = await createTestMailbox(t.t.db, { address: `${randomUUID().slice(0, 8)}@cleanup.example` });
  const { user_id } = await t.t.db.selectFrom("mailboxes").select("user_id").where("id", "=", mailbox).executeTakeFirstOrThrow();
  return { p: { tenantId: DEFAULT_TENANT_ID, userId: user_id }, mailbox };
}
const input = (mailboxId: string, attachmentIds: string[]) => ({ mailboxId, to: [], cc: [], bcc: [], subject: "S", html: "<p>x</p>", text: "x", attachmentIds });
const age = (id: string) => sql`update uploads set created_at = now() - interval '25 hours' where id = ${id}`.execute(t.t.db);

describe("orphan upload cleanup and draft saves", () => {
  it("a PUT that reaches an upload the cleanup holds waits, finds it gone and answers `unknown`; the draft keeps no dangling id", async () => {
    const a = await user();
    const up = await upload(a.p);
    expect(up.status).toBe(201);
    const id = up.body.id as string;
    await age(id);
    const created = await call(a.p, "POST", "drafts", input(a.mailbox, []));
    expect(created.status).toBe(201);
    const draftId = created.body.id as string;

    let put: Promise<{ status: number; body: Json }> | undefined;
    const r = await purgeOrphanUploads(t.t.db, {
      afterLock: async (ids) => {
        if (!ids.includes(id)) return;
        put = call(a.p, "PUT", `drafts/${draftId}`, { ...input(a.mailbox, [id]), version: 1 });
        // Proceed only once the save waits on the row lock (checkRefs: FOR KEY SHARE).
        for (let i = 0; ; i++) {
          const w = await sql<{ n: string }>`select count(*) as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`.execute(t.t.db);
          if (Number(w.rows[0]!.n) > 0) break;
          if (i > 300) throw new Error("the PUT never waited on the upload row");
          await new Promise((res) => setTimeout(res, 10));
        }
      },
    });
    expect(r.removed.find((x) => x.userId === a.p.userId)).toMatchObject({ uploads: 1, bytes: 5 });
    const res = await put!;
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ error: { code: "validation_failed", details: [{ field: "attachmentIds", issue: "unknown" }] } });
    const row = await t.t.db.selectFrom("drafts").select(["attachment_ids", "version"]).where("id", "=", draftId).executeTakeFirstOrThrow();
    expect(row).toEqual({ attachment_ids: [], version: 1 });
  });

  it("an old upload saved into a draft stays; discarding the draft leaves it for the grace period, then it goes", async () => {
    const a = await user();
    const up = await upload(a.p);
    const id = up.body.id as string;
    await age(id);
    const created = await call(a.p, "POST", "drafts", input(a.mailbox, [id]));
    expect(created.status).toBe(201);
    await purgeOrphanUploads(t.t.db);
    expect((await call(a.p, "GET", `drafts/${created.body.id as string}`)).body).toMatchObject({ attachmentIds: [id], attachments: [{ id, size: 5 }] });

    expect((await call(a.p, "DELETE", `drafts/${created.body.id as string}`)).status).toBe(204);
    await purgeOrphanUploads(t.t.db);
    expect(await t.t.db.selectFrom("uploads").select("id").where("id", "=", id).executeTakeFirst()).toEqual({ id });
    await sql`update drafts set deleted_at = now() - interval '25 hours' where id = ${created.body.id as string}`.execute(t.t.db);
    await purgeOrphanUploads(t.t.db);
    expect(await t.t.db.selectFrom("uploads").select("id").where("id", "=", id).executeTakeFirst()).toBeUndefined();
  });

  it("the cleanup gives the quota back: a user at 250 MB can upload again once the orphans are gone", async () => {
    const a = await user();
    // A forward copy that never got its bytes (pending: may carry the original's size) fills the whole quota.
    const big = await t.t.db
      .insertInto("uploads")
      .values({ tenant_id: DEFAULT_TENANT_ID, user_id: a.p.userId, filename: "big.bin", mime: "application/octet-stream", size: MAX_UPLOADS_TOTAL_BYTES, content: null, state: "pending" })
      .returning("id")
      .executeTakeFirstOrThrow();
    const refused = await upload(a.p);
    expect(refused.status).toBe(400);
    expect(refused.body).toMatchObject({ error: { details: [{ field: "file", issue: "quota" }] } });
    await age(big.id);
    const r = await purgeOrphanUploads(t.t.db);
    expect(r.removed.find((x) => x.userId === a.p.userId)).toMatchObject({ uploads: 1, bytes: MAX_UPLOADS_TOTAL_BYTES });
    expect((await upload(a.p)).status).toBe(201);
  });
});
