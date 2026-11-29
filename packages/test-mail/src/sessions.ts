import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const composeFile = fileURLToPath(new URL("../../../docker-compose.yml", import.meta.url));

/**
 * Open IMAP connections of a user on the local Dovecot (`doveadm who`), for tests that prove a client closed its
 * connections (TASK-023-2: a removed mailbox keeps no IDLE connection). Counts the pids of the user's imap lines.
 */
export function imapConnections(user: string): number {
  const out = execFileSync("docker", ["compose", "-f", composeFile, "exec", "-T", "imap", "/dovecot/bin/doveadm", "who", "-1", user], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  return out.split("\n").filter((line) => line.startsWith(`${user} `) && /\bimap\b/.test(line)).length;
}
