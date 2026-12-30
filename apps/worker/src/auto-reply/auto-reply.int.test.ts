import { DEFAULT_TENANT_ID, migrateToLatest, sql } from "@dt-mail/db";
import { createTestDatabase, createTestMailbox, type TestDatabase } from "@dt-mail/db/test-util";
import { connectImap, mailEnv } from "@dt-mail/test-mail";
import { simpleParser } from "mailparser";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { syncMailboxIncremental } from "../envelopes/incremental.js";
import { syncEnvelopes } from "../envelopes/sync.js";
import { syncFolders } from "../folders/sync.js";
import { nodemailerSubmit, SmtpRejectedError, SmtpTemporaryError, type SmtpSubmission, type SmtpSubmit } from "../jobs/send.js";
import { runNextJob, type RunnerDeps } from "../jobs/runner.js";
import { StaticMailboxDirectory, type MailboxAccount } from "../mailbox/account.js";
import { freshUser, testAccount } from "../sync.test-util.js";

// Automatic replies against Dovecot (TASK-083, ADR-091): new Inbox mail of an answering mailbox is queued in the sync's
// transaction and answered by the `autoreply.send` job once per sender; automatic, bulk and list mail, the user's own
// mail, rule-filtered spam, mail of the initial pass and mail outside the window never. One end-to-end submission goes
// through the local Dovecot submission port to Mailpit. Synthetic mail only.

let t: TestDatabase;
let localServer: string;
beforeAll(async () => {
  t = await createTestDatabase();
  await migrateToLatest(t.db);
  // Every test mailbox submits through the local Dovecot (relays to Mailpit).
  localServer = (
    await t.db
      .insertInto("mail_servers")
      .values({ tenant_id: DEFAULT_TENANT_ID, name: "local", imap_host: mailEnv.host, imap_port: mailEnv.imapPort, imap_tls: "none", smtp_host: mailEnv.host, smtp_port: mailEnv.submissionPort, smtp_tls: "none" })
      .returning("id")
      .executeTakeFirstOrThrow()
  ).id;
});
afterAll(async () => {
  await t.drop();
});

const raw = (id: string, o: { from?: string; subject?: string; headers?: string } = {}) =>
  `From: ${o.from ?? '"Ana Novak" <ana@partner.example.test>'}\r\nTo: me@example.test\r\nSubject: ${o.subject ?? `Zadeva ${id}`}\r\nMessage-ID: <${id}@example.test>\r\n${o.headers ?? ""}\r\nBody ${id}\r\n`;

interface Setup {
  user: string;
  account: MailboxAccount;
  userId: string;
  calls: SmtpSubmission[];
  deps: RunnerDeps & { db: TestDatabase["db"] };
  /** Appends to the server's Inbox and runs one incremental pass. */
  arrive: (...messages: string[]) => Promise<void>;
  drain: () => Promise<void>;
}

async function setup(prefix: string, submit?: SmtpSubmit): Promise<Setup> {
  await t.db.updateTable("mail_jobs").set({ state: "done" }).where("state", "in", ["queued", "running"]).execute();
  const user = freshUser(prefix);
  const c = await connectImap(user);
  await c.append("INBOX", raw(`${prefix}-old`));
  await c.logout();
  const account = testAccount(user);
  await createTestMailbox(t.db, { id: account.mailboxId, tenantId: account.tenantId, address: user });
  await t.db.updateTable("mailboxes").set({ mail_server_id: localServer }).where("id", "=", account.mailboxId).execute();
  const { user_id: userId } = await t.db.selectFrom("mailboxes").select("user_id").where("id", "=", account.mailboxId).executeTakeFirstOrThrow();
  const calls: SmtpSubmission[] = [];
  const deps = { db: t.db, directory: new StaticMailboxDirectory([account]), log: () => {}, submit: submit ?? (async (s: SmtpSubmission) => (calls.push(s), { rejected: 0 })) };
  await syncFolders(deps, account.mailboxId);
  await syncEnvelopes(deps, account.mailboxId);
  await syncMailboxIncremental(deps, account.mailboxId);
  const arrive = async (...messages: string[]) => {
    const s = await connectImap(user);
    for (const m of messages) await s.append("INBOX", m);
    await s.logout();
    await syncMailboxIncremental(deps, account.mailboxId);
  };
  const drain = async () => {
    for (let i = 0; i < 20 && (await runNextJob(deps)); i++);
  };
  return { user, account, userId, calls, deps, arrive, drain };
}

async function turnOn(s: Setup, o: { subject?: string; body?: string; own?: { subject: string; body: string }; startsAt?: Date | null; endsAt?: Date | null; periodStart?: Date } = {}) {
  const values = {
    enabled: true,
    subject: o.subject ?? "Odsoten",
    body: o.body ?? "Do 6. 1. sem na dopustu.\n\nLep pozdrav",
    starts_at: o.startsAt ?? null,
    ends_at: o.endsAt ?? null,
    period_started_at: o.periodStart ?? new Date(Date.now() - 60_000),
  };
  await t.db.insertInto("auto_reply_settings").values({ tenant_id: s.account.tenantId, user_id: s.userId, ...values }).onConflict((oc) => oc.columns(["tenant_id", "user_id"]).doUpdateSet(values)).execute();
  await t.db.deleteFrom("auto_reply_mailboxes").where("mailbox_id", "=", s.account.mailboxId).execute();
  await t.db.insertInto("auto_reply_mailboxes").values({ mailbox_id: s.account.mailboxId, tenant_id: s.account.tenantId, user_id: s.userId, subject: o.own?.subject ?? null, body: o.own?.body ?? null }).execute();
}

const queue = (s: Setup) => t.db.selectFrom("auto_reply_queue").selectAll().where("mailbox_id", "=", s.account.mailboxId).execute();
const recipients = (s: Setup) => s.calls.map((c) => c.envelope.to.join(","));

describe("automatic replies", () => {
  it("answers new Inbox mail once per sender, threaded, marked auto-replied, from the mailbox", async () => {
    const s = await setup("ar1");
    await turnOn(s);
    await s.arrive(raw("ar1-a"), raw("ar1-b"), raw("ar1-c", { from: "bor@other.example.test", subject: "Ponudba" }));
    expect(await queue(s)).toHaveLength(3);
    await s.drain();
    // ana wrote twice: one reply; bor once.
    expect(recipients(s).sort()).toEqual(["ana@partner.example.test", "bor@other.example.test"]);
    expect(await queue(s)).toHaveLength(0);
    const call = s.calls.find((c) => c.envelope.to[0] === "bor@other.example.test")!;
    expect(call.envelope.from).toBe(s.user);
    const parsed = await simpleParser(call.raw);
    expect(parsed.subject).toBe("Odsoten");
    expect(parsed.inReplyTo).toBe("<ar1-c@example.test>");
    expect(parsed.headers.get("auto-submitted")).toBe("auto-replied");
    expect(parsed.text?.trim()).toBe("Do 6. 1. sem na dopustu.\n\nLep pozdrav");
    expect(parsed.html).toContain("<p>Do 6. 1. sem na dopustu.</p>");
    // The same sender again within the interval: nothing.
    await s.arrive(raw("ar1-d"));
    await s.drain();
    expect(s.calls).toHaveLength(2);
    // A new period (text changed) answers again; after 4 days, too.
    await turnOn(s, { periodStart: new Date() });
    // INTERNALDATE has whole seconds: the next mail must arrive after the period started.
    await new Promise((r) => setTimeout(r, 1100));
    await s.arrive(raw("ar1-e"));
    await s.drain();
    expect(recipients(s).filter((r) => r === "ana@partner.example.test")).toHaveLength(2);
    await t.db.updateTable("auto_reply_sent").set({ sent_at: sql<Date>`now() - interval '5 days'` }).where("mailbox_id", "=", s.account.mailboxId).execute();
    await s.arrive(raw("ar1-f", { from: "bor@other.example.test" }));
    await s.drain();
    expect(recipients(s).filter((r) => r === "bor@other.example.test")).toHaveLength(2);
  });

  it("never answers automatic, bulk, list, no-reply, own or other automatic replies, nor the initial pass", async () => {
    const s = await setup("ar2");
    await turnOn(s);
    await s.arrive(
      raw("ar2-a", { headers: "Auto-Submitted: auto-replied\r\n" }),
      raw("ar2-b", { from: "c@x.example.test", headers: "Precedence: bulk\r\n" }),
      raw("ar2-c", { from: "d@x.example.test", headers: "List-Id: <news.example.test>\r\n" }),
      raw("ar2-d", { from: "e@x.example.test", headers: "List-Unsubscribe: <https://x.example.test/u>\r\n" }),
      raw("ar2-e", { from: "no-reply@x.example.test" }),
      raw("ar2-f", { from: s.user }),
      raw("ar2-g", { from: "f@x.example.test", subject: "Samodejni odgovor: Zadeva" }),
      raw("ar2-h", { from: "g@x.example.test", headers: "X-Auto-Response-Suppress: OOF\r\n" }),
    );
    expect(await queue(s)).toHaveLength(0);
    await s.drain();
    expect(s.calls).toHaveLength(0);
    // The old message of the initial pass was never queued either.
  });

  it("only while on, inside the window, for mailboxes that answer; a rule's Spam gets none", async () => {
    const s = await setup("ar3");
    await s.arrive(raw("ar3-a")); // off
    await turnOn(s, { startsAt: new Date(Date.now() + 86_400_000) });
    await s.arrive(raw("ar3-b", { from: "b@x.example.test" })); // not yet
    await turnOn(s, { endsAt: new Date(Date.now() - 1000) });
    await s.arrive(raw("ar3-c", { from: "c@x.example.test" })); // over
    await turnOn(s);
    await t.db.deleteFrom("auto_reply_mailboxes").where("mailbox_id", "=", s.account.mailboxId).execute();
    await s.arrive(raw("ar3-d", { from: "d@x.example.test" })); // mailbox does not answer
    await turnOn(s);
    await t.db.insertInto("blocked_senders").values({ tenant_id: s.account.tenantId, user_id: s.userId, kind: "address", value: "spam@x.example.test" }).execute();
    await s.arrive(raw("ar3-e", { from: "spam@x.example.test" }));
    expect(await queue(s)).toHaveLength(0);
    // Queued, then switched off before the job ran: dropped.
    await s.arrive(raw("ar3-f", { from: "f@x.example.test" }));
    expect(await queue(s)).toHaveLength(1);
    await t.db.updateTable("auto_reply_settings").set({ enabled: false }).where("user_id", "=", s.userId).execute();
    await s.drain();
    expect(s.calls).toHaveLength(0);
    expect(await queue(s)).toHaveLength(0);
  });

  it("a mailbox's own text wins over the shared one; empty subject is Re: of the original", async () => {
    const s = await setup("ar4");
    await turnOn(s, { own: { subject: "", body: "Za nujne zadeve pokličite 041 000 000." } });
    await s.arrive(raw("ar4-a", { subject: "Račun 12" }));
    await s.drain();
    const parsed = await simpleParser(s.calls[0]!.raw);
    expect(parsed.subject).toBe("Re: Račun 12");
    expect(parsed.text?.trim()).toBe("Za nujne zadeve pokličite 041 000 000.");
  });

  it("never twice: a started submission with unknown outcome is dropped; a temporary refusal retries; a 5xx drops one", async () => {
    let mode: "temp" | "reject" | "ok" = "temp";
    const calls: SmtpSubmission[] = [];
    const s = await setup("ar5", async (x) => {
      calls.push(x);
      if (mode === "temp") throw Object.assign(new SmtpTemporaryError("smtp temporary (421)"), { definite: true });
      if (mode === "reject" && x.envelope.to[0] === "bad@x.example.test") throw Object.assign(new SmtpRejectedError("smtp rejected (550)"), { definite: true });
      return { rejected: 0 };
    });
    await turnOn(s);
    await s.arrive(raw("ar5-a"));
    await s.drain();
    expect(calls).toHaveLength(1);
    // Still queued, sender not recorded: the job retries later.
    expect((await queue(s)).map((r) => r.started_at)).toEqual([null]);
    expect(await t.db.selectFrom("auto_reply_sent").selectAll().where("mailbox_id", "=", s.account.mailboxId).execute()).toHaveLength(0);
    mode = "reject";
    await t.db.updateTable("mail_jobs").set({ run_after: sql<Date>`now()` }).where("mailbox_id", "=", s.account.mailboxId).where("state", "=", "queued").execute();
    await s.arrive(raw("ar5-b", { from: "bad@x.example.test" }));
    await s.drain();
    expect(calls.map((c) => c.envelope.to[0])).toEqual(["ana@partner.example.test", "ana@partner.example.test", "bad@x.example.test"]);
    expect(await queue(s)).toHaveLength(0);
    // A row found started (crash mid-submission) is never submitted.
    mode = "ok";
    await s.arrive(raw("ar5-c", { from: "c@x.example.test" }));
    await t.db.updateTable("auto_reply_queue").set({ started_at: sql<Date>`now()` }).where("mailbox_id", "=", s.account.mailboxId).execute();
    await s.drain();
    expect(calls).toHaveLength(3);
    expect(await queue(s)).toHaveLength(0);
  });

  it("goes out over SMTP to Mailpit", async () => {
    const s = await setup("ar6", nodemailerSubmit);
    await turnOn(s, { subject: "Odsoten ar6" });
    await s.arrive(raw("ar6-a", { from: "sender-ar6@partner.example.test" }));
    await s.drain();
    let found: { ID: string } | undefined;
    for (let i = 0; i < 40 && !found; i++) {
      const res = (await (await fetch(`${mailEnv.mailpitUrl}/api/v1/search?query=${encodeURIComponent('subject:"Odsoten ar6"')}`)).json()) as { messages: { ID: string; To: { Address: string }[] }[] };
      found = res.messages.find((m) => m.To.some((a) => a.Address === "sender-ar6@partner.example.test"));
      if (!found) await new Promise((r) => setTimeout(r, 250));
    }
    expect(found).toBeDefined();
    const rawMsg = await (await fetch(`${mailEnv.mailpitUrl}/api/v1/message/${found!.ID}/raw`)).text();
    expect(rawMsg).toMatch(/^Auto-Submitted: auto-replied/m);
  });
});
