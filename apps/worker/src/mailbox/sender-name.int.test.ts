import { migrateToLatest } from "@dt-mail/db";
import { createTestDatabase, createTestMailbox, type TestDatabase } from "@dt-mail/db/test-util";
import { connectImap } from "@dt-mail/test-mail";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { syncEnvelopes } from "../envelopes/sync.js";
import { syncFolders } from "../folders/sync.js";
import { StaticMailboxDirectory, type MailboxAccount } from "./account.js";
import { freshUser, testAccount } from "../sync.test-util.js";
import { seedSenderName, usableName } from "./sender-name.js";

// TASK-037 (ADR-050): the one-time sender-name seed from Sent, against Dovecot. Synthetic mail only.

let t: TestDatabase;
beforeAll(async () => {
  t = await createTestDatabase();
  await migrateToLatest(t.db);
});
afterAll(async () => {
  await t.drop();
});

const CRLF = "\r\n";
const msg = (id: string, from: string, date: string) =>
  [`From: ${from}`, "To: someone@dt-mail.test", `Subject: ${id}`, `Date: ${date}`, `Message-ID: <${id}-${Math.random()}@seed.dt-mail.test>`, "Content-Type: text/plain; charset=utf-8", "", "Hello."].join(CRLF) + CRLF;

const deps = (account: MailboxAccount) => ({ db: t.db, directory: new StaticMailboxDirectory([account]), log: () => {} });

async function setup(prefix: string, sent: (address: string) => string[], options: { name?: string; seeded?: boolean } = {}) {
  const user = freshUser(prefix);
  const c = await connectImap(user);
  try {
    for (const raw of sent(user)) await c.append("Sent", raw, ["\\Seen"]);
  } finally {
    await c.logout();
  }
  const account = testAccount(user);
  await createTestMailbox(t.db, { id: account.mailboxId, tenantId: account.tenantId, address: user });
  if (options.name !== undefined || options.seeded) {
    await t.db.updateTable("mailboxes").set({ display_name: options.name ?? null, ...(options.seeded ? { display_name_seeded_at: new Date() } : {}) }).where("id", "=", account.mailboxId).execute();
  }
  return account;
}

async function sync(account: MailboxAccount) {
  await syncFolders(deps(account), account.mailboxId);
  await syncEnvelopes(deps(account), account.mailboxId);
}

const row = (id: string) => t.db.selectFrom("mailboxes").select(["display_name", "display_name_seeded_at"]).where("id", "=", id).executeTakeFirstOrThrow();

describe("seedSenderName", () => {
  it("waits for discovery, then takes the From name of the newest own message in Sent, once", async () => {
    const account = await setup("seed", (me) => [
      msg("old", `"Old Name" <${me}>`, "Mon, 02 Nov 2026 10:00:00 +0000"),
      msg("newest", `"Tacer Šimić" <${me.toUpperCase()}>`, "Thu, 26 Nov 2026 10:00:00 +0000"),
      // Newer, but sent as someone else (an alias or a delegated mailbox): never the mailbox's name.
      msg("foreign", `"Somebody Else" <other@dt-mail.test>`, "Fri, 27 Nov 2026 10:00:00 +0000"),
    ]);
    expect(await seedSenderName(t.db, account.mailboxId)).toBe("waiting");
    await sync(account);
    expect(await seedSenderName(t.db, account.mailboxId)).toBe("seeded");
    const seeded = await row(account.mailboxId);
    expect(seeded.display_name).toBe("Tacer Šimić");
    expect(seeded.display_name_seeded_at).toBeInstanceOf(Date);
    const changes = await t.db.selectFrom("changes").select(["entity", "entity_id"]).where("entity", "=", "mailbox").where("entity_id", "=", account.mailboxId).execute();
    expect(changes).toHaveLength(1);

    // The user clears it: the seed never fills it again.
    await t.db.updateTable("mailboxes").set({ display_name: null }).where("id", "=", account.mailboxId).execute();
    expect(await seedSenderName(t.db, account.mailboxId)).toBe("done");
    expect((await row(account.mailboxId)).display_name).toBeNull();
  });

  it("never overwrites a name the user set, nor one the user cleared before the seed", async () => {
    const own = (me: string) => [msg("a", `"From Sent" <${me}>`, "Thu, 26 Nov 2026 10:00:00 +0000")];
    const named = await setup("named", own, { name: "PetPrep", seeded: true });
    await sync(named);
    expect(await seedSenderName(t.db, named.mailboxId)).toBe("done");
    expect((await row(named.mailboxId)).display_name).toBe("PetPrep");

    const cleared = await setup("cleared", own, { seeded: true });
    await sync(cleared);
    expect(await seedSenderName(t.db, cleared.mailboxId)).toBe("done");
    expect((await row(cleared.mailboxId)).display_name).toBeNull();
  });

  it("an empty Sent, or only nameless or foreign messages: seeded without a name", async () => {
    const empty = await setup("empty", () => []);
    await sync(empty);
    expect(await seedSenderName(t.db, empty.mailboxId)).toBe("none");
    expect(await row(empty.mailboxId)).toMatchObject({ display_name: null, display_name_seeded_at: expect.any(Date) });

    const bare = await setup("bare", (me) => [msg("a", me, "Thu, 26 Nov 2026 10:00:00 +0000"), msg("b", `"X" <other@dt-mail.test>`, "Fri, 27 Nov 2026 10:00:00 +0000")]);
    await sync(bare);
    expect(await seedSenderName(t.db, bare.mailboxId)).toBe("none");
    expect((await row(bare.mailboxId)).display_name).toBeNull();
  });
});

describe("usableName", () => {
  it("trims and refuses empty, too long or multi-line names", () => {
    expect(usableName("  David Tacer ")).toBe("David Tacer");
    expect(usableName("")).toBeNull();
    expect(usableName("   ")).toBeNull();
    expect(usableName(null)).toBeNull();
    expect(usableName("a".repeat(200))).toBe("a".repeat(200));
    expect(usableName("a".repeat(201))).toBeNull();
    expect(usableName("A\r\nBcc: x@y.test")).toBeNull();
    expect(usableName("A\tB")).toBeNull();
    expect(usableName("A\u2028B")).toBeNull();
  });
});
