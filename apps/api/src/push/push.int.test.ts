import { createECDH, randomBytes } from "node:crypto";
import { createTestMailbox } from "@dt-mail/db/test-util";
import { b64url, generateVapidPem, parseVapidKey, type VapidKey } from "@dt-mail/push";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Principal } from "../auth/principal.js";
import { createIntApp, type IntApp } from "../int.test-util.js";
import { asPrincipal } from "../test-app.test-util.js";
import { deviceLabel } from "./device-label.js";
import { MAX_TARGETS } from "./push.service.js";
import { VAPID } from "./vapid.provider.js";

// TASK-022-2: /push/* over the real schema. Synthetic addresses under example.test; endpoints look like the real
// services' but are never called here.

let t: IntApp;
let alice: Principal;
let bob: Principal;
const MB = { a1: "", a2: "", b: "" };
let key: VapidKey | null;
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1";

type Body = Record<string, unknown> & { error?: { code: string; details?: { field: string; issue: string }[] } };

async function call(as: Principal, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`${t.url}/api/v1${path}`, {
    method,
    headers: { ...asPrincipal(as), ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return { status: res.status, retryAfter: res.headers.get("retry-after"), cache: res.headers.get("cache-control"), body: (text ? JSON.parse(text) : {}) as Body };
}

function subscription(host = "https://web.push.apple.com") {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return { endpoint: `${host}/QG${randomBytes(12).toString("hex")}`, keys: { p256dh: b64url(ecdh.getPublicKey()), auth: b64url(randomBytes(16)) } };
}

beforeAll(async () => {
  key = parseVapidKey(generateVapidPem(), "mailto:ops@example.test");
  t = await createIntApp([], { overrides: [[VAPID, { get: () => key }]] });
  MB.a1 = await createTestMailbox(t.t.db, { address: "ana@example.test" });
  const owner = await t.t.db.selectFrom("mailboxes").select("user_id").where("id", "=", MB.a1).executeTakeFirstOrThrow();
  alice = { tenantId: (await t.t.db.selectFrom("mailboxes").select("tenant_id").where("id", "=", MB.a1).executeTakeFirstOrThrow()).tenant_id, userId: owner.user_id };
  MB.a2 = await createTestMailbox(t.t.db, { address: "ana.work@example.test", userId: alice.userId });
  MB.b = await createTestMailbox(t.t.db, { address: "bor@example.test" });
  bob = { tenantId: alice.tenantId, userId: (await t.t.db.selectFrom("mailboxes").select("user_id").where("id", "=", MB.b).executeTakeFirstOrThrow()).user_id };
});
afterAll(async () => t?.close());

describe("push settings", () => {
  it("serves the public key, hide content off and every own mailbox on by default; nothing of another user", async () => {
    const r = await call(alice, "GET", "/push/settings");
    expect(r.status).toBe(200);
    expect(r.cache).toBe("no-store");
    expect(r.body).toEqual({
      publicKey: key!.publicKey,
      hideContent: false,
      mailboxes: [
        { mailboxId: MB.a1, address: "ana@example.test", enabled: true },
        { mailboxId: MB.a2, address: "ana.work@example.test", enabled: true },
      ],
    });
  });

  it("changes hide content and a mailbox switch; another user's mailbox is not found and nothing changes", async () => {
    const r = await call(alice, "PATCH", "/push/settings", { hideContent: true, mailboxes: [{ mailboxId: MB.a2, enabled: false }] });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ hideContent: true, mailboxes: [{ mailboxId: MB.a1, enabled: true }, { mailboxId: MB.a2, enabled: false }] });
    const denied = await call(bob, "PATCH", "/push/settings", { hideContent: true, mailboxes: [{ mailboxId: MB.a1, enabled: false }] });
    expect(denied.status).toBe(404);
    // All or nothing: Bob's hide content did not change either, and Alice's mailbox is still on.
    expect((await call(bob, "GET", "/push/settings")).body.hideContent).toBe(false);
    expect((await t.t.db.selectFrom("mailboxes").select("push_new_mail").where("id", "=", MB.a1).executeTakeFirstOrThrow()).push_new_mail).toBe(true);
    const bad = await call(alice, "PATCH", "/push/settings", { hideContent: "yes" });
    expect(bad.status).toBe(400);
    await call(alice, "PATCH", "/push/settings", { hideContent: false, mailboxes: [{ mailboxId: MB.a2, enabled: true }] });
  });

  it("says when push is not set up (no key): null key, 503 on subscribe and test", async () => {
    const saved = key;
    key = null;
    try {
      expect((await call(alice, "GET", "/push/settings")).body.publicKey).toBeNull();
      expect((await call(alice, "POST", "/push/targets", subscription())).status).toBe(503);
      expect((await call(alice, "POST", "/push/test")).status).toBe(503);
    } finally {
      key = saved;
    }
  });
});

describe("push targets", () => {
  it("subscribes, lists without the endpoint, refreshes the same endpoint in place", async () => {
    const s = subscription();
    const r = await call(alice, "POST", "/push/targets", s, { "User-Agent": IPHONE });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ kind: "webpush", label: "Safari · iPhone", lastSuccessAt: null, failing: false, stale: false });
    const again = await call(alice, "POST", "/push/targets", { ...s, keys: subscription().keys }, { "User-Agent": IPHONE });
    expect(again.body.id).toBe(r.body.id);
    const list = await call(alice, "GET", "/push/targets");
    expect(list.body.items).toHaveLength(1);
    expect(JSON.stringify(list.body)).not.toContain(s.endpoint);
    await call(alice, "DELETE", `/push/targets/${String(r.body.id)}`);
  });

  it("accepts only the browsers' push services and valid keys", async () => {
    for (const endpoint of ["http://web.push.apple.com/x1", "https://127.0.0.1/x", "https://internal.example.test/push", "https://fcm.googleapis.com.example.test/x"]) {
      const r = await call(alice, "POST", "/push/targets", { ...subscription(), endpoint });
      expect(r.status, endpoint).toBe(400);
      expect(r.body.error?.details).toEqual([{ field: "endpoint", issue: "not_allowed" }]);
    }
    const badKey = await call(alice, "POST", "/push/targets", { ...subscription(), keys: { p256dh: b64url(randomBytes(65)), auth: b64url(randomBytes(16)) } });
    expect(badKey.body.error?.details).toEqual([{ field: "keys", issue: "invalid" }]);
    expect((await call(alice, "POST", "/push/targets", { endpoint: "https://web.push.apple.com/x" })).status).toBe(400);
    expect((await call(alice, "GET", "/push/targets")).body.items).toEqual([]);
  });

  it("user B never sees, removes or tests with A's devices", async () => {
    const a = await call(alice, "POST", "/push/targets", subscription());
    expect((await call(bob, "GET", "/push/targets")).body.items).toEqual([]);
    expect((await call(bob, "DELETE", `/push/targets/${String(a.body.id)}`)).status).toBe(404);
    expect((await call(alice, "GET", "/push/targets")).body.items).toHaveLength(1);
    // Bob has no device: his test is refused, and nothing is queued for Alice.
    const test = await call(bob, "POST", "/push/test");
    expect(test.status).toBe(409);
    expect(await t.t.db.selectFrom("push_events").select("user_id").where("kind", "=", "test").execute()).toEqual([]);
    expect((await call(alice, "DELETE", `/push/targets/${String(a.body.id)}`)).status).toBe(204);
    expect((await call(alice, "DELETE", `/push/targets/${String(a.body.id)}`)).status).toBe(404);
  });

  it("a browser signing in as another user moves its endpoint to them; the old owner no longer has it", async () => {
    const s = subscription("https://fcm.googleapis.com/fcm/send");
    const a = await call(alice, "POST", "/push/targets", s);
    const b = await call(bob, "POST", "/push/targets", s);
    expect(b.status).toBe(201);
    expect(b.body.id).not.toBe(a.body.id);
    expect((await call(alice, "GET", "/push/targets")).body.items).toEqual([]);
    expect((await call(bob, "GET", "/push/targets")).body.items).toHaveLength(1);
    await call(bob, "DELETE", `/push/targets/${String(b.body.id)}`);
  });

  it("marks a device made with an older server key as stale", async () => {
    const r = await call(alice, "POST", "/push/targets", subscription());
    await t.t.db.updateTable("push_targets").set({ vapid_key: "B-old-key" }).where("id", "=", String(r.body.id)).execute();
    expect((await call(alice, "GET", "/push/targets")).body.items).toMatchObject([{ id: r.body.id, stale: true }]);
    await call(alice, "DELETE", `/push/targets/${String(r.body.id)}`);
  });

  it("keeps at most 20 devices (the least recently used goes) and limits new devices per hour (429 + Retry-After)", async () => {
    await t.t.db.deleteFrom("push_requests").where("user_id", "=", bob.userId).execute();
    const ids: string[] = [];
    for (let i = 0; i < MAX_TARGETS + 1; i++) ids.push(String((await call(bob, "POST", "/push/targets", subscription())).body.id));
    const list = (await call(bob, "GET", "/push/targets")).body.items as { id: string }[];
    expect(list).toHaveLength(MAX_TARGETS);
    expect(list.map((x) => x.id)).not.toContain(ids[0]);
    expect(list.map((x) => x.id)).toContain(ids[MAX_TARGETS]);
    for (let i = 0; i < 9; i++) expect((await call(bob, "POST", "/push/targets", subscription())).status).toBe(201);
    const limited = await call(bob, "POST", "/push/targets", subscription());
    expect(limited.status).toBe(429);
    expect(Number(limited.retryAfter)).toBeGreaterThan(3000);
    // Refused calls are not counted: still 30 in the window.
    expect(await t.t.db.selectFrom("push_requests").select("at").where("user_id", "=", bob.userId).execute()).toHaveLength(30);
    await t.t.db.deleteFrom("push_targets").where("user_id", "=", bob.userId).execute();
  });

  it("refuses a cross-site request", async () => {
    const r = await call(alice, "POST", "/push/targets", subscription(), { Origin: "https://evil.example.test" });
    expect(r.status).toBe(403);
    expect((await call(alice, "DELETE", "/push/targets/00000000-0000-4000-8000-000000000000", undefined, { "Sec-Fetch-Site": "cross-site" })).status).toBe(403);
  });
});

describe("test notification", () => {
  it("queues one per call for the caller only, 5 per 10 minutes", async () => {
    const s = await call(alice, "POST", "/push/targets", subscription());
    for (let i = 0; i < 5; i++) expect((await call(alice, "POST", "/push/test")).status).toBe(202);
    const sixth = await call(alice, "POST", "/push/test");
    expect(sixth.status).toBe(429);
    expect(Number(sixth.retryAfter)).toBeGreaterThan(500);
    const rows = await t.t.db.selectFrom("push_events").select(["user_id", "kind", "message_id"]).execute();
    expect(rows).toHaveLength(5);
    expect(rows.every((r) => r.user_id === alice.userId && r.kind === "test" && r.message_id === null)).toBe(true);
    await call(alice, "DELETE", `/push/targets/${String(s.body.id)}`);
  });
});

describe("device label", () => {
  it("is short and never the user agent", () => {
    expect(deviceLabel(IPHONE)).toBe("Safari · iPhone");
    expect(deviceLabel("Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36")).toBe("Chrome · Android");
    expect(deviceLabel("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36 Edg/142.0.0.0")).toBe("Edge · Windows");
    expect(deviceLabel("Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:145.0) Gecko/20100101 Firefox/145.0")).toBe("Firefox · macOS");
    expect(deviceLabel(undefined)).toBe("");
    expect(deviceLabel("curl/8")).toBe("");
  });
});
