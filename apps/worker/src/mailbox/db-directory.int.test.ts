import { randomUUID } from "node:crypto";
import { DEFAULT_TENANT_ID, migrateToLatest } from "@dt-mail/db";
import { createTestDatabase, createTestMailbox, type TestDatabase } from "@dt-mail/db/test-util";
import { isPublicAddress, ServerNotAllowedError } from "@dt-mail/mail-servers";
import { loadKeyRing, storeCredential, Vault } from "@dt-mail/vault";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DbMailboxDirectory } from "./db-directory.js";

// TASK-007b: a mailbox on a manual server is connected by the address its host name resolves to right now, checked
// on every use; preconfigured servers stay as the admin set them.

const KEYS = new URL("../../../../infra/local/vault/vault-keys", import.meta.url).pathname;
const vault = new Vault(loadKeyRing({ DT_VAULT_KEYS_FILE: KEYS }));
let t: TestDatabase;
beforeAll(async () => {
  t = await createTestDatabase();
  await migrateToLatest(t.db);
});
afterAll(async () => {
  await t.drop();
});

const dns: Record<string, string[]> = { "imap.own.example": ["8.8.8.8"], "smtp.own.example": ["1.1.1.1"] };
const pin = { lookup: async (h: string) => dns[h] ?? [], allowed: isPublicAddress };

async function manualMailbox(imapPort = 993): Promise<string> {
  const id = await createTestMailbox(t.db);
  const row = await t.db.selectFrom("mailboxes").select("user_id").where("id", "=", id).executeTakeFirstOrThrow();
  const server = await t.db
    .insertInto("mail_servers")
    .values({ tenant_id: DEFAULT_TENANT_ID, name: `manual-${randomUUID()}`, kind: "manual", imap_host: "imap.own.example", imap_port: imapPort, imap_tls: "implicit", smtp_host: "smtp.own.example", smtp_port: 465, smtp_tls: "implicit" })
    .returning("id")
    .executeTakeFirstOrThrow();
  const credentialId = await storeCredential(t.db, vault, { tenantId: DEFAULT_TENANT_ID, userId: row.user_id, purpose: "mailbox_password", secret: "synthetic" });
  await t.db.updateTable("mailboxes").set({ mail_server_id: server.id, credential_id: credentialId, manual: true, username: "login" }).where("id", "=", id).execute();
  return id;
}

describe("DbMailboxDirectory with a manual server", () => {
  it("connects the checked address with the host as TLS server name", async () => {
    const id = await manualMailbox();
    const account = await new DbMailboxDirectory(t.db, vault, pin).get(id);
    expect(account.imap).toEqual({ host: "8.8.8.8", port: 993, tls: "implicit", servername: "imap.own.example" });
    expect(account).toMatchObject({ username: "login", password: "synthetic" });
  });

  it("a host that now resolves to a private address (rebinding) or a port outside the list is not connected", async () => {
    const id = await manualMailbox();
    dns["imap.own.example"] = ["8.8.8.8", "127.0.0.1"];
    await expect(new DbMailboxDirectory(t.db, vault, pin).get(id)).rejects.toBeInstanceOf(ServerNotAllowedError);
    dns["imap.own.example"] = ["8.8.8.8"];
    const odd = await manualMailbox(8993);
    await expect(new DbMailboxDirectory(t.db, vault, pin).get(odd)).rejects.toMatchObject({ endpoint: "imap", issue: "not_allowed" });
  });
});
