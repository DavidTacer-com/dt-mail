import { randomUUID } from "node:crypto";
import { DEFAULT_TENANT_ID } from "@dt-mail/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Principal } from "../auth/principal.js";
import { createIntApp, type IntApp } from "../int.test-util.js";
import { asPrincipal } from "../test-app.test-util.js";
import { MAX_DISMISSALS } from "./announcements.dto.js";

// TASK-052: GET /announcements/dismissed, PUT /announcements/:id/dismissal. Per user, idempotent, others unaffected.

let t: IntApp;
beforeAll(async () => {
  t = await createIntApp();
});
afterAll(async () => {
  await t.close();
});

type Json = { ids?: string[]; error?: { code: string; details?: { field: string; issue: string }[] } };
async function call(p: Principal | null, method: string, path: string, headers: Record<string, string> = {}) {
  const res = await fetch(`${t.url}/api/v1/${path}`, { method, headers: { ...(p ? asPrincipal(p) : {}), ...headers } });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as Json | null, cache: res.headers.get("cache-control") };
}
const rows = (p: Principal) => t.t.db.selectFrom("announcement_dismissals").select(["announcement_id", "dismissed_at"]).where("user_id", "=", p.userId).orderBy("announcement_id").execute();

describe("announcement dismissals", () => {
  it("starts empty; a PUT stores it for this user only and GET lists it", async () => {
    const a = await t.newUser();
    const b = await t.newUser();
    expect((await call(a, "GET", "announcements/dismissed")).body).toEqual({ ids: [] });
    const put = await call(a, "PUT", "announcements/holiday-2026/dismissal");
    expect([put.status, put.cache]).toEqual([204, "no-store"]);
    const got = await call(a, "GET", "announcements/dismissed");
    expect([got.status, got.body, got.cache]).toEqual([200, { ids: ["holiday-2026"] }, "no-store"]);
    // User B is unaffected, and so are B's rows.
    expect((await call(b, "GET", "announcements/dismissed")).body).toEqual({ ids: [] });
    expect(await rows(b)).toEqual([]);
  });

  it("is idempotent: closing twice keeps one row and the first time", async () => {
    const a = await t.newUser();
    await call(a, "PUT", "announcements/spring-news/dismissal");
    const first = await rows(a);
    expect(first).toHaveLength(1);
    expect((await call(a, "PUT", "announcements/spring-news/dismissal")).status).toBe(204);
    expect(await rows(a)).toEqual(first);
    expect((await call(a, "GET", "announcements/dismissed")).body).toEqual({ ids: ["spring-news"] });
  });

  it("B closing the same announcement does not touch A's row, and each sees only their own", async () => {
    const a = await t.newUser();
    const b = await t.newUser();
    await call(a, "PUT", "announcements/x1/dismissal");
    const before = await rows(a);
    await call(b, "PUT", "announcements/x1/dismissal");
    await call(b, "PUT", "announcements/x2/dismissal");
    expect(await rows(a)).toEqual(before);
    expect((await call(a, "GET", "announcements/dismissed")).body).toEqual({ ids: ["x1"] });
    expect((await call(b, "GET", "announcements/dismissed")).body?.ids?.slice().sort()).toEqual(["x1", "x2"]);
  });

  it("an invalid id is 400 and stores nothing; exact id boundary 64 characters", async () => {
    const a = await t.newUser();
    for (const id of ["Holiday", "-lead", "a_b", "a.b", "a".repeat(65), "%20"]) expect((await call(a, "PUT", `announcements/${id}/dismissal`)).status, id).toBe(400);
    expect(await rows(a)).toEqual([]);
    expect((await call(a, "PUT", `announcements/${"a".repeat(64)}/dismissal`)).status).toBe(204);
    expect(await rows(a)).toHaveLength(1);
  });

  it("401 without a principal, 403 for a cross-site write, and nothing is stored", async () => {
    const a = await t.newUser();
    expect((await call(null, "GET", "announcements/dismissed")).status).toBe(401);
    expect((await call(null, "PUT", "announcements/x/dismissal")).status).toBe(401);
    const cross = await call(a, "PUT", "announcements/x/dismissal", { "sec-fetch-site": "cross-site" });
    expect([cross.status, cross.body?.error?.code]).toEqual([403, "forbidden"]);
    expect(await rows(a)).toEqual([]);
  });

  it("a user with no rows sees an empty list and the other user's rows stay", async () => {
    const a = await t.newUser();
    await call(a, "PUT", "announcements/x/dismissal");
    const ghost: Principal = { tenantId: DEFAULT_TENANT_ID, userId: randomUUID() };
    expect((await call(ghost, "GET", "announcements/dismissed")).body).toEqual({ ids: [] });
    expect(await rows(a)).toHaveLength(1);
  });

  it("the table keeps at most MAX_DISMISSALS rows per user: the next one is 400 too_many and not stored", async () => {
    const a = await t.newUser();
    await t.t.db.insertInto("announcement_dismissals").values(Array.from({ length: MAX_DISMISSALS }, (_, i) => ({ tenant_id: a.tenantId, user_id: a.userId, announcement_id: `n${i}` }))).execute();
    const over = await call(a, "PUT", "announcements/one-more/dismissal");
    expect([over.status, over.body?.error?.details]).toEqual([400, [{ field: "id", issue: "too_many" }]]);
    expect(await rows(a)).toHaveLength(MAX_DISMISSALS);
    // Closing one it already holds is still fine.
    expect((await call(a, "PUT", "announcements/n0/dismissal")).status).toBe(204);
  });

  it("rows go with the user", async () => {
    const a = await t.newUser();
    await call(a, "PUT", "announcements/x/dismissal");
    await t.t.db.deleteFrom("users").where("id", "=", a.userId).execute();
    expect(await rows(a)).toEqual([]);
  });
});
