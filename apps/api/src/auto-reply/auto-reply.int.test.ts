import { DEFAULT_TENANT_ID } from "@dt-mail/db";
import { createTestMailbox } from "@dt-mail/db/test-util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Principal } from "../auth/principal.js";
import { createIntApp, type IntApp } from "../int.test-util.js";
import { asPrincipal } from "../test-app.test-util.js";

// Automatic replies (TASK-083, ADR-091): read, save, validation, a new period, and only the caller's own mailboxes.

let t: IntApp;
beforeAll(async () => {
  t = await createIntApp();
});
afterAll(async () => {
  await t?.close();
});

type Json = Record<string, unknown> & { error?: { code: string; details?: { field: string; issue: string }[] } };
async function call(as: Principal | null, method: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: Json }> {
  const res = await fetch(`${t.url}/api/v1/auto-reply`, {
    method,
    headers: { ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...(as ? asPrincipal(as) : {}), ...headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : {}) as Json };
}

async function user(): Promise<{ p: Principal; a: string; b: string }> {
  const a = await createTestMailbox(t.t.db);
  const { user_id } = await t.t.db.selectFrom("mailboxes").select("user_id").where("id", "=", a).executeTakeFirstOrThrow();
  const b = await createTestMailbox(t.t.db, { userId: user_id });
  return { p: { tenantId: DEFAULT_TENANT_ID, userId: user_id }, a, b };
}

const base = (mailboxes: { mailboxId: string; subject: string | null; body: string | null }[]) => ({ enabled: true, startsAt: null, endsAt: null, subject: "Odsoten", body: "Na dopustu do 6. 1.", mailboxes });
const issue = (r: { body: Json }) => r.body.error?.details?.[0];

describe("/auto-reply", () => {
  it("is off and empty at first; saves the setting with a mailbox's own text and reads it back", async () => {
    const u = await user();
    expect((await call(u.p, "GET")).body).toEqual({ enabled: false, startsAt: null, endsAt: null, subject: "", body: "", mailboxes: [], active: false });
    const input = { ...base([{ mailboxId: u.a, subject: null, body: null }, { mailboxId: u.b, subject: "Out of office", body: "Back on 6 January." }]), endsAt: new Date(Date.now() + 86_400_000).toISOString() };
    const saved = await call(u.p, "PUT", input);
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ ...input, active: true });
    expect((await call(u.p, "GET")).body).toEqual(saved.body);
    const audit = await t.t.db.selectFrom("audit_log").select("action").where("user_id", "=", u.p.userId).where("action", "=", "autoreply.updated").execute();
    expect(audit).toHaveLength(1);
  });

  it("starts a new period when switched on or the text changes, not on a plain save", async () => {
    const u = await user();
    const period = async () => (await t.t.db.selectFrom("auto_reply_settings").select("period_started_at").where("user_id", "=", u.p.userId).executeTakeFirstOrThrow()).period_started_at.getTime();
    await call(u.p, "PUT", { ...base([{ mailboxId: u.a, subject: null, body: null }]), enabled: false });
    const off = await period();
    await new Promise((r) => setTimeout(r, 20));
    await call(u.p, "PUT", base([{ mailboxId: u.a, subject: null, body: null }]));
    const on = await period();
    expect(on).toBeGreaterThan(off);
    await new Promise((r) => setTimeout(r, 20));
    await call(u.p, "PUT", { ...base([{ mailboxId: u.a, subject: null, body: null }]), startsAt: new Date(Date.now() - 1000).toISOString() });
    expect(await period()).toBe(on);
    await call(u.p, "PUT", { ...base([{ mailboxId: u.a, subject: null, body: null }]), body: "Spremenjeno besedilo" });
    expect(await period()).toBeGreaterThan(on);
  });

  it("refuses what cannot work, with the field and issue", async () => {
    const u = await user();
    const other = await user();
    const cases: [unknown, string, string][] = [
      [base([]), "mailboxes", "required"],
      [base([{ mailboxId: other.a, subject: null, body: null }]), "mailboxes", "unknown_mailbox"],
      [base([{ mailboxId: u.a, subject: null, body: null }, { mailboxId: u.a, subject: null, body: null }]), "mailboxes", "duplicate"],
      [{ ...base([{ mailboxId: u.a, subject: null, body: null }]), body: "  " }, "body", "required"],
      [{ ...base([{ mailboxId: u.a, subject: null, body: null }]), subject: "a\nb" }, "subject", "single_line"],
      [base([{ mailboxId: u.a, subject: "x", body: null }]), "mailboxes.body", "paired"],
      [base([{ mailboxId: u.a, subject: "x", body: " " }]), "mailboxes.body", "required"],
      [{ ...base([{ mailboxId: u.a, subject: null, body: null }]), startsAt: "2027-01-05T00:00:00Z", endsAt: "2027-01-04T00:00:00Z" }, "endsAt", "before_start"],
      [{ ...base([{ mailboxId: u.a, subject: null, body: null }]), endsAt: "2020-01-01T00:00:00Z" }, "endsAt", "past"],
    ];
    for (const [input, field, want] of cases) {
      const r = await call(u.p, "PUT", input);
      expect(r.status, `${field} ${want}`).toBe(400);
      expect(issue(r), `${field} ${want}`).toEqual({ field, issue: want });
    }
    // Every mailbox has its own text: the shared one may stay empty.
    expect((await call(u.p, "PUT", { ...base([{ mailboxId: u.a, subject: "", body: "Lastno" }]), body: "" })).status).toBe(200);
    // Off without mailboxes is fine.
    expect((await call(u.p, "PUT", { ...base([]), enabled: false })).status).toBe(200);
    // Too long, wrong types: validation_failed by the DTO.
    expect((await call(u.p, "PUT", { ...base([]), body: "x".repeat(10_001) })).status).toBe(400);
    expect((await call(u.p, "PUT", { ...base([]), enabled: "yes" })).status).toBe(400);
  });

  it("is the caller's own: 401 without a session, 403 cross-site, another user's setting untouched", async () => {
    const u = await user();
    const other = await user();
    await call(other.p, "PUT", base([{ mailboxId: other.a, subject: null, body: null }]));
    expect((await call(null, "GET")).status).toBe(401);
    expect((await call(u.p, "PUT", base([{ mailboxId: u.a, subject: null, body: null }]), { Origin: "https://evil.example" })).status).toBe(403);
    await call(u.p, "PUT", { ...base([{ mailboxId: u.a, subject: null, body: null }]), enabled: false });
    const theirs = await call(other.p, "GET");
    expect(theirs.body).toMatchObject({ enabled: true, mailboxes: [{ mailboxId: other.a, subject: null, body: null }] });
  });

  it("a removed mailbox stops answering (its row goes with it)", async () => {
    const u = await user();
    await call(u.p, "PUT", base([{ mailboxId: u.a, subject: null, body: null }, { mailboxId: u.b, subject: null, body: null }]));
    await t.t.db.deleteFrom("mailboxes").where("id", "=", u.b).execute();
    expect((await call(u.p, "GET")).body.mailboxes).toEqual([{ mailboxId: u.a, subject: null, body: null }]);
  });
});
