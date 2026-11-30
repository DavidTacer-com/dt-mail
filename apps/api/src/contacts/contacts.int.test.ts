import { DEFAULT_TENANT_ID, recordContactEvents, type ContactEvent } from "@dt-mail/db";
import { createTestMailbox } from "@dt-mail/db/test-util";
import { contactKey } from "@dt-mail/core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Principal } from "../auth/principal.js";
import { createIntApp, type IntApp } from "../int.test-util.js";
import { asPrincipal } from "../test-app.test-util.js";

process.env.DT_VAULT_KEYS_FILE = new URL("../../../../infra/local/vault/vault-keys", import.meta.url).pathname;

// TASK-039: GET /contacts/suggest over the real schema. Synthetic contacts only (DEVELOPMENT-RULES §17): made-up names
// and addresses under example.test. Rows are written as the worker writes them (recordContactEvents).

let t: IntApp;
let alice: Principal;
let bob: Principal;
const MB = { main: "", second: "", bob: "" };
const day = 86_400_000;
const now = Date.now();

type Body = Record<string, unknown> & { error?: { code: string; details?: { field: string; issue: string }[] } };

async function get(as: Principal, path: string): Promise<{ status: number; cache: string | null; body: Body }> {
  const res = await fetch(`${t.url}/api/v1${path}`, { headers: asPrincipal(as) });
  return { status: res.status, cache: res.headers.get("cache-control"), body: (await res.json()) as Body };
}

/** Addresses suggested for `q`. */
async function suggest(as: Principal, q: string, extra = ""): Promise<string[]> {
  const res = await get(as, `/contacts/suggest?q=${encodeURIComponent(q)}${extra}`);
  expect(res.status, JSON.stringify(res.body.error)).toBe(200);
  return (res.body.items as { address: string }[]).map((i) => i.address);
}

interface Seen {
  address: string;
  name?: string;
  /** Sends (times) and the days ago of the latest. */
  sent?: [number, number];
  received?: [number, number];
}

async function seed(mailboxId: string, owner: Principal, contacts: Seen[]): Promise<void> {
  const events: ContactEvent[] = [];
  for (const c of contacts) {
    const name = c.name ?? "";
    for (const [kind, spec] of [["sent", c.sent], ["received", c.received]] as const) {
      if (!spec) continue;
      for (let i = 0; i < spec[0]; i++) events.push({ address: c.address, name, nameKey: name ? contactKey(name) : "", kind, at: new Date(now - (spec[1] + i * 0.01) * day) });
    }
  }
  await recordContactEvents(t.t.db, { tenantId: owner.tenantId, userId: owner.userId, mailboxId }, events);
}

beforeAll(async () => {
  t = await createIntApp();
  MB.main = await createTestMailbox(t.t.db, { address: "alice@example.test" });
  const owner = await t.t.db.selectFrom("mailboxes").select("user_id").where("id", "=", MB.main).executeTakeFirstOrThrow();
  alice = { tenantId: DEFAULT_TENANT_ID, userId: owner.user_id };
  MB.second = await createTestMailbox(t.t.db, { address: "alice.work@example.test", userId: alice.userId });
  MB.bob = await createTestMailbox(t.t.db, { address: "bob@example.test" });
  const bobOwner = await t.t.db.selectFrom("mailboxes").select("user_id").where("id", "=", MB.bob).executeTakeFirstOrThrow();
  bob = { tenantId: DEFAULT_TENANT_ID, userId: bobOwner.user_id };

  await seed(MB.main, alice, [
    { address: "zan.kovac@example.test", name: "Žan Kovač", sent: [3, 2] },
    { address: "ana.novak@example.test", name: "Ana Novak", sent: [10, 1], received: [4, 1] },
    { address: "anja@example.test", name: "Anja Zupan", received: [30, 0] },
    { address: "borut@example.test", name: "Borut Ana", sent: [1, 40] },
    { address: "marko@elsewhere.example.test", name: "", received: [2, 5] },
    { address: "noreply@example.test", name: "Service", received: [50, 0] },
    { address: "no-reply@sent.example.test", name: "Service Sent To", sent: [1, 3] },
    { address: "newsletter@example.test", name: "News Weekly", received: [20, 0] },
    { address: "alice@example.test", name: "Alice Self", sent: [5, 1], received: [5, 1] },
    { address: "50%_odd@example.test", name: "Odd One", sent: [1, 9] },
  ]);
  await seed(MB.second, alice, [
    { address: "ana.novak@example.test", name: "Ana Novak-Kos", sent: [2, 0] },
    { address: "dora@work.example.test", name: "Dora Horvat", received: [3, 2] },
  ]);
  await seed(MB.bob, bob, [
    { address: "zan.secret@example.test", name: "Žan Secret", sent: [9, 0] },
    { address: "ana.novak@example.test", name: "Bob's Ana", sent: [9, 0] },
    { address: "bobonly@example.test", name: "Bob Only", sent: [1, 1] },
  ]);
});
afterAll(async () => {
  await t.close();
});

describe("GET /contacts/suggest", () => {
  it("needs a signed-in user and valid parameters", async () => {
    const anon = await fetch(`${t.url}/api/v1/contacts/suggest?q=a`);
    expect(anon.status).toBe(401);
    for (const bad of ["", "?q=", "?q=a&limit=0", "?q=a&limit=21", "?q=a&limit=x", `?q=${"a".repeat(201)}`]) {
      const res = await get(alice, `/contacts/suggest${bad}`);
      expect(res.status, bad).toBe(400);
      expect(res.body.error?.code).toBe("validation_failed");
    }
  });

  it("answers { items: [{ address, name }] } with no-store", async () => {
    const res = await get(alice, "/contacts/suggest?q=zan");
    expect(res.status).toBe(200);
    expect(res.cache).toBe("no-store");
    expect(res.body).toEqual({ items: [{ address: "zan.kovac@example.test", name: "Žan Kovač" }] });
  });

  it("never shows another user's contacts, whatever the query or the address", async () => {
    for (const q of ["zan", "ana", "bob", "secret", "z", "b", "zan.secret"]) {
      const mine = await suggest(alice, q);
      expect(mine, q).not.toContain("zan.secret@example.test");
      expect(mine, q).not.toContain("bobonly@example.test");
    }
    expect(await suggest(bob, "zan")).toEqual(["zan.secret@example.test"]);
    expect(await suggest(bob, "ana")).toEqual(["ana.novak@example.test"]);
    expect((await get(bob, "/contacts/suggest?q=ana")).body.items).toEqual([{ address: "ana.novak@example.test", name: "Bob's Ana" }]);
    expect(await suggest(alice, "bobonly")).toEqual([]);
  });

  it("isolates tenants too: a user of another tenant sees nothing of alice", async () => {
    const tenant = (await t.t.db.insertInto("tenants").values({ slug: "other-contacts", name: "Other" } as never).returning("id").executeTakeFirstOrThrow()).id;
    const carol = await t.newUser(tenant);
    expect(await suggest(carol, "ana")).toEqual([]);
  });

  it("matches the start of the address and the start of any word of the name, ignoring case and accents", async () => {
    expect(await suggest(alice, "zan")).toEqual(["zan.kovac@example.test"]);
    expect(await suggest(alice, "ŽAN")).toEqual(["zan.kovac@example.test"]);
    expect(await suggest(alice, "kova")).toEqual(["zan.kovac@example.test"]); // second word of the name
    expect(await suggest(alice, "kovač")).toEqual(["zan.kovac@example.test"]);
    expect(await suggest(alice, "zan.kov")).toEqual(["zan.kovac@example.test"]); // the address
    expect(await suggest(alice, "ZAN.KOVAC@EXAMPLE")).toEqual(["zan.kovac@example.test"]);
    expect(await suggest(alice, "marko@else")).toEqual(["marko@elsewhere.example.test"]); // no name at all
    expect(await suggest(alice, "ovac")).toEqual([]); // inside a word: no
    expect(await suggest(alice, "example.test")).toEqual([]); // inside the address (the domain): no
    expect(await suggest(alice, "ana n")).toEqual(["ana.novak@example.test"]); // two words of one name
    expect(await suggest(alice, "novak ana")).toEqual([]); // order matters
  });

  it("treats LIKE characters as text", async () => {
    expect(await suggest(alice, "%")).toEqual(["50%_odd@example.test"].filter((a) => a.startsWith("%")));
    expect(await suggest(alice, "_")).toEqual([]);
    expect(await suggest(alice, "50%_")).toEqual(["50%_odd@example.test"]);
    expect(await suggest(alice, "5_%")).toEqual([]);
    expect(await suggest(alice, "\\")).toEqual([]);
  });

  it("merges a person's rows over all the user's mailboxes", async () => {
    const res = await get(alice, "/contacts/suggest?q=ana.n");
    expect(res.body.items).toEqual([{ address: "ana.novak@example.test", name: "Ana Novak-Kos" }]); // the name seen last
    expect(await suggest(alice, "dora")).toEqual(["dora@work.example.test"]); // only in the second mailbox
  });

  it("ranks people sent to first, by count and recency, then people who only wrote", async () => {
    const all = await suggest(alice, "a");
    // sent: ana.novak (12 sends, recent) > borut? no: "borut" matches "Ana" in its name (sent once, 40 days) ; Anja only wrote
    expect(all.indexOf("ana.novak@example.test")).toBe(0);
    expect(all.indexOf("borut@example.test")).toBeLessThan(all.indexOf("anja@example.test"));
    const sentTier = new Set(["ana.novak@example.test", "borut@example.test", "zan.kovac@example.test"]);
    const firstReceivedOnly = all.findIndex((a) => !sentTier.has(a) && a !== "no-reply@sent.example.test" && a !== "50%_odd@example.test");
    for (const a of sentTier) if (all.includes(a)) expect(all.indexOf(a)).toBeLessThan(firstReceivedOnly);
  });

  it("leaves out the user's own addresses, no-reply and bulk senders, unless the user sent to them", async () => {
    expect(await suggest(alice, "alice")).toEqual([]); // her own mailbox addresses
    expect(await suggest(alice, "noreply")).toEqual([]);
    expect(await suggest(alice, "news")).toEqual([]);
    expect(await suggest(alice, "service")).toEqual(["no-reply@sent.example.test"]); // sent to once: kept
    expect(await suggest(alice, "no-reply")).toEqual(["no-reply@sent.example.test"]);
  });

  it("limit: default 8, at most 20, fewer when fewer match", async () => {
    const many = Array.from({ length: 25 }, (_, i) => ({ address: `lim${String(i).padStart(2, "0")}@many.example.test`, name: `Limit ${i}`, sent: [1, i] as [number, number] }));
    await seed(MB.main, alice, many);
    expect(await suggest(alice, "lim")).toHaveLength(8);
    expect(await suggest(alice, "lim", "&limit=3")).toHaveLength(3);
    expect(await suggest(alice, "lim", "&limit=20")).toHaveLength(20);
    expect(await suggest(alice, "limit 1", "&limit=20")).toHaveLength(11); // "Limit 1", "Limit 10" … "Limit 19"
    // The newest send ranks first.
    expect((await suggest(alice, "lim"))[0]).toBe("lim00@many.example.test");
  });

  it("a mailbox being removed no longer suggests its contacts", async () => {
    expect(await suggest(alice, "dora")).toEqual(["dora@work.example.test"]);
    await t.t.db.updateTable("mailboxes").set({ status: "removing" }).where("id", "=", MB.second).execute();
    expect(await suggest(alice, "dora")).toEqual([]);
    expect((await get(alice, "/contacts/suggest?q=ana.n")).body.items).toEqual([{ address: "ana.novak@example.test", name: "Ana Novak" }]);
    await t.t.db.updateTable("mailboxes").set({ status: "active" }).where("id", "=", MB.second).execute();
  });

  it("answers an empty list for a query of only punctuation or white space, and for a user without contacts", async () => {
    expect(await suggest(alice, "   ")).toEqual([]);
    const fresh = await t.newUser();
    expect(await suggest(fresh, "a")).toEqual([]);
  });

  it("never writes the query or the result to the log", async () => {
    const lines: string[] = [];
    const spies = [vi.spyOn(process.stdout, "write"), vi.spyOn(process.stderr, "write"), vi.spyOn(console, "log"), vi.spyOn(console, "error"), vi.spyOn(console, "warn")];
    for (const s of spies) s.mockImplementation(((chunk: unknown) => (lines.push(String(chunk)), true)) as never);
    try {
      const probe = "zzqueryprobe";
      await suggest(alice, probe);
      await suggest(alice, "zan.kovac");
      await get(alice, `/contacts/suggest?q=${probe}&limit=999`); // an error path
    } finally {
      for (const s of spies) s.mockRestore();
    }
    const out = lines.join("\n");
    expect(out).not.toContain("zzqueryprobe");
    expect(out).not.toContain("kovac");
  });
});
