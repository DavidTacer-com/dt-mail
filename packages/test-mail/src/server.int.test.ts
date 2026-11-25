import nodemailer, { type Transporter } from "nodemailer";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mailEnv } from "./env.js";
import { buildFixtureMailbox, FIXTURE_USERS } from "./fixtures.js";
import { connectImap } from "./imap.js";
import { listFolder } from "./list.js";
import { seedUser } from "./seed.js";

const alice = FIXTURE_USERS[0];
const bob = FIXTURE_USERS[1];

const REQUIRED_CAPABILITIES = ["IDLE", "CONDSTORE", "QRESYNC", "MOVE", "UIDPLUS", "SPECIAL-USE", "LIST-STATUS", "ESEARCH"];

function fixtureIds(folder: string): string[] {
  return buildFixtureMailbox(alice)
    .filter((m) => m.folder === folder)
    .map((m) => `<${m.messageId}>`)
    .sort();
}

describe("local IMAP server", () => {
  beforeAll(async () => {
    await seedUser(alice);
  });

  it("advertises every capability the sync engine relies on", async () => {
    const client = await connectImap(alice);
    try {
      const caps = [...client.capabilities.keys()];
      for (const cap of REQUIRED_CAPABILITIES) {
        expect(caps, `missing capability ${cap}`).toContain(cap);
      }
    } finally {
      await client.logout();
    }
  });

  it("lists the special-use folders and the nested fixture folder", async () => {
    const client = await connectImap(alice);
    try {
      const byPath = new Map((await client.list()).map((m) => [m.path, m.specialUse ?? null]));
      expect(byPath.get("INBOX")).toBe("\\Inbox");
      expect(byPath.get("Drafts")).toBe("\\Drafts");
      expect(byPath.get("Sent")).toBe("\\Sent");
      expect(byPath.get("Trash")).toBe("\\Trash");
      expect(byPath.get("Junk")).toBe("\\Junk");
      expect(byPath.get("Archive")).toBe("\\Archive");
      expect(byPath.has("Projects/Alpha")).toBe(true);
    } finally {
      await client.logout();
    }
  });

  it("holds exactly the fixture messages after a seed", async () => {
    for (const folder of ["INBOX", "Sent", "Projects/Alpha"]) {
      const ids = (await listFolder(alice, folder)).map((m) => m.messageId).sort();
      expect(ids, folder).toEqual(fixtureIds(folder));
    }
  });

  it("gives the same contents when seeded twice (no duplicates)", async () => {
    await seedUser(alice);
    const inbox = await listFolder(alice, "INBOX");
    expect(inbox.map((m) => m.messageId).sort()).toEqual(fixtureIds("INBOX"));
    expect(new Set(inbox.map((m) => m.uid)).size).toBe(inbox.length);
  });

  it("keeps fixture flags and the UTF-8 subject", async () => {
    const inbox = await listFolder(alice, "INBOX");
    const subject = (s: string) => inbox.find((m) => m.subject === s);
    expect(subject("Weekly notes")?.flags).toEqual(expect.arrayContaining(["\\Seen", "\\Flagged"]));
    expect(subject("Order list")?.flags).not.toContain("\\Seen");
    expect(subject("Čestitke ob šestici")).toBeDefined();
  });

  it("rejects a wrong password", async () => {
    await expect(connectImap(alice, "not-the-password")).rejects.toThrow(
      "IMAP authentication failed for alice@dt-mail.test (AUTHENTICATIONFAILED)",
    );
  });
});

describe("SMTP submission → Mailpit", () => {
  const messageId = `submission-${Date.now()}@${"dt-mail.test"}`;
  let transport: Transporter;

  beforeAll(() => {
    transport = nodemailer.createTransport({
      host: mailEnv.host,
      port: mailEnv.submissionPort,
      secure: false,
      ignoreTLS: true,
      auth: { user: alice, pass: mailEnv.password },
    });
  });

  afterAll(() => transport.close());

  it("relays a submitted message to Mailpit", async () => {
    await transport.sendMail({
      from: alice,
      to: bob,
      subject: "Submission check",
      text: "Synthetic submission test.",
      messageId: `<${messageId}>`,
    });

    let found = false;
    for (let attempt = 0; attempt < 20 && !found; attempt++) {
      const res = await fetch(`${mailEnv.mailpitUrl}/api/v1/search?query=${encodeURIComponent(`message-id:${messageId}`)}`);
      expect(res.ok).toBe(true);
      const body = (await res.json()) as { messages: Array<{ MessageID: string }> };
      found = body.messages.some((m) => m.MessageID === messageId);
      if (!found) await new Promise((r) => setTimeout(r, 250));
    }
    expect(found, `message ${messageId} not in Mailpit`).toBe(true);
  });
});
