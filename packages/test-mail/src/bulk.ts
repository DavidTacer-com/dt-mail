import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const composeFile = fileURLToPath(new URL("../../../docker-compose.yml", import.meta.url));

export interface BulkMessage {
  raw: string;
  /** Becomes the INTERNALDATE (maildir file time). */
  date: Date;
}

/**
 * Loads many messages into a user's INBOX in seconds: writes a maildir and runs `doveadm import` inside the `imap`
 * container (IMAP APPEND takes ~3 ms per message). Messages get UIDs in array order. Local/CI Dovecot only; needs the
 * docker CLI and `pnpm env:up`. Synthetic content only (DEVELOPMENT-RULES §17).
 */
export function bulkImportInbox(user: string, messages: readonly BulkMessage[]): void {
  const dir = mkdtempSync(join(tmpdir(), "dt-bulk-"));
  const name = `dt-bulk-${randomBytes(4).toString("hex")}`;
  try {
    for (const sub of ["cur", "new", "tmp"]) mkdirSync(join(dir, sub));
    messages.forEach((m, i) => {
      const file = join(dir, "cur", `${String(i + 1).padStart(8, "0")}.bulk:2,`);
      writeFileSync(file, m.raw);
      utimesSync(file, m.date, m.date);
    });
    // doveadm runs as vmail and writes its uidlist into the source maildir.
    chmodSync(dir, 0o777);
    for (const sub of ["cur", "new", "tmp"]) chmodSync(join(dir, sub), 0o777);
    const compose = (...args: string[]) =>
      execFileSync("docker", ["compose", "-f", composeFile, ...args], { stdio: ["ignore", "ignore", "pipe"], maxBuffer: 64 * 1024 * 1024 });
    compose("cp", dir, `imap:/tmp/${name}`);
    compose("exec", "-T", "imap", "/dovecot/bin/doveadm", "import", "-u", user, `maildir:/tmp/${name}`, "", "all");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
