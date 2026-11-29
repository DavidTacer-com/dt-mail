import { createHash, randomUUID } from "node:crypto";
import { recordChange, sql } from "@dt-mail/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PRINCIPAL_SOURCE, type Principal, type PrincipalSource } from "../auth/principal.js";
import { createIntApp, type IntApp } from "../int.test-util.js";
import { REALTIME_DEFAULTS, REALTIME_OPTIONS, RealtimeHub } from "./realtime.hub.js";

// TASK-017: GET /api/v1/sync/events against the real app and database, notices from recordChange (Postgres NOTIFY).

/** `X-Test-Principal: <tenant>/<user>[/<session>]`: with a session id the stream re-checks that session. */
const principalSource: PrincipalSource = (req) => {
  const v = req.headers["x-test-principal"];
  if (typeof v !== "string") return Promise.resolve(null);
  const [tenantId, userId, sessionId] = v.split("/");
  return Promise.resolve(tenantId && userId ? { tenantId, userId, ...(sessionId ? { sessionId } : {}) } : null);
};
const as = (p: Principal) => ({ "X-Test-Principal": [p.tenantId, p.userId, p.sessionId].filter(Boolean).join("/") });

const MAX = 3;
let t: IntApp;
let alice: Principal;
let bob: Principal;
let otherTenantUser: Principal;

beforeAll(async () => {
  t = await createIntApp([], {
    realAuth: true,
    overrides: [
      [PRINCIPAL_SOURCE, principalSource],
      [REALTIME_OPTIONS, { maxPerUser: MAX, heartbeatMs: 200, recheckMs: 200 }],
    ],
  });
  alice = await t.newUser();
  bob = await t.newUser();
  const { id: tenant } = await t.t.db.insertInto("tenants").values({ name: "Other", slug: "other" }).returning("id").executeTakeFirstOrThrow();
  otherTenantUser = await t.newUser(tenant);
});
afterAll(async () => {
  await t.close();
});

interface Event {
  event: string;
  data: string;
}

/** An open stream: parsed events (comments as event `:`), a waiter, and close. */
async function open(p: Principal, headers: Record<string, string> = {}) {
  const ctrl = new AbortController();
  const res = await fetch(`${t.url}/api/v1/sync/events`, { headers: { ...as(p), ...headers }, signal: ctrl.signal });
  const events: Event[] = [];
  let ended = false;
  if (res.ok) {
    void (async () => {
      const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
      let buf = "";
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += value;
          let i;
          while ((i = buf.indexOf("\n\n")) >= 0) {
            const block = buf.slice(0, i);
            buf = buf.slice(i + 2);
            const e: Event = { event: "message", data: "" };
            for (const line of block.split("\n")) {
              if (line.startsWith(":")) e.event = ":";
              else if (line.startsWith("event: ")) e.event = line.slice(7);
              else if (line.startsWith("data: ")) e.data = line.slice(6);
              else if (line.startsWith("retry: ")) e.event = "retry";
            }
            events.push(e);
          }
        }
      } catch {
        // aborted
      }
      ended = true;
    })();
  }
  const until = async (pred: () => boolean, ms = 3_000) => {
    const end = Date.now() + ms;
    while (!pred() && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
    return pred();
  };
  return {
    res,
    events,
    named: (name: string) => events.filter((e) => e.event === name),
    until,
    get ended() {
      return ended;
    },
    close: () => ctrl.abort(),
  };
}

const sync = async (p: Principal, cursor: string) =>
  (await (await fetch(`${t.url}/api/v1/sync?cursor=${cursor}`, { headers: as(p) })).json()) as { changes: { entityId: string }[]; cursor: string };
const change = (p: Principal) => recordChange(t.t.db, { tenantId: p.tenantId, userId: p.userId, entity: "thread", entityId: randomUUID(), op: "upsert" });

describe("GET /api/v1/sync/events", () => {
  it("opens with retry and a ready cursor; a change reaches only its own user's streams", async () => {
    const a1 = await open(alice);
    const a2 = await open(alice);
    const b = await open(bob);
    const other = await open(otherTenantUser);
    // A forged principal: alice's user id under another tenant.
    const forged = await open({ tenantId: otherTenantUser.tenantId, userId: alice.userId });
    try {
      expect(a1.res.status).toBe(200);
      expect(a1.res.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
      expect(a1.res.headers.get("cache-control")).toBe("no-store, no-transform");
      for (const s of [a1, a2, b, other, forged]) expect(await s.until(() => s.named("ready").length === 1)).toBe(true);
      expect(a1.events[0]!.event).toBe("retry");

      const seq = await change(alice);
      for (const s of [a1, a2]) expect(await s.until(() => s.named("changes").length === 1)).toBe(true);
      expect(JSON.parse(a1.named("changes")[0]!.data)).toEqual({ seq });
      // Bob's own change arrives after alice's: anything for alice would have reached him first.
      const bobSeq = await change(bob);
      expect(await b.until(() => b.named("changes").length === 1)).toBe(true);
      expect(b.named("changes").map((e) => JSON.parse(e.data))).toEqual([{ seq: bobSeq }]);
      await change(otherTenantUser);
      expect(await other.until(() => other.named("changes").length === 1)).toBe(true);
      expect(forged.named("changes")).toEqual([]);
      expect(a1.named("changes")).toHaveLength(1);
    } finally {
      for (const s of [a1, a2, b, other, forged]) s.close();
    }
  });

  it("replay from the ready cursor returns exactly the changes made after it", async () => {
    await change(alice);
    const s = await open(alice);
    try {
      await s.until(() => s.named("ready").length === 1);
      const { cursor } = JSON.parse(s.named("ready")[0]!.data) as { cursor: string };
      expect((await sync(alice, cursor)).changes).toEqual([]);
      const ids = [randomUUID(), randomUUID(), randomUUID()];
      for (const entityId of ids) await recordChange(t.t.db, { ...alice, entity: "message", entityId, op: "upsert" });
      await s.until(() => s.named("changes").length === 3);
      const replay = await sync(alice, cursor);
      expect(replay.changes.map((c) => c.entityId)).toEqual(ids);
      expect((await sync(alice, replay.cursor)).changes).toEqual([]);
    } finally {
      s.close();
    }
  });

  it("sends a heartbeat comment", async () => {
    const s = await open(alice);
    try {
      expect(await s.until(() => s.named(":").length >= 2)).toBe(true);
    } finally {
      s.close();
    }
  });

  it("answers 401 without a principal and 403 for a cross-site Origin or Sec-Fetch-Site; same-origin passes", async () => {
    expect((await fetch(`${t.url}/api/v1/sync/events`)).status).toBe(401);
    const host = new URL(t.url).host;
    for (const headers of [{ Origin: "https://evil.example" }, { Origin: "null" }, { Origin: "not a url" }, { "Sec-Fetch-Site": "cross-site" }]) {
      const s = await open(alice, headers);
      expect(s.res.status, JSON.stringify(headers)).toBe(403);
      expect(((await s.res.json()) as { error: { code: string } }).error.code).toBe("forbidden");
    }
    expect(t.app.get(RealtimeHub).count(alice)).toBe(0);
    for (const headers of [{ Origin: `http://${host}` }, { "Sec-Fetch-Site": "same-origin" }, {}]) {
      const s = await open(alice, headers);
      expect(s.res.status, JSON.stringify(headers)).toBe(200);
      s.close();
    }
  });

  it(`caps open streams per user at ${MAX} (429 one above, a slot frees on close); other users are not affected`, async () => {
    const hub = t.app.get(RealtimeHub);
    await waitFor(() => hub.count(alice) === 0);
    const streams = [];
    for (let i = 0; i < MAX; i++) streams.push(await open(alice));
    expect(streams.map((s) => s.res.status)).toEqual(Array(MAX).fill(200));
    const over = await open(alice);
    expect(over.res.status).toBe(429);
    expect(((await over.res.json()) as { error: { code: string } }).error.code).toBe("rate_limited");
    const b = await open(bob);
    expect(b.res.status).toBe(200);
    streams[0]!.close();
    await waitFor(() => hub.count(alice) === MAX - 1);
    const again = await open(alice);
    expect(again.res.status).toBe(200);
    for (const s of [...streams, again, b]) s.close();
    await waitFor(() => hub.count(alice) === 0 && hub.count(bob) === 0);
    expect(hub.count(alice)).toBe(0);
  });

  it("ends the stream when its session is revoked, and keeps it while the session is valid", async () => {
    const { id: sessionId } = await t.t.db
      .insertInto("sessions")
      .values({ tenant_id: alice.tenantId, user_id: alice.userId, token_hash: createHash("sha256").update(randomUUID()).digest(), user_agent: null, last_seen_at: new Date(), expires_at: new Date(Date.now() + 3_600_000), device_id: null, replaced_by: null })
      .returning("id")
      .executeTakeFirstOrThrow();
    const s = await open({ ...alice, sessionId });
    expect(s.res.status).toBe(200);
    await new Promise((r) => setTimeout(r, 700)); // several re-checks
    expect(s.ended).toBe(false);
    await t.t.db.updateTable("sessions").set({ revoked_at: new Date() }).where("id", "=", sessionId).execute();
    expect(await s.until(() => s.ended)).toBe(true);
  });

  it("after the change listener reconnects, open streams get a resync and later notices still arrive", async () => {
    const s = await open(alice);
    try {
      await s.until(() => s.named("ready").length === 1);
      const before = s.named("resync").length;
      await sql`select pg_terminate_backend(pid) from pg_stat_activity
        where datname = current_database() and query ilike 'listen%' and pid <> pg_backend_pid()`.execute(t.t.db);
      expect(await s.until(() => s.named("resync").length === before + 1, 5_000)).toBe(true);
      const seq = await change(alice);
      expect(await s.until(() => s.named("changes").some((e) => e.data === JSON.stringify({ seq })))).toBe(true);
    } finally {
      s.close();
    }
  });

  it("the default cap is 8 streams per user", () => {
    expect(REALTIME_DEFAULTS).toEqual({ maxPerUser: 8, heartbeatMs: 25_000, recheckMs: 60_000 });
  });
});

async function waitFor(pred: () => boolean): Promise<void> {
  for (let i = 0; i < 300 && !pred(); i++) await new Promise((r) => setTimeout(r, 10));
}
