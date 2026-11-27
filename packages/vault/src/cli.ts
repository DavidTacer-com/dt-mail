#!/usr/bin/env node
import { createDb } from "@dt-mail/db";
import { parseVaultCommand } from "./cli-args.js";
import { credentialKeyVersions, rotateCredentials } from "./credentials.js";
import { loadKeyRing, VaultConfigError } from "./keyring.js";
import { Vault } from "./vault.js";

// dt-vault status | rotate (TASK-005). Prints versions, counts and credential ids only: never a secret or a key.

async function main(): Promise<void> {
  const command = parseVaultCommand(process.argv.slice(2));
  const keys = loadKeyRing();
  const db = createDb({ max: 1 });
  try {
    console.log(`dt-vault: loaded key versions ${keys.versions.join(", ")}; active ${keys.active}`);
    if (command === "rotate") {
      const result = await rotateCredentials(db, new Vault(keys));
      console.log(`dt-vault: rewrapped ${result.rewrapped}`);
      for (const id of result.failed) console.log(`dt-vault: could not open credential ${id}`);
      if (result.failed.length > 0) process.exitCode = 1;
    }
    const counts = await credentialKeyVersions(db);
    if (counts.length === 0) console.log("dt-vault: no credentials");
    for (const c of counts) console.log(`dt-vault: key version ${c.keyVersion}: ${c.count} credential(s)`);
  } finally {
    await db.destroy();
  }
}

/** Message only, and only for errors whose text is ours; a connection error's message names host and port. */
function describe(error: unknown): string {
  if (error instanceof VaultConfigError || (error instanceof Error && error.name === "DbConfigError")) return error.message;
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string") return `failed (${code})`;
  return `failed (${error instanceof Error ? error.name : "error"})`;
}

main().catch((error: unknown) => {
  console.error(`dt-vault: ${describe(error)}`);
  process.exitCode = 1;
});
