import { randomBytes, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_TENANT_ID, migrateToLatest, sql } from "@dt-mail/db";
import { createDb } from "@dt-mail/db";
import { createTestDatabase, pgCode, type TestDatabase } from "@dt-mail/db/test-util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  credentialKeyVersions,
  CredentialNotFoundError,
  deleteCredential,
  readCredential,
  replaceCredential,
  rotateCredentials,
  storeCredential,
} from "./credentials.js";
import { parseKeyFile } from "./keyring.js";
import { Vault, VaultError } from "./vault.js";

const k1 = randomBytes(32);
const k2 = randomBytes(32);
const line = (v: number, k: Buffer) => `v${v}:${k.toString("base64")}`;
const v1 = new Vault(parseKeyFile(line(1, k1)));
const v12 = new Vault(parseKeyFile(`${line(1, k1)}\n${line(2, k2)}`));
const only2 = new Vault(parseKeyFile(line(2, k2)));
const MARKER = "marker-3c1e-not-a-real-password";

let t: TestDatabase;
let otherTenant: string;
let user: string;
beforeAll(async () => {
  t = await createTestDatabase();
  await migrateToLatest(t.db);
  otherTenant = (await t.db.insertInto("tenants").values({ name: "Other", slug: "other" }).returning("id").executeTakeFirstOrThrow()).id;
  user = (await t.db.insertInto("users").values({ tenant_id: DEFAULT_TENANT_ID }).returning("id").executeTakeFirstOrThrow()).id;
});
afterAll(async () => {
  await t.drop();
});

const store = (secret = MARKER, vault = v1, tenantId = DEFAULT_TENANT_ID, userId: string | null = user) =>
  storeCredential(t.db, vault, { tenantId, userId, purpose: "mailbox_password", secret });

describe("credentials", () => {
  it("store and read back; the table holds no trace of the secret", async () => {
    const id = await store();
    expect(await readCredential(t.db, v1, { id, tenantId: DEFAULT_TENANT_ID })).toBe(MARKER);
    const dump = await sql<{ t: string }>`select row_to_json(c)::text as t from credentials c`.execute(t.db);
    for (const r of dump.rows) {
      expect(r.t).not.toContain(MARKER);
      expect(r.t).not.toContain(Buffer.from(MARKER).toString("hex"));
      expect(r.t).not.toContain(Buffer.from(MARKER).toString("base64"));
    }
  });

  it("another tenant cannot read, replace or delete it, and the row stays intact", async () => {
    const id = await store();
    const ref = { id, tenantId: otherTenant };
    await expect(readCredential(t.db, v1, ref)).rejects.toBeInstanceOf(CredentialNotFoundError);
    await expect(replaceCredential(t.db, v1, ref, "x")).rejects.toBeInstanceOf(CredentialNotFoundError);
    expect(await deleteCredential(t.db, ref)).toBe(false);
    expect(await readCredential(t.db, v1, { id, tenantId: DEFAULT_TENANT_ID })).toBe(MARKER);
  });

  it("user B cannot read, replace or delete user A's credential; the row is unchanged", async () => {
    const id = await store();
    const bob = (await t.db.insertInto("users").values({ tenant_id: DEFAULT_TENANT_ID }).returning("id").executeTakeFirstOrThrow()).id;
    const asBob = { id, tenantId: DEFAULT_TENANT_ID, userId: bob };
    await expect(readCredential(t.db, v1, asBob)).rejects.toBeInstanceOf(CredentialNotFoundError);
    await expect(replaceCredential(t.db, v1, asBob, "x")).rejects.toBeInstanceOf(CredentialNotFoundError);
    expect(await deleteCredential(t.db, asBob)).toBe(false);
    // Asking for a tenant-level row does not find a user's row either.
    await expect(readCredential(t.db, v1, { id, tenantId: DEFAULT_TENANT_ID, userId: null })).rejects.toBeInstanceOf(CredentialNotFoundError);
    expect(await readCredential(t.db, v1, { id, tenantId: DEFAULT_TENANT_ID, userId: user })).toBe(MARKER);
    const tenantLevel = await store(MARKER, v1, DEFAULT_TENANT_ID, null);
    expect(await readCredential(t.db, v1, { id: tenantLevel, tenantId: DEFAULT_TENANT_ID, userId: null })).toBe(MARKER);
    await expect(readCredential(t.db, v1, { id: tenantLevel, tenantId: DEFAULT_TENANT_ID, userId: user })).rejects.toBeInstanceOf(CredentialNotFoundError);
  });

  it("a row moved to another owner or tenant in the database does not open", async () => {
    const id = await store();
    const bob = (await t.db.insertInto("users").values({ tenant_id: DEFAULT_TENANT_ID }).returning("id").executeTakeFirstOrThrow()).id;
    await sql`update credentials set user_id = ${bob} where id = ${id}`.execute(t.db);
    await expect(readCredential(t.db, v1, { id, tenantId: DEFAULT_TENANT_ID, userId: bob })).rejects.toBeInstanceOf(VaultError);
    const tenantLevel = await store(MARKER, v1, DEFAULT_TENANT_ID, null);
    await sql`update credentials set tenant_id = ${otherTenant} where id = ${tenantLevel}`.execute(t.db);
    await expect(readCredential(t.db, v1, { id: tenantLevel, tenantId: otherTenant })).rejects.toBeInstanceOf(VaultError);
  });

  it("sealed values swapped between rows do not open", async () => {
    const a = await store("secret-a");
    const b = await store("secret-b");
    await sql`update credentials set key_version = s.key_version, wrapped_dek = s.wrapped_dek, nonce = s.nonce, ciphertext = s.ciphertext
      from credentials s where credentials.id = ${b} and s.id = ${a}`.execute(t.db);
    await expect(readCredential(t.db, v1, { id: b, tenantId: DEFAULT_TENANT_ID })).rejects.toBeInstanceOf(VaultError);
    await sql`update credentials set purpose = 'ai_api_key' where id = ${a}`.execute(t.db);
    await expect(readCredential(t.db, v1, { id: a, tenantId: DEFAULT_TENANT_ID })).rejects.toBeInstanceOf(VaultError);
  });

  it("replace stores a new secret under the active key", async () => {
    const id = await store();
    await replaceCredential(t.db, v12, { id, tenantId: DEFAULT_TENANT_ID }, "new-password");
    expect(await readCredential(t.db, only2, { id, tenantId: DEFAULT_TENANT_ID })).toBe("new-password");
  });

  it("are deleted with their user; tenant-level rows have no user", async () => {
    const u = (await t.db.insertInto("users").values({ tenant_id: DEFAULT_TENANT_ID }).returning("id").executeTakeFirstOrThrow()).id;
    const id = await store(MARKER, v1, DEFAULT_TENANT_ID, u);
    const tenantLevel = await store(MARKER, v1, DEFAULT_TENANT_ID, null);
    await t.db.deleteFrom("users").where("id", "=", u).execute();
    expect(await t.db.selectFrom("credentials").where("id", "=", id).select("id").execute()).toEqual([]);
    expect(await readCredential(t.db, v1, { id: tenantLevel, tenantId: DEFAULT_TENANT_ID })).toBe(MARKER);
  });

  it("checks sizes, purpose and the user's tenant", async () => {
    const base = { id: randomUUID(), tenant_id: DEFAULT_TENANT_ID, user_id: null, purpose: "mailbox_password" as const, key_version: 1 };
    const ins = (over: Record<string, unknown>) =>
      t.db.insertInto("credentials").values({ ...base, id: randomUUID(), wrapped_dek: randomBytes(60), nonce: randomBytes(12), ciphertext: randomBytes(17), ...over }).execute();
    expect(await pgCode(ins({ wrapped_dek: randomBytes(59) }))).toBe("23514");
    expect(await pgCode(ins({ nonce: randomBytes(16) }))).toBe("23514");
    expect(await pgCode(ins({ ciphertext: randomBytes(16) }))).toBe("23514");
    expect(await pgCode(ins({ ciphertext: randomBytes(4113) }))).toBe("23514");
    expect(await pgCode(ins({ purpose: "other" }))).toBe("23514");
    expect(await pgCode(ins({ key_version: 0 }))).toBe("23514");
    expect(await pgCode(ins({ tenant_id: otherTenant, user_id: user }))).toBe("23503");
    await ins({ ciphertext: randomBytes(4112) });
  });
});

describe("rotation", () => {
  it("rewraps every row to the new key in batches; old key can then be removed; second run does nothing", async () => {
    await t.db.deleteFrom("credentials").execute();
    const ids = [];
    for (let i = 0; i < 5; i++) ids.push(await store(`secret-${i}`));
    const before = await t.db.selectFrom("credentials").select(["id", "ciphertext"]).orderBy("id").execute();
    expect(await rotateCredentials(t.db, v12, { batchSize: 2 })).toEqual({ rewrapped: 5, failed: [] });
    expect(await credentialKeyVersions(t.db)).toEqual([{ keyVersion: 2, count: 5 }]);
    for (const [i, id] of ids.entries()) expect(await readCredential(t.db, only2, { id, tenantId: DEFAULT_TENANT_ID })).toBe(`secret-${i}`);
    const after = await t.db.selectFrom("credentials").select(["id", "ciphertext"]).orderBy("id").execute();
    expect(after.map((r) => r.ciphertext.toString("hex"))).toEqual(before.map((r) => r.ciphertext.toString("hex")));
    expect(await rotateCredentials(t.db, v12)).toEqual({ rewrapped: 0, failed: [] });
  });

  it("reports rows it cannot open by id (broken data key or broken secret) and leaves them unchanged", async () => {
    await t.db.deleteFrom("credentials").execute();
    const good = await store("good");
    const broken = await store("broken");
    const brokenSecret = await store("broken-secret");
    await sql`update credentials set wrapped_dek = ${randomBytes(60)} where id = ${broken}`.execute(t.db);
    await sql`update credentials set ciphertext = ${randomBytes(30)} where id = ${brokenSecret}`.execute(t.db);
    const result = await rotateCredentials(t.db, v12);
    expect(result.rewrapped).toBe(1);
    expect([...result.failed].sort()).toEqual([broken, brokenSecret].sort());
    expect(await readCredential(t.db, only2, { id: good, tenantId: DEFAULT_TENANT_ID })).toBe("good");
    expect((await t.db.selectFrom("credentials").where("id", "=", broken).select("key_version").executeTakeFirstOrThrow()).key_version).toBe(1);
  });
});

describe("rotation and a concurrent replace", () => {
  it("a replace that commits while rotation waits for the row is not overwritten", async () => {
    await t.db.deleteFrom("credentials").execute();
    const id = await store("old-password");
    const other = createDb({ env: t.env, max: 1 });
    try {
      let rotation!: Promise<unknown>;
      await other.transaction().execute(async (trx) => {
        await trx.selectFrom("credentials").select("id").where("id", "=", id).forUpdate().execute();
        rotation = rotateCredentials(t.db, v12);
        await new Promise((r) => setTimeout(r, 300)); // rotation is now blocked on the row lock
        await replaceCredential(trx, v12, { id, tenantId: DEFAULT_TENANT_ID }, "new-password");
      });
      expect(await rotation).toEqual({ rewrapped: 0, failed: [] });
      expect(await readCredential(t.db, only2, { id, tenantId: DEFAULT_TENANT_ID })).toBe("new-password");
    } finally {
      await other.destroy();
    }
  });
});

describe("dt-vault CLI", () => {
  const dir = mkdtempSync(join(tmpdir(), "dt-vault-cli-"));
  const run = (args: string[], keys: string, extra: Record<string, string> = {}) => {
    const file = join(dir, `keys-${randomUUID()}`);
    writeFileSync(file, keys);
    const r = spawnSync("pnpm", ["--silent", "--filter", "@dt-mail/vault", "run", "vault", ...args], {
      env: { ...process.env, ...t.env, DT_VAULT_KEYS_FILE: file, ...extra },
      encoding: "utf8",
    });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  };

  it("status and rotate print versions and counts only, never key material or secrets", async () => {
    await t.db.deleteFrom("credentials").execute();
    await store(MARKER);
    const status = run(["status"], line(1, k1));
    expect(status).toEqual({ code: 0, out: "dt-vault: loaded key versions 1; active 1\ndt-vault: key version 1: 1 credential(s)\n" });
    const keys = `${line(1, k1)}\n${line(2, k2)}`;
    const rotate = run(["rotate"], keys);
    expect(rotate).toEqual({ code: 0, out: "dt-vault: loaded key versions 1, 2; active 2\ndt-vault: rewrapped 1\ndt-vault: key version 2: 1 credential(s)\n" });
    for (const out of [status.out, rotate.out]) {
      expect(out).not.toContain(MARKER);
      expect(out).not.toContain(k1.toString("base64"));
      expect(out).not.toContain(k2.toString("base64"));
    }
  });

  it("fails without leaking the key file path, the password or the host", () => {
    const missing = run(["status"], "");
    expect(missing).toEqual({ code: 1, out: "dt-vault: vault key file has no keys\n" });
    const secret = "Marker-77aa-not-a-real-password";
    const refused = run(["status"], line(1, k1), { PGHOST: "localhost", PGPORT: "1", PGPASSWORD: secret });
    expect(refused).toEqual({ code: 1, out: "dt-vault: loaded key versions 1; active 1\ndt-vault: failed (ECONNREFUSED)\n" });
    expect(refused.out).not.toContain(secret);
    expect(refused.out).not.toContain("localhost");
    expect(run(["decrypt"], line(1, k1))).toEqual({ code: 1, out: "dt-vault: usage: dt-vault status | rotate\n" });
  });

  it("rotate exits 1 and names unreadable credentials by id only", async () => {
    await t.db.deleteFrom("credentials").execute();
    const id = await store(MARKER);
    await sql`update credentials set wrapped_dek = ${randomBytes(60)} where id = ${id}`.execute(t.db);
    expect(run(["rotate"], `${line(1, k1)}\n${line(2, k2)}`)).toEqual({
      code: 1,
      out: `dt-vault: loaded key versions 1, 2; active 2\ndt-vault: rewrapped 0\ndt-vault: could not open credential ${id}\ndt-vault: key version 1: 1 credential(s)\n`,
    });
  });
});
