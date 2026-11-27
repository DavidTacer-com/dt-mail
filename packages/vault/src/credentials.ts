import { randomUUID } from "node:crypto";
import { sql, type CredentialPurpose, type Database, type Kysely } from "@dt-mail/db";
import { type Sealed, type Vault, VaultError } from "./vault.js";

// Stored secrets (`credentials` table). Every read names the tenant, so an id from another tenant finds nothing.

export interface CredentialOwner {
  tenantId: string;
  /** Null for tenant-level secrets (e.g. a tenant's AI key). */
  userId: string | null;
}

/** The context a sealed value is bound to: moving it to another row, tenant, owner or purpose makes it unreadable. */
export const credentialContext = (id: string, tenantId: string, userId: string | null, purpose: CredentialPurpose): string =>
  `credential|${id}|${tenantId}|${userId ?? "tenant"}|${purpose}`;

/**
 * Which credential, and whose. `userId` given → the row must belong to that user (null = a tenant-level row). Callers
 * that act for a user always pass it; only system code (sync worker for a mailbox it owns) may leave it out.
 */
export interface CredentialRef {
  id: string;
  tenantId: string;
  userId?: string | null;
}

export class CredentialNotFoundError extends Error {
  override name = "CredentialNotFoundError";
}

export async function storeCredential(
  db: Kysely<Database>,
  vault: Vault,
  input: CredentialOwner & { purpose: CredentialPurpose; secret: string },
): Promise<string> {
  const id = randomUUID();
  const sealed = vault.seal(input.secret, credentialContext(id, input.tenantId, input.userId, input.purpose));
  await db
    .insertInto("credentials")
    .values({
      id,
      tenant_id: input.tenantId,
      user_id: input.userId,
      purpose: input.purpose,
      key_version: sealed.keyVersion,
      wrapped_dek: sealed.wrappedDek,
      nonce: sealed.nonce,
      ciphertext: sealed.ciphertext,
    })
    .execute();
  return id;
}

const sealedOf = (row: { key_version: number; wrapped_dek: Buffer; nonce: Buffer; ciphertext: Buffer }): Sealed => ({
  keyVersion: row.key_version,
  wrappedDek: row.wrapped_dek,
  nonce: row.nonce,
  ciphertext: row.ciphertext,
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- any Kysely query builder with a user_id column
function owned<Q extends { where: (...args: any[]) => Q }>(q: Q, ref: CredentialRef): Q {
  q = q.where("id", "=", ref.id).where("tenant_id", "=", ref.tenantId);
  if (ref.userId === undefined) return q;
  return ref.userId === null ? q.where("user_id", "is", null) : q.where("user_id", "=", ref.userId);
}

/** The secret in memory, for connecting only. Never return it from an API or log it (ADR-007). */
export async function readCredential(db: Kysely<Database>, vault: Vault, ref: CredentialRef): Promise<string> {
  const row = await owned(db.selectFrom("credentials").select(["user_id", "purpose", "key_version", "wrapped_dek", "nonce", "ciphertext"]), ref).executeTakeFirst();
  if (!row) throw new CredentialNotFoundError("credential not found");
  return vault.open(sealedOf(row), credentialContext(ref.id, ref.tenantId, row.user_id, row.purpose));
}

/** New secret for the same credential (mailbox password changed on the server, ADR-012): new DEK, active key. */
export async function replaceCredential(
  db: Kysely<Database>,
  vault: Vault,
  ref: CredentialRef,
  secret: string,
): Promise<void> {
  const row = await owned(db.selectFrom("credentials").select(["user_id", "purpose"]), ref).executeTakeFirst();
  if (!row) throw new CredentialNotFoundError("credential not found");
  const sealed = vault.seal(secret, credentialContext(ref.id, ref.tenantId, row.user_id, row.purpose));
  const result = await owned(
    db
      .updateTable("credentials")
      .set({ key_version: sealed.keyVersion, wrapped_dek: sealed.wrappedDek, nonce: sealed.nonce, ciphertext: sealed.ciphertext, updated_at: sql`now()` }),
    ref,
  ).executeTakeFirst();
  if (result.numUpdatedRows === 0n) throw new CredentialNotFoundError("credential not found");
}

export async function deleteCredential(db: Kysely<Database>, ref: CredentialRef): Promise<boolean> {
  const result = await owned(db.deleteFrom("credentials"), ref).executeTakeFirst();
  return result.numDeletedRows > 0n;
}

export interface RotationResult {
  rewrapped: number;
  /** Ids only (never secrets); each failed to open with the loaded keys and was left unchanged. */
  failed: string[];
}

/**
 * Re-wraps every data key that is not under the active master key, in batches, each row in its own short
 * transaction with `for update` (a concurrent replace or delete is not lost). The secret ciphertexts stay as they are.
 * Safe to run again; a second run finds nothing to do.
 */
export async function rotateCredentials(db: Kysely<Database>, vault: Vault, options: { batchSize?: number } = {}): Promise<RotationResult> {
  const batchSize = options.batchSize ?? 200;
  const active = vault.keys.active;
  const result: RotationResult = { rewrapped: 0, failed: [] };
  let after = "00000000-0000-0000-0000-000000000000";
  for (;;) {
    const ids = await db
      .selectFrom("credentials")
      .select("id")
      .where("key_version", "<>", active)
      .where("id", ">", after)
      .orderBy("id")
      .limit(batchSize)
      .execute();
    if (ids.length === 0) return result;
    for (const { id } of ids) {
      after = id;
      const done = await db.transaction().execute(async (trx) => {
        const row = await trx
          .selectFrom("credentials")
          .select(["tenant_id", "user_id", "purpose", "key_version", "wrapped_dek", "nonce", "ciphertext"])
          .where("id", "=", id)
          .forUpdate()
          .executeTakeFirst();
        if (!row || row.key_version === active) return false;
        let sealed: Sealed;
        try {
          const context = credentialContext(id, row.tenant_id, row.user_id, row.purpose);
          // Full open first (plaintext discarded): a row whose secret no longer opens is reported, not counted as
          // rotated, so "no row at the old version" really means the old key is no longer needed.
          vault.open(sealedOf(row), context);
          sealed = vault.rewrap(sealedOf(row), context);
        } catch (error) {
          if (error instanceof VaultError) {
            result.failed.push(id);
            return false;
          }
          throw error;
        }
        await trx
          .updateTable("credentials")
          .set({ key_version: sealed.keyVersion, wrapped_dek: sealed.wrappedDek })
          .where("id", "=", id)
          .execute();
        return true;
      });
      if (done) result.rewrapped += 1;
    }
  }
}

/** Number of credentials per master key version (to see when an old key can be removed). */
export async function credentialKeyVersions(db: Kysely<Database>): Promise<{ keyVersion: number; count: number }[]> {
  const rows = await db
    .selectFrom("credentials")
    .select(["key_version", (eb) => eb.fn.countAll<string>().as("count")])
    .groupBy("key_version")
    .orderBy("key_version")
    .execute();
  return rows.map((r) => ({ keyVersion: r.key_version, count: Number(r.count) }));
}
