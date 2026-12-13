import { migrateToLatest } from "@dt-mail/db";
import { createTestDatabase, createTestMailbox, type TestDatabase } from "@dt-mail/db/test-util";
import { connectImap } from "@dt-mail/test-mail";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { syncFolders } from "../folders/sync.js";
import { StaticMailboxDirectory, type MailboxAccount } from "../mailbox/account.js";
import { freshUser, testAccount } from "../sync.test-util.js";
import { syncEnvelopes } from "./sync.js";
import { backfillUnsubscribe, UNSUBSCRIBE_BACKFILL_DAYS } from "./unsubscribe-backfill.js";

// TASK-061 (ADR-080): the envelope sync stores List-Unsubscribe / List-Unsubscribe-Post; rows stored before that are
// backfilled for recent mail and settled for old mail. Synthetic mail only (DEVELOPMENT-RULES §17).

let t: TestDatabase;
beforeAll(async () => {
  t = await createTestDatabase();
  await migrateToLatest(t.db);
});
afterAll(async () => {
  await t.drop();
});

const CRLF = "\r\n";
const mail = (id: string, extra: string[]) =>
  [`From: News <news@list.dt-mail.test>`, "To: reader@dt-mail.test", `Subject: ${id}`, `Message-ID: <${id}@unsub.dt-mail.test>`, ...extra, "Content-Type: text/plain", "", "Hello."].join(CRLF) + CRLF;

const MAIL: [string, string[]][] = [
  ["one-click", ["List-Unsubscribe: <mailto:leave@list.dt-mail.test?subject=stop>,", " <https://list.dt-mail.test/u/1>", "List-Unsubscribe-Post: List-Unsubscribe=One-Click"]],
  ["mailto-only", ["List-Unsubscribe: <mailto:leave@list.dt-mail.test>"]],
  ["http-only", ["List-Unsubscribe: <http://list.dt-mail.test/u/2>"]],
  ["none", []],
];

function deps(account: MailboxAccount, logs: Record<string, unknown>[] = []) {
  return { db: t.db, directory: new StaticMailboxDirectory([account]), log: (e: Record<string, unknown>) => logs.push(e) };
}

async function setup(prefix: string, appendedAt: Date) {
  const user = freshUser(prefix);
  const c = await connectImap(user);
  try {
    for (const [id, extra] of MAIL) await c.append("INBOX", mail(id, extra), [], appendedAt);
  } finally {
    await c.logout();
  }
  const account = testAccount(user);
  await createTestMailbox(t.db, { id: account.mailboxId, tenantId: account.tenantId });
  await syncFolders(deps(account), account.mailboxId);
  await syncEnvelopes(deps(account), account.mailboxId);
  return account;
}

const rows = async (mailboxId: string) =>
  Object.fromEntries(
    (
      await t.db
        .selectFrom("messages")
        .select(["subject", "unsubscribe_url", "unsubscribe_mailto", "unsubscribe_one_click", "unsubscribe_checked"])
        .where("mailbox_id", "=", mailboxId)
        .execute()
    ).map((r) => [r.subject, { url: r.unsubscribe_url, mailto: r.unsubscribe_mailto, oneClick: r.unsubscribe_one_click, checked: r.unsubscribe_checked }]),
  );

const EXPECTED = {
  "one-click": { url: "https://list.dt-mail.test/u/1", mailto: "mailto:leave@list.dt-mail.test?subject=stop", oneClick: true, checked: true },
  "mailto-only": { url: null, mailto: "mailto:leave@list.dt-mail.test", oneClick: false, checked: true },
  "http-only": { url: null, mailto: null, oneClick: false, checked: true },
  none: { url: null, mailto: null, oneClick: false, checked: true },
};

describe("List-Unsubscribe in the envelope sync and its backfill (TASK-061)", () => {
  it("the sync stores the headers of new mail", async () => {
    const account = await setup("unsub-sync", new Date(Date.now() - 3_600_000));
    expect(await rows(account.mailboxId)).toEqual(EXPECTED);
  });

  it("rows stored before migration 0050 are read again for recent mail, newest first in bounded batches", async () => {
    const account = await setup("unsub-backfill", new Date(Date.now() - 3_600_000));
    // As if stored by the sync before this task: nothing read.
    await t.db
      .updateTable("messages")
      .set({ unsubscribe_url: null, unsubscribe_mailto: null, unsubscribe_one_click: false, unsubscribe_checked: false })
      .where("mailbox_id", "=", account.mailboxId)
      .execute();
    const first = await backfillUnsubscribe(deps(account), account.mailboxId, { limit: 3 });
    expect(first).toMatchObject({ settled: 0, read: 3, remaining: 1 });
    const second = await backfillUnsubscribe(deps(account), account.mailboxId, { limit: 3 });
    expect(second).toMatchObject({ settled: 0, read: 1, remaining: 0 });
    expect(await rows(account.mailboxId)).toEqual(EXPECTED);
    // Done: nothing to read, no IMAP connection.
    const connectless = { ...deps(account), connect: () => Promise.reject(new Error("must not connect")) };
    expect(await backfillUnsubscribe(connectless, account.mailboxId)).toEqual({ settled: 0, read: 0, found: 0, remaining: 0 });
  });

  it("old mail beyond the window is settled without IMAP and gets no button", async () => {
    const account = await setup("unsub-old", new Date(Date.now() - (UNSUBSCRIBE_BACKFILL_DAYS + 5) * 86_400_000));
    await t.db
      .updateTable("messages")
      .set({ unsubscribe_url: null, unsubscribe_mailto: null, unsubscribe_one_click: false, unsubscribe_checked: false })
      .where("mailbox_id", "=", account.mailboxId)
      .execute();
    const connectless = { ...deps(account), connect: () => Promise.reject(new Error("must not connect")) };
    expect(await backfillUnsubscribe(connectless, account.mailboxId)).toEqual({ settled: 4, read: 0, found: 0, remaining: 0 });
    const after = await rows(account.mailboxId);
    expect(Object.values(after)).toEqual(Array.from({ length: 4 }, () => ({ url: null, mailto: null, oneClick: false, checked: true })));
  });
});
