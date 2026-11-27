import { randomUUID } from "node:crypto";
import { DEFAULT_TENANT_ID } from "@dt-mail/db";
import { createTestMailbox, type TestDatabase } from "@dt-mail/db/test-util";
import { loadKeyRing, Vault } from "@dt-mail/vault";
import { CapabilitySigner } from "../capability/capability-urls.js";

// Test-only helpers of the media integration tests: the development vault key, a signer for hand-made (expired,
// foreign) tokens, and a user with a mailbox and one message.

export const KEYS = new URL("../../../../infra/local/vault/vault-keys", import.meta.url).pathname;
process.env.DT_VAULT_KEYS_FILE = KEYS;
export const vault = new Vault(loadKeyRing({ DT_VAULT_KEYS_FILE: KEYS }));
export const signer = new CapabilitySigner(vault);

export interface Owned {
  tenantId: string;
  userId: string;
  mailboxId: string;
  messageId: string;
}

export async function userWithMessage(t: TestDatabase, tenantId = DEFAULT_TENANT_ID): Promise<Owned> {
  const mailboxId = await createTestMailbox(t.db, { tenantId });
  const { user_id: userId } = await t.db.selectFrom("mailboxes").select("user_id").where("id", "=", mailboxId).executeTakeFirstOrThrow();
  const m = await t.db
    .insertInto("messages")
    .values({ tenant_id: tenantId, mailbox_id: mailboxId, identity_key: `m:${randomUUID()}`, received_at: new Date(), size: 1 })
    .returning("id")
    .executeTakeFirstOrThrow();
  return { tenantId, userId, mailboxId, messageId: m.id };
}
