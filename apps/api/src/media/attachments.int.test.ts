import { randomBytes } from "node:crypto";
import { DEFAULT_TENANT_ID } from "@dt-mail/db";
import { storeCredential } from "@dt-mail/vault";
import { FIXTURE_DOMAIN, connectImap, mailEnv } from "@dt-mail/test-mail";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CapabilityUrls } from "../capability/capability-urls.js";
import { createIntApp, type IntApp } from "../int.test-util.js";
import { signer, userWithMessage, vault, type Owned } from "./media.int.test-util.js";

// Attachment content end to end against the local Dovecot: a fresh IMAP user per mailbox, one synthetic message with
// a binary attachment, an HTML attachment and an inline PNG; the database rows point at it like the sync would.

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const BIN = randomBytes(50_000);
const HTML = '<html><body><script>alert("x")</script>synthetic</body></html>';
const b64 = (b: Buffer) => b.toString("base64").replace(/.{76}/g, "$&\r\n");

function rawMessage(): string {
  const B = "dt-mail-test-boundary";
  return [
    `From: sender@${FIXTURE_DOMAIN}`,
    `To: rcpt@${FIXTURE_DOMAIN}`,
    "Subject: attachments",
    "MIME-Version: 1.0",
    `Content-Type: multipart/mixed; boundary="${B}"`,
    "",
    `--${B}`,
    "Content-Type: text/plain; charset=utf-8",
    "",
    "synthetic body",
    `--${B}`,
    'Content-Type: application/octet-stream; name="data.bin"',
    "Content-Transfer-Encoding: base64",
    'Content-Disposition: attachment; filename="data.bin"',
    "",
    b64(BIN),
    `--${B}`,
    "Content-Type: text/html; charset=utf-8",
    "Content-Transfer-Encoding: base64",
    "Content-Disposition: attachment; filename*=UTF-8''poro%C4%8Dilo.html",
    "",
    b64(Buffer.from(HTML)),
    `--${B}`,
    "Content-Type: image/png",
    "Content-Transfer-Encoding: base64",
    "Content-ID: <px@dt-mail.test>",
    "Content-Disposition: inline",
    "",
    b64(PNG),
    `--${B}--`,
    "",
  ].join("\r\n");
}

interface Fixture extends Owned {
  imapUser: string;
  uid: number;
  folderId: string;
  att: { bin: string; html: string; png: string };
}

let t: IntApp;
let caps: CapabilityUrls;
let localServer: string;
beforeAll(async () => {
  t = await createIntApp();
  caps = t.app.get(CapabilityUrls);
  const s = await t.t.db
    .insertInto("mail_servers")
    .values({ tenant_id: DEFAULT_TENANT_ID, name: `local-${randomBytes(3).toString("hex")}`, imap_host: mailEnv.host, imap_port: mailEnv.imapPort, imap_tls: "none", smtp_host: mailEnv.host, smtp_port: mailEnv.submissionPort, smtp_tls: "none" })
    .returning("id")
    .executeTakeFirstOrThrow();
  localServer = s.id;
});
afterAll(async () => {
  await t.close();
});

/** A user whose mailbox is a fresh Dovecot user holding the message, with rows as the sync would write them. */
async function fixture(): Promise<Fixture> {
  const o = await userWithMessage(t.t);
  const imapUser = `att-${randomBytes(4).toString("hex")}@${FIXTURE_DOMAIN}`;
  const client = await connectImap(imapUser);
  let uid: number;
  let uidvalidity: string;
  try {
    const appended = await client.append("INBOX", rawMessage());
    uid = (appended as { uid: number }).uid;
    const box = await client.mailboxOpen("INBOX");
    uidvalidity = String(box.uidValidity);
  } finally {
    await client.logout();
  }
  const credentialId = await storeCredential(t.t.db, vault, { tenantId: o.tenantId, userId: o.userId, purpose: "mailbox_password", secret: mailEnv.password });
  await t.t.db.updateTable("mailboxes").set({ mail_server_id: localServer, username: imapUser, credential_id: credentialId }).where("id", "=", o.mailboxId).execute();
  const f = await t.t.db
    .insertInto("folders")
    .values({ tenant_id: o.tenantId, mailbox_id: o.mailboxId, path: "INBOX", name: "INBOX", parent_path: null, delimiter: "/", special_use: "inbox", special_use_source: "name", uidvalidity })
    .returning("id")
    .executeTakeFirstOrThrow();
  await t.t.db.insertInto("message_locations").values({ tenant_id: o.tenantId, folder_id: f.id, message_id: o.messageId, uid }).execute();
  const add = async (part_id: string, filename: string | null, mime: string, inline = false) =>
    (await t.t.db.insertInto("attachments").values({ tenant_id: o.tenantId, message_id: o.messageId, part_id, filename, mime, size: 1, inline }).returning("id").executeTakeFirstOrThrow()).id;
  return { ...o, imapUser, uid, folderId: f.id, att: { bin: await add("2", "data.bin", "application/octet-stream"), html: await add("3", "poročilo.html", "text/html"), png: await add("4", null, "image/png", true) } };
}

const get = (path: string) => fetch(`${t.url}${path}`);
const code = async (res: Response) => ((await res.json()) as { error: { code: string } }).error.code;

describe("GET /api/v1/attachments/:id/content", () => {
  let f: Fixture;
  beforeAll(async () => {
    f = await fixture();
  });

  it("streams the decoded bytes with the token's disposition and an RFC 5987 filename", async () => {
    const res = await get(caps.signAttachmentUrl(f, f.att.bin, "attachment"));
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer()).equals(BIN)).toBe(true);
    expect(res.headers.get("content-type")).toBe("application/octet-stream");
    expect(res.headers.get("content-disposition")).toBe(`attachment; filename="data.bin"; filename*=UTF-8''data.bin`);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("an inline image is inline; HTML asked inline is still a download (never rendered on our origin)", async () => {
    const png = await get(caps.signAttachmentUrl(f, f.att.png, "inline"));
    expect(png.status).toBe(200);
    expect(Buffer.from(await png.arrayBuffer()).equals(PNG)).toBe(true);
    expect([png.headers.get("content-type"), png.headers.get("content-disposition")]).toEqual(["image/png", `inline; filename="attachment"; filename*=UTF-8''attachment`]);
    const html = await get(caps.signAttachmentUrl(f, f.att.html, "inline"));
    expect(html.status).toBe(200);
    expect(await html.text()).toBe(HTML);
    expect(html.headers.get("content-type")).toBe("application/octet-stream");
    expect(html.headers.get("content-disposition")).toBe(`attachment; filename="poro_ilo.html"; filename*=UTF-8''poro%C4%8Dilo.html`);
    expect(html.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
  });

  it("downloading every part leaves the unread message unread on the server (BODY.PEEK in a read-only SELECT, TASK-058)", async () => {
    for (const [id, disposition] of [[f.att.bin, "attachment"], [f.att.html, "inline"], [f.att.png, "inline"]] as const) {
      const res = await get(caps.signAttachmentUrl(f, id, disposition));
      expect(res.status).toBe(200);
      await res.arrayBuffer();
    }
    const c = await connectImap(f.imapUser);
    try {
      const lock = await c.getMailboxLock("INBOX", { readOnly: true });
      try {
        const m = await c.fetchOne(String(f.uid), { flags: true }, { uid: true });
        expect(m && [...m.flags!]).not.toContain("\\Seen");
      } finally {
        lock.release();
      }
    } finally {
      await c.logout();
    }
  });

  it("bad tokens: expired, tampered, wrong kind, other attachment, other disposition, other user, suspended user → 404", async () => {
    const other = await userWithMessage(t.t);
    const url = caps.signAttachmentUrl(f, f.att.bin, "attachment");
    const token = new URL(url, t.url).searchParams.get("t")!;
    const expired = signer.sign({ kind: "att", tenantId: f.tenantId, userId: f.userId, attachmentId: f.att.bin, disposition: "attachment", exp: Date.now() - 1 });
    const tampered = `${token.slice(0, -3)}${token.at(-3) === "A" ? "B" : "A"}${token.slice(-2)}`;
    const imgToken = caps.signImageUrl(f, f.messageId, "https://example.com/a.png").split("/").at(-1)!;
    const foreign = new URL(caps.signAttachmentUrl(other, f.att.bin, "attachment"), t.url).searchParams.get("t")!;
    for (const path of [
      `/api/v1/attachments/${f.att.bin}/content?disposition=attachment&t=${expired}`,
      `/api/v1/attachments/${f.att.bin}/content?disposition=attachment&t=${tampered}`,
      `/api/v1/attachments/${f.att.bin}/content?disposition=attachment&t=${imgToken}`,
      `/api/v1/attachments/${f.att.html}/content?disposition=attachment&t=${token}`,
      `/api/v1/attachments/${f.att.bin}/content?disposition=inline&t=${token}`,
      `/api/v1/attachments/${f.att.bin}/content?disposition=attachment&t=${foreign}`,
    ]) {
      const res = await get(path);
      expect(res.status, path.slice(-30)).toBe(404);
      expect(await code(res)).toBe("not_found");
    }
    expect((await get(`/api/v1/attachments/${f.att.bin}/content?disposition=download&t=${token}`)).status).toBe(400);
    expect((await get(`/api/v1/attachments/${f.att.bin}/content?disposition=attachment`)).status).toBe(400);
    expect((await get(`/api/v1/attachments/NOT-A-UUID/content?disposition=attachment&t=${token}`)).status).toBe(400);
    const s = await fixture();
    const sUrl = caps.signAttachmentUrl(s, s.att.bin, "attachment");
    await t.t.db.updateTable("users").set({ status: "suspended" }).where("id", "=", s.userId).execute();
    expect((await get(sUrl)).status).toBe(404);
  });

  it("stale UIDVALIDITY, a message gone from the server and a folder gone are 404; an unreachable server is 503", async () => {
    const g = await fixture();
    const url = caps.signAttachmentUrl(g, g.att.bin, "attachment");
    await t.t.db.updateTable("folders").set({ uidvalidity: 1 }).where("id", "=", g.folderId).execute();
    expect((await get(url)).status).toBe(404);
    const h = await fixture();
    const client = await connectImap(h.imapUser);
    try {
      await client.mailboxOpen("INBOX");
      await client.messageDelete("1:*");
    } finally {
      await client.logout();
    }
    expect((await get(caps.signAttachmentUrl(h, h.att.bin, "attachment"))).status).toBe(404);
    await t.t.db.updateTable("folders").set({ path: "Gone" }).where("id", "=", h.folderId).execute();
    expect((await get(caps.signAttachmentUrl(h, h.att.bin, "attachment"))).status).toBe(404);
    const j = await fixture();
    await t.t.db.updateTable("mailboxes").set({ status: "auth_failed" }).where("id", "=", j.mailboxId).execute();
    const refused = await get(caps.signAttachmentUrl(j, j.att.bin, "attachment"));
    expect([refused.status, await code(refused)]).toEqual([503, "unavailable"]); // no login with a known-bad password
    const i = await fixture();
    const { id: dead } = await t.t.db
      .insertInto("mail_servers")
      .values({ tenant_id: i.tenantId, name: `dead-${randomBytes(3).toString("hex")}`, imap_host: "127.0.0.1", imap_port: 1, imap_tls: "none", smtp_host: "127.0.0.1", smtp_port: 1, smtp_tls: "none" })
      .returning("id")
      .executeTakeFirstOrThrow();
    await t.t.db.updateTable("mailboxes").set({ mail_server_id: dead }).where("id", "=", i.mailboxId).execute();
    const res = await get(caps.signAttachmentUrl(i, i.att.bin, "attachment"));
    expect(res.status).toBe(503);
    expect(await code(res)).toBe("unavailable");
  });

  it("parallel downloads of one mailbox all complete (connections limited, the rest wait)", async () => {
    const results = await Promise.all(Array.from({ length: 8 }, () => get(caps.signAttachmentUrl(f, f.att.bin, "attachment")).then(async (r) => [r.status, Buffer.from(await r.arrayBuffer()).equals(BIN)])));
    expect(results).toEqual(Array.from({ length: 8 }, () => [200, true]));
  });
});
